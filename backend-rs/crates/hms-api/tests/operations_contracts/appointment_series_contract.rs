use crate::support::*;
const BASE: &str = "/api/v2/scheduling/appointment-series";
async fn send(
    app: &TestApp,
    token: &str,
    method: Method,
    path: &str,
    body: Value,
) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}
async fn config(app: &TestApp, count: usize) -> Value {
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let patient:Uuid=sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 AND record_status='registered' AND vital_status<>'deceased' LIMIT 1").bind(facility).fetch_one(&pool).await.unwrap();
    let clinic: Uuid =
        sqlx::query_scalar("SELECT id FROM clinics WHERE facility_id=$1 AND is_active LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .unwrap();
    let actor: Uuid =
        sqlx::query_scalar("SELECT id FROM users WHERE facility_id=$1 AND email='owner@hms.local'")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .unwrap();
    let service = Uuid::new_v4();
    sqlx::query("INSERT INTO appointment_types(id,facility_id,code,name,default_duration_minutes) VALUES($1,$2,'SYN-HTTP-SERIES','Synthetic review',20)").bind(service).bind(facility).execute(&pool).await.unwrap();
    let mut occurrences = vec![];
    for day in 1..=count {
        let id = Uuid::new_v4();
        let start = Utc::now()
            .date_naive()
            .and_hms_opt(9, 0, 0)
            .unwrap()
            .and_utc()
            + chrono::Duration::days(day as i64);
        sqlx::query("INSERT INTO clinic_sessions(id,facility_id,clinic_id,practitioner_user_id,owner_type,owner_id,name,mode,starts_at,ends_at,slot_minutes,capacity) VALUES($1,$2,$3,$4,'practitioner',$4,'Synthetic session','fixed_slot',$5,$6,20,1)").bind(id).bind(facility).bind(clinic).bind(actor).bind(start).bind(start+chrono::Duration::hours(1)).execute(&pool).await.unwrap();
        occurrences.push(json!({"session_id":id,"starts_at":start,"ends_at":start+chrono::Duration::minutes(20),"overbook_reason":null}));
    }
    json!({"client_request_id":Uuid::new_v4(),"patient_id":patient,"clinic_id":clinic,"service_id":service,"occurrences":occurrences})
}
#[tokio::test]
async fn series_http_books_atomic_real_slots_and_recovers_exact_same_actor_request() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let data = config(&app, 2).await;
    let (a, b) = tokio::join!(
        send(&app, &token, Method::POST, BASE, data.clone()),
        send(&app, &token, Method::POST, BASE, data.clone())
    );
    assert_eq!(a.status(), StatusCode::OK);
    assert_eq!(b.status(), StatusCode::OK);
    let a = json_body(a).await;
    let b = json_body(b).await;
    assert_eq!(a["data"], b["data"]);
    assert_eq!(a["data"]["appointments"].as_array().unwrap().len(), 2);
    assert!(a["data"]["snapshot_token"].is_string());
    let id = a["data"]["id"].as_str().unwrap();
    let key = data["client_request_id"].as_str().unwrap();
    let recovered = json_body(
        send(
            &app,
            &token,
            Method::GET,
            &format!("{BASE}/requests/{key}"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(recovered["data"], a["data"]);
    let listed = send(
        &app,
        &token,
        Method::GET,
        &format!(
            "{BASE}?patient_id={}&limit=1",
            data["patient_id"].as_str().unwrap()
        ),
        Value::Null,
    )
    .await;
    assert_eq!(listed.status(), StatusCode::OK);
    let listed = json_body(listed).await;
    assert_eq!(listed["data"][0]["id"], id);
    assert_eq!(listed["data"][0]["scheduled_count"], 2);
    assert!(listed["data"][0].get("appointments").is_none());
    let mut changed = data.clone();
    changed["occurrences"][0]["overbook_reason"] = json!("Different synthetic instructions");
    let denied = send(&app, &token, Method::POST, BASE, changed).await;
    assert_eq!(denied.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(denied).await["error"]["code"],
        "appointment_series_request_conflict"
    );
    let counts:(i64,i64)=sqlx::query_as("SELECT (SELECT count(*) FROM appointment_series WHERE id=$1),(SELECT count(*) FROM appointments WHERE series_id=$1)").bind(Uuid::parse_str(id).unwrap()).fetch_one(&app.db_pool().await).await.unwrap();
    assert_eq!(counts, (1, 2));
}

#[tokio::test]
async fn daily_rule_previews_real_slots_and_books_the_exact_plan_once() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let mut data = config(&app, 2).await;
    let anchor = &data["occurrences"][0];
    let path = format!(
        "{BASE}/recurrence-preview?patient_id={}&clinic_id={}&service_id={}&anchor_session_id={}&anchor_starts_at={}&anchor_ends_at={}&frequency=daily&interval=1&occurrence_count=2",
        data["patient_id"].as_str().unwrap(),
        data["clinic_id"].as_str().unwrap(),
        data["service_id"].as_str().unwrap(),
        anchor["session_id"].as_str().unwrap(),
        anchor["starts_at"].as_str().unwrap(),
        anchor["ends_at"].as_str().unwrap(),
    );
    assert_eq!(
        send(&app, &limited, Method::GET, &path, Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let preview = send(&app, &token, Method::GET, &path, Value::Null).await;
    assert_eq!(preview.status(), StatusCode::OK);
    let preview = json_body(preview).await;
    let occurrences: Vec<_> = preview["data"]["slots"].as_array().unwrap().iter().map(|slot| {
        json!({"session_id":slot["session_id"],"starts_at":slot["starts_at"],"ends_at":slot["ends_at"],"overbook_reason":null})
    }).collect();
    assert_eq!(data["occurrences"], json!(occurrences));
    data["occurrences"] = json!(occurrences);

    let saved = send(&app, &token, Method::POST, BASE, data.clone()).await;
    assert_eq!(saved.status(), StatusCode::OK);
    let saved = json_body(saved).await;
    let replay = send(&app, &token, Method::POST, BASE, data).await;
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(json_body(replay).await["data"], saved["data"]);
    let booked = send(&app, &token, Method::GET, &path, Value::Null).await;
    assert_eq!(booked.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(booked).await["error"]["code"],
        "appointment_series_recurrence_unavailable"
    );
}

#[tokio::test]
async fn future_cancellation_preserves_arrived_and_past_and_returns_a_saved_idempotent_receipt() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let data = config(&app, 3).await;
    let created = send(&app, &token, Method::POST, BASE, data).await;
    assert_eq!(created.status(), StatusCode::OK);
    let created = json_body(created).await;
    let saved = &created["data"];
    let id = saved["id"].as_str().unwrap();
    let path = format!("{BASE}/{id}");
    let cancel = format!("{path}/cancel-future");
    let first = Uuid::parse_str(saved["appointments"][0]["id"].as_str().unwrap()).unwrap();
    let second = Uuid::parse_str(saved["appointments"][1]["id"].as_str().unwrap()).unwrap();
    let pool = app.db_pool().await;
    sqlx::query("UPDATE appointments SET status='checked_in' WHERE id=$1")
        .bind(first)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE appointments SET starts_at=clock_timestamp()-interval '2 hours',ends_at=clock_timestamp()-interval '1 hour' WHERE id=$1").bind(second).execute(&pool).await.unwrap();
    let mut command = json!({"client_request_id":Uuid::new_v4(),"expected_snapshot_token":saved["snapshot_token"],"reason":"Synthetic cancellation"});
    let stale = send(&app, &token, Method::POST, &cancel, command.clone()).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(stale).await["error"]["code"],
        "appointment_series_snapshot_changed"
    );
    let fresh = json_body(send(&app, &token, Method::GET, &path, Value::Null).await).await;
    command["expected_snapshot_token"] = fresh["data"]["snapshot_token"].clone();
    let a = send(&app, &token, Method::POST, &cancel, command.clone()).await;
    assert_eq!(a.status(), StatusCode::OK);
    let a = json_body(a).await;
    assert_eq!(a["data"]["cancelled_count"], 1);
    assert_eq!(
        a["data"]["retained_appointment_ids"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let b = json_body(send(&app, &token, Method::POST, &cancel, command).await).await;
    assert_eq!(a["data"], b["data"]);
    let arrived: String = sqlx::query_scalar("SELECT status FROM appointments WHERE id=$1")
        .bind(first)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(arrived, "checked_in");
}

#[tokio::test]
async fn series_refuses_members_linked_to_a_different_patient() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let data = config(&app, 2).await;
    let created = send(&app, &token, Method::POST, BASE, data.clone()).await;
    assert_eq!(created.status(), StatusCode::OK);
    let created = json_body(created).await;
    let saved = &created["data"];
    let id: Uuid = serde_json::from_value(saved["id"].clone()).unwrap();
    let member: Uuid = serde_json::from_value(saved["appointments"][0]["id"].clone()).unwrap();
    let pool = app.db_pool().await;
    let other_patient: Uuid = sqlx::query_scalar(
        "INSERT INTO patients(id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status)
         VALUES(gen_random_uuid(),$1,'SYN-SERIES-OTHER','Synthetic','Other',DATE '2000-01-01','other','active')
         RETURNING id",
    )
    .bind(app.state().facility_id())
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE appointments SET patient_id=$2 WHERE id=$1")
        .bind(member)
        .bind(other_patient)
        .execute(&pool)
        .await
        .unwrap();

    let path = format!("{BASE}/{id}");
    let response = send(
        &app,
        &token,
        Method::POST,
        &format!("{path}/cancel-future"),
        json!({"client_request_id":Uuid::new_v4(),"expected_snapshot_token":saved["snapshot_token"],"reason":"Synthetic reviewed cancellation"}),
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(response).await["error"]["code"],
        "appointment_series_unconfirmed"
    );

    let key = data["client_request_id"].as_str().unwrap();
    for read_path in [path, format!("{BASE}/requests/{key}")] {
        let response = send(&app, &token, Method::GET, &read_path, Value::Null).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let response = json_body(response).await;
        assert_eq!(response["error"]["code"], "appointment_series_read_failed");
        assert!(response.get("data").is_none());
    }
    let response = send(
        &app,
        &token,
        Method::GET,
        &format!("{BASE}?patient_id={}", data["patient_id"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await["data"][0]["scheduled_count"], 1);

    let effects: (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM appointments WHERE series_id=$1 AND status='scheduled'),
                (SELECT count(*) FROM appointment_history h JOIN appointments a ON a.id=h.appointment_id
                 WHERE a.series_id=$1 AND h.event_type='cancelled'),
                (SELECT count(*) FROM appointment_series_cancellations WHERE series_id=$1),
                (SELECT count(*) FROM audit_events WHERE resource_id=$1 AND event_type='appointment.series_future_cancelled')",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(effects, (2, 0, 0, 0));
}

#[tokio::test]
async fn series_permissions_strict_payloads_and_patient_scope_fail_before_writes() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let data = config(&app, 2).await;
    assert_eq!(
        send(&app, &limited, Method::POST, BASE, data.clone())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let mut extra = data.clone();
    extra["repeat_rule"] = json!("weekly");
    assert!(send(&app, &token, Method::POST, BASE, extra)
        .await
        .status()
        .is_client_error());
    let mut manual = data.clone();
    manual["occurrences"][0]["session_id"] = Value::Null;
    assert!(send(&app, &token, Method::POST, BASE, manual)
        .await
        .status()
        .is_client_error());
    let mut unknown = data.clone();
    unknown["patient_id"] = json!(Uuid::new_v4());
    assert_eq!(
        send(&app, &token, Method::POST, BASE, unknown)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(&app, &token, Method::GET, BASE, Value::Null)
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    let saved = json_body(send(&app, &token, Method::POST, BASE, data.clone()).await).await;
    let id = saved["data"]["id"].as_str().unwrap();
    for path in [
        format!("{BASE}/{id}"),
        format!(
            "{BASE}/requests/{}",
            data["client_request_id"].as_str().unwrap()
        ),
        format!("{BASE}?patient_id={}", data["patient_id"].as_str().unwrap()),
    ] {
        assert_eq!(
            send(&app, &limited, Method::GET, &path, Value::Null)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let missing = format!("{BASE}/{}", Uuid::new_v4());
    assert_eq!(
        send(&app, &token, Method::GET, &missing, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}
#[tokio::test]
async fn service_retired_during_series_booking_is_a_definite_rejection() {
    use std::time::Duration;

    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let data = config(&app, 2).await;
    let service: Uuid = serde_json::from_value(data["service_id"].clone()).unwrap();
    let session: Uuid =
        serde_json::from_value(data["occurrences"][0]["session_id"].clone()).unwrap();
    let request_id = data["client_request_id"].as_str().unwrap().to_owned();
    let pool = app.db_pool().await;
    let mut blocker = pool.begin().await.unwrap();
    let blocker_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *blocker)
        .await
        .unwrap();
    sqlx::query("SELECT id FROM clinic_sessions WHERE id=$1 FOR UPDATE")
        .bind(session)
        .fetch_one(&mut *blocker)
        .await
        .unwrap();

    let pending = tokio::spawn({
        let app = app.clone();
        let token = token.clone();
        async move { send(&app, &token, Method::POST, BASE, data).await }
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let waiting: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                 WHERE datname=current_database() AND wait_event_type='Lock'
                   AND $1=ANY(pg_blocking_pids(pid)) AND strpos(query,'FROM clinic_sessions')>0)",
            )
            .bind(blocker_pid)
            .fetch_one(&pool)
            .await
            .unwrap();
            if waiting {
                break;
            }
            assert!(!pending.is_finished());
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("booking reached the session lock after its initial service lookup");

    let retired = send(
        &app,
        &token,
        Method::POST,
        &format!("/api/v2/scheduling/services/{service}/retire"),
        json!({"client_request_id": Uuid::new_v4(), "expected_version": 1}),
    )
    .await;
    assert_eq!(retired.status(), StatusCode::OK);
    blocker.commit().await.unwrap();

    let response = pending.await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(response).await["error"]["code"],
        "appointment_series_references_unavailable"
    );
    let effects: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM appointment_series WHERE service_id=$1),
                (SELECT count(*) FROM appointments WHERE appointment_type_id=$1)",
    )
    .bind(service)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(effects, (0, 0));
    let receipt = send(
        &app,
        &token,
        Method::GET,
        &format!("{BASE}/requests/{request_id}"),
        Value::Null,
    )
    .await;
    assert_eq!(receipt.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn generic_storage_failure_is_unconfirmed_and_transactionally_leaves_no_booking() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let data = config(&app, 2).await;
    sqlx::query("ALTER TABLE audit_events ADD CONSTRAINT synthetic_series_failure CHECK(event_type<>'appointment.series_created')").execute(&app.db_pool().await).await.unwrap();
    let response = send(&app, &token, Method::POST, BASE, data.clone()).await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(response).await["error"]["code"],
        "appointment_series_create_unconfirmed"
    );
    let key = data["client_request_id"].as_str().unwrap();
    assert_eq!(
        send(
            &app,
            &token,
            Method::GET,
            &format!("{BASE}/requests/{key}"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM appointment_series WHERE request_key_hash IS NOT NULL",
    )
    .fetch_one(&app.db_pool().await)
    .await
    .unwrap();
    assert_eq!(count, 0);
}
