use super::*;

#[path = "patients/chronicle_access_policy.rs"]
mod chronicle_access_policy;
#[path = "patients/conditional_get.rs"]
mod conditional_get;
#[path = "patients/contact_details.rs"]
mod contact_details;

#[tokio::test]
async fn opposing_patient_supersession_requests_cannot_create_a_cycle() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let patients: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND record_status='registered'
         ORDER BY id LIMIT 2",
    )
    .bind(facility_id)
    .fetch_all(&pool)
    .await
    .expect("two synthetic patients are available");
    let [first, second] = patients.as_slice() else {
        panic!("expected exactly two synthetic patients");
    };
    let (first, second) = (*first, *second);
    let mut blocker = pool.begin().await.expect("open the fixture transaction");
    sqlx::query("SELECT id FROM patients WHERE facility_id=$1 AND id=$2 FOR NO KEY UPDATE")
        .bind(facility_id)
        .bind(first)
        .fetch_one(&mut *blocker)
        .await
        .expect("hold the first patient without changing either identity");

    let start = |source: Uuid, canonical: Uuid| {
        let app = app.clone();
        let authorization = format!("Bearer {access_token}");
        tokio::spawn(async move {
            app.oneshot(
                Request::builder()
                    .method(Method::PATCH)
                    .uri(format!("/api/v2/patients/{source}"))
                    .header(AUTHORIZATION, authorization)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "record_status": "superseded",
                            "superseded_by_patient_id": canonical,
                            "status_reason_code": "synthetic_duplicate"
                        })
                        .to_string(),
                    ))
                    .expect("reviewed patient update builds"),
            )
            .await
            .expect("patient supersession request completes")
        })
    };
    let waiting_for_patient = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
             AND wait_event_type='Lock' AND query LIKE '%patients%'",
        )
        .fetch_one(&pool)
        .await
        .expect("observe the repository's patient row locks")
    };
    let wait_for_lock = std::time::Duration::from_secs(5);
    let poll = std::time::Duration::from_millis(10);
    let first_request = start(first, second);
    tokio::time::timeout(wait_for_lock, async {
        while waiting_for_patient().await < 1 {
            assert!(
                !first_request.is_finished(),
                "first update reached the hold"
            );
            tokio::time::sleep(poll).await;
        }
    })
    .await
    .expect("first update waits after checking the registered target");

    let second_request = start(second, first);
    tokio::time::timeout(wait_for_lock, async {
        while waiting_for_patient().await < 2 && !second_request.is_finished() {
            tokio::time::sleep(poll).await;
        }
    })
    .await
    .expect("the competing update reached persistence");
    blocker.commit().await.expect("release the fixture hold");

    let (first_response, second_response) = tokio::time::timeout(wait_for_lock, async {
        tokio::join!(first_request, second_request)
    })
    .await
    .expect("opposing commands must complete without a deadlock");
    let first_response = first_response.expect("first update task completes");
    let second_response = second_response.expect("second update task completes");
    let (superseded, canonical, allowed, denied) = if first_response.status() == StatusCode::OK {
        (first, second, first_response, second_response)
    } else {
        (second, first, second_response, first_response)
    };
    let saved = assert_json_status(allowed, StatusCode::OK).await;
    assert_eq!(saved["data"]["superseded_by_patient_id"], json!(canonical));
    let refused = assert_json_status(denied, StatusCode::CONFLICT).await;
    assert_eq!(refused["error"]["code"], "invalid_canonical_patient");

    let rows: Vec<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, record_status, superseded_by_patient_id FROM patients
         WHERE facility_id=$1 AND id IN ($2,$3)",
    )
    .bind(facility_id)
    .bind(first)
    .bind(second)
    .fetch_all(&pool)
    .await
    .expect("load the two independent stored identities");
    assert!(rows.contains(&(superseded, "superseded".to_owned(), Some(canonical))));
    assert!(rows.contains(&(canonical, "registered".to_owned(), None)));
    let event_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE facility_id=$1 AND resource_id IN ($2,$3)
         AND event_type='patient.demographics.updated'",
    )
    .bind(facility_id)
    .bind(first)
    .bind(second)
    .fetch_one(&pool)
    .await
    .expect("only the accepted command should publish evidence");
    assert_eq!(event_count, 1);
}

#[tokio::test]
async fn a_referenced_canonical_patient_must_stay_registered() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let actor = Actor::login(&app, "owner@hms.local").await;
    let patients: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND record_status='registered'
         ORDER BY id LIMIT 2",
    )
    .bind(facility_id)
    .fetch_all(&pool)
    .await
    .expect("synthetic patients are available");
    let [duplicate, canonical] = patients.as_slice() else {
        panic!("expected two synthetic patients");
    };
    let other = assert_json_status(
        api_post_json(
            app.clone(),
            &actor,
            "/api/v2/patients",
            json!({
                "first_name": "Synthetic",
                "last_name": "CanonicalTarget",
                "date_of_birth": "1995-03-10",
                "sex": "female"
            }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let other = other["data"]["id"].as_str().expect("created patient id");
    let duplicate_path = format!("/api/v2/patients/{duplicate}");
    let canonical_path = format!("/api/v2/patients/{canonical}");
    let first_link = api_patch_json(
        app.clone(),
        &actor,
        &duplicate_path,
        json!({"record_status": "superseded", "superseded_by_patient_id": canonical}),
    )
    .await;
    assert_json_status(first_link, StatusCode::OK).await;

    for update in [
        json!({"record_status": "superseded", "superseded_by_patient_id": other}),
        json!({"record_status": "restricted"}),
        json!({"record_status": "entered_in_error"}),
        json!({"status": "inactive"}),
    ] {
        let response = api_patch_json(app.clone(), &actor, &canonical_path, update).await;
        let body = assert_json_status(response, StatusCode::CONFLICT).await;
        assert_eq!(body["error"]["code"], "invalid_canonical_patient");
    }

    let current = api_patch_json(
        app.clone(),
        &actor,
        &canonical_path,
        json!({"vital_status": "deceased"}),
    )
    .await;
    let saved = assert_json_status(current, StatusCode::OK).await;
    assert_eq!(saved["data"]["record_status"], "registered");
    assert_eq!(saved["data"]["vital_status"], "deceased");

    let inbound: Option<Uuid> = sqlx::query_scalar(
        "SELECT superseded_by_patient_id FROM patients WHERE facility_id=$1 AND id=$2",
    )
    .bind(facility_id)
    .bind(duplicate)
    .fetch_one(&pool)
    .await
    .expect("read the original link");
    assert_eq!(inbound, Some(*canonical));
    let audits: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE facility_id=$1 AND resource_id=$2
         AND event_type='patient.demographics.updated'",
    )
    .bind(facility_id)
    .bind(canonical)
    .fetch_one(&pool)
    .await
    .expect("inspect canonical update evidence");
    assert_eq!(audits, 1, "only the vital status change was accepted");
}

#[tokio::test]
async fn canonical_status_update_rechecks_links_committed_while_waiting() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let actor = Actor::login(&app, "owner@hms.local").await;
    let patients: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND record_status='registered'
         ORDER BY id LIMIT 2",
    )
    .bind(facility_id)
    .fetch_all(&pool)
    .await
    .expect("synthetic patients are available");
    let [duplicate, canonical] = patients.as_slice() else {
        panic!("expected two synthetic patients");
    };
    let mut linking = pool
        .begin()
        .await
        .expect("open a concurrent link transaction");
    sqlx::query(
        "SELECT id FROM patients WHERE facility_id=$1 AND id IN ($2,$3)
         ORDER BY id FOR NO KEY UPDATE",
    )
    .bind(facility_id)
    .bind(duplicate)
    .bind(canonical)
    .fetch_all(&mut *linking)
    .await
    .expect("hold both identities like the production link writer");
    sqlx::query(
        "UPDATE patients SET record_status='superseded', status='inactive',
         superseded_by_patient_id=$3 WHERE facility_id=$1 AND id=$2",
    )
    .bind(facility_id)
    .bind(duplicate)
    .bind(canonical)
    .execute(&mut *linking)
    .await
    .expect("stage the link while it is still invisible to the status update");

    let canonical_path = format!("/api/v2/patients/{canonical}");
    let writer = app.clone();
    let request = tokio::spawn(async move {
        api_patch_json(
            writer,
            &actor,
            canonical_path,
            json!({"record_status": "restricted"}),
        )
        .await
    });
    let wait = std::time::Duration::from_secs(5);
    tokio::time::timeout(wait, async {
        loop {
            let write_waiting: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                 AND wait_event_type='Lock' AND query LIKE '%patients%')",
            )
            .fetch_one(&pool)
            .await
            .expect("observe the status update waiting for the canonical patient");
            if write_waiting {
                break;
            }
            assert!(!request.is_finished(), "the update must wait for the link");
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the PATCH reaches the database lock before the link commits");
    linking.commit().await.expect("publish the concurrent link");

    let response = tokio::time::timeout(wait, request)
        .await
        .expect("the status update finishes after the link commits")
        .expect("the PATCH task returns");
    let body = assert_json_status(response, StatusCode::CONFLICT).await;
    assert_eq!(body["error"]["code"], "invalid_canonical_patient");
    let canonical_status: String =
        sqlx::query_scalar("SELECT record_status FROM patients WHERE facility_id=$1 AND id=$2")
            .bind(facility_id)
            .bind(canonical)
            .fetch_one(&pool)
            .await
            .expect("verify the canonical identity stayed registered");
    assert_eq!(canonical_status, "registered");
}

#[tokio::test]
async fn patient_registry_uses_cursor_pagination_and_enforces_access() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1&include_total=true")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");

    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    assert_eq!(body["data"].as_array().unwrap().len(), 1);
    assert_eq!(body["page"]["limit"], 1);
    assert_eq!(body["page"]["has_next"], true);
    assert!(body["page"]["next_cursor"].is_string());
    assert!(body["data"][0]["display_name"].is_string());
    assert!(body["data"][0].get("patient_location").is_some());
    assert_eq!(body["meta"]["count_exact"], true);
    assert!(body["meta"]["total_count"].as_i64().unwrap_or_default() >= 1);

    let patient_id = body["data"][0]["id"].as_str().unwrap();
    let detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/patients/{patient_id}"))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient detail succeeds");
    assert_eq!(detail.status(), StatusCode::OK);

    let create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Efua",
                        "last_name": "Owusu",
                        "date_of_birth": "1995-03-10",
                        "sex": "female"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("patient create succeeds");
    assert_eq!(create.status(), StatusCode::OK);
    let create_body = json_body(create).await;
    let registry_only_patient_id = create_body["data"]["id"]
        .as_str()
        .expect("created patient id exists");

    let newest = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("newest-first patient list succeeds");
    assert_eq!(newest.status(), StatusCode::OK);
    let newest_body = json_body(newest).await;
    assert_eq!(
        newest_body["data"][0]["id"].as_str(),
        Some(registry_only_patient_id),
        "patient registry should default to most recently registered first"
    );

    let lookup = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients/identity/lookup")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Efua",
                        "last_name": "Owusu",
                        "date_of_birth": "1995-03-10",
                        "sex": "female"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("identity lookup succeeds");
    assert_eq!(lookup.status(), StatusCode::OK);
    let lookup_body = json_body(lookup).await;
    assert_eq!(lookup_body["data"]["strong_duplicate_found"], true);
    assert!(lookup_body["data"]["lookup_id"].is_string());
    assert!(lookup_body["data"]["candidates"]
        .as_array()
        .expect("candidates array")
        .iter()
        .any(|candidate| candidate["patient_id"].as_str() == Some(registry_only_patient_id)));
    let lookup_id = lookup_body["data"]["lookup_id"]
        .as_str()
        .expect("lookup id is returned");
    let rehydrated_lookup = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/patients/identity/lookups/{lookup_id}"))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("identity lookup rehydrates");
    assert_eq!(rehydrated_lookup.status(), StatusCode::OK);
    let rehydrated_lookup_body = json_body(rehydrated_lookup).await;
    assert_eq!(
        rehydrated_lookup_body["data"]["lookup_id"].as_str(),
        Some(lookup_id)
    );
    assert!(rehydrated_lookup_body["data"]["candidates"]
        .as_array()
        .expect("rehydrated candidates array")
        .iter()
        .any(|candidate| candidate["patient_id"].as_str() == Some(registry_only_patient_id)));

    let duplicate_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Efua",
                        "last_name": "Owusu",
                        "date_of_birth": "1995-03-10",
                        "sex": "female"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("duplicate create evaluates");
    assert_eq!(duplicate_create.status(), StatusCode::CONFLICT);
    let duplicate_body = json_body(duplicate_create).await;
    assert_eq!(
        duplicate_body["error"]["code"].as_str(),
        Some("patient_duplicate_review_required")
    );
    let duplicate_lookup_id = duplicate_body["error"]["details"]["lookup_id"]
        .as_str()
        .expect("lookup id is returned")
        .to_owned();

    let duplicate_override = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Efua",
                        "last_name": "Owusu",
                        "date_of_birth": "1995-03-10",
                        "sex": "female",
                        "duplicate_review": {
                            "lookup_id": duplicate_lookup_id,
                            "decision": "new_distinct_patient",
                            "reason_code": "different_person_confirmed"
                        }
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("duplicate override create succeeds");
    assert_eq!(duplicate_override.status(), StatusCode::OK);

    let denied_chronicle = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{registry_only_patient_id}/chronicle"
                ))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("chronicle denial succeeds");
    assert_eq!(denied_chronicle.status(), StatusCode::FORBIDDEN);

    let break_glass = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{registry_only_patient_id}/break-glass"
                ))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "category": "urgent_clinical_continuity",
                        "reason_text": "audit contract emergency access"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("break-glass request succeeds");
    assert_eq!(break_glass.status(), StatusCode::OK);

    let break_glass_chronicle = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{registry_only_patient_id}/chronicle/print"
                ))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("x-request-id", "patient-break-glass-view-audit-test")
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("break-glass Chronicle read succeeds");
    assert_eq!(break_glass_chronicle.status(), StatusCode::OK);

    let audit_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/admin/audit-events?limit=10&search=patient-break-glass-view-audit-test")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient access audit list succeeds");
    assert_eq!(audit_response.status(), StatusCode::OK);
    let audit_body = json_body(audit_response).await;
    let audit_events = audit_body["data"]
        .as_array()
        .expect("patient access audit events are array");
    let patient_view_event = audit_events
        .iter()
        .find(|event| event["event_type"] == "patient.chronicle.outside_assignment_viewed")
        .expect("outside-assignment patient view audit event is returned");
    assert_eq!(
        patient_view_event["request_id"],
        "patient-break-glass-view-audit-test"
    );
    assert_eq!(patient_view_event["resource_type"], "patient_chronicle");
    assert_eq!(patient_view_event["resource_id"], registry_only_patient_id);

    let second_break_glass_chronicle = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{registry_only_patient_id}/chronicle/print"
                ))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("x-request-id", "patient-break-glass-second-view-audit-test")
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("second break-glass Chronicle read succeeds");
    assert_eq!(second_break_glass_chronicle.status(), StatusCode::OK);

    let second_audit_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/admin/audit-events?limit=10&search=patient-break-glass-second-view-audit-test")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("second patient access audit list succeeds");
    assert_eq!(second_audit_response.status(), StatusCode::OK);
    let second_audit_body = json_body(second_audit_response).await;
    assert!(
        second_audit_body["data"]
            .as_array()
            .expect("second patient access audit events are array")
            .is_empty(),
        "outside-assignment Chronicle view should audit once per active break-glass grant"
    );

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn patient_identity_lookup_restore_is_user_and_expiry_scoped() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    let create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Lookup",
                        "last_name": "Scope",
                        "date_of_birth": "1993-08-12",
                        "sex": "female"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("patient create succeeds");
    assert_eq!(create.status(), StatusCode::OK);

    let lookup = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients/identity/lookup")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Lookup",
                        "last_name": "Scope",
                        "date_of_birth": "1993-08-12",
                        "sex": "female"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("identity lookup succeeds");
    assert_eq!(lookup.status(), StatusCode::OK);
    let lookup_body = json_body(lookup).await;
    let lookup_id = lookup_body["data"]["lookup_id"]
        .as_str()
        .expect("lookup id is returned");

    grant_test_permission(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        PermissionCode::PatientDemographicsView,
    )
    .await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        PatientDataVisibility::Demographics,
    )
    .await;
    let (other_user_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let other_user_rehydrate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/patients/identity/lookups/{lookup_id}"))
                .header(AUTHORIZATION, format!("Bearer {other_user_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("cross-user identity lookup restore succeeds");
    assert_eq!(other_user_rehydrate.status(), StatusCode::NOT_FOUND);

    let lookup_uuid = Uuid::parse_str(lookup_id).expect("lookup id parses");
    let pool = app.db_pool().await;
    sqlx::query(
        "UPDATE patient_identity_lookup_sessions SET expires_at = now() - INTERVAL '1 minute' WHERE id = $1",
    )
    .bind(lookup_uuid)
    .execute(&pool)
    .await
    .expect("lookup session expiry update succeeds");
    let expired_rehydrate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/patients/identity/lookups/{lookup_id}"))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("expired identity lookup restore succeeds");
    assert_eq!(expired_rehydrate.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn patient_registry_honors_safe_server_side_ordering() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    for (first_name, date_of_birth) in [("Alpha", "1995-03-10"), ("Zulu", "1995-03-11")] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v2/patients")
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "first_name": first_name,
                            "last_name": "Sortorderprobe",
                            "date_of_birth": date_of_birth,
                            "sex": "female"
                        })
                        .to_string(),
                    ))
                    .expect("request builds"),
            )
            .await
            .expect("patient create succeeds");
        assert_eq!(response.status(), StatusCode::OK);
    }

    let first_page = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1&search=Sortorderprobe&ordering=name")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ascending patient list succeeds");
    assert_eq!(first_page.status(), StatusCode::OK);
    let first_body = json_body(first_page).await;
    assert_eq!(
        first_body["data"][0]["display_name"],
        "Alpha Sortorderprobe"
    );
    let cursor = first_body["page"]["next_cursor"]
        .as_str()
        .expect("cursor exists")
        .to_owned();

    let second_page = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients?limit=1&search=Sortorderprobe&ordering=name&cursor={cursor}"
                ))
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("cursor patient list succeeds");
    assert_eq!(second_page.status(), StatusCode::OK);
    let second_body = json_body(second_page).await;
    assert_eq!(
        second_body["data"][0]["display_name"],
        "Zulu Sortorderprobe"
    );

    let descending = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1&search=Sortorderprobe&ordering=-name")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("descending patient list succeeds");
    assert_eq!(descending.status(), StatusCode::OK);
    let descending_body = json_body(descending).await;
    assert_eq!(
        descending_body["data"][0]["display_name"],
        "Zulu Sortorderprobe"
    );
}

#[tokio::test]
async fn patient_registry_rejects_unknown_ordering() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1&ordering=patient_location")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("invalid ordering request completes");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = json_body(response).await;
    assert_eq!(body["error"]["code"], "invalid_patient_ordering");
}

#[tokio::test]
async fn patient_registry_ward_filter_defaults_to_current_admissions() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let ward_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward list succeeds");
    assert_eq!(ward_response.status(), StatusCode::OK);
    let ward_body = json_body(ward_response).await;
    let ward_id = ward_body["data"][0]["id"].as_str().expect("ward id exists");

    let cancelled_patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Cancelled",
                        "last_name": "Wardfilterprobe",
                        "date_of_birth": "1984-02-11",
                        "sex": "female"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancelled-filter patient create succeeds");
    assert_eq!(cancelled_patient_response.status(), StatusCode::OK);
    let cancelled_patient_body = json_body(cancelled_patient_response).await;
    let cancelled_patient_id = cancelled_patient_body["data"]["id"]
        .as_str()
        .expect("cancelled-filter patient id exists");

    let cancelled_case_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admissions/cases")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": cancelled_patient_id,
                        "ward_id": ward_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancelled-filter admission case create succeeds");
    assert_eq!(cancelled_case_response.status(), StatusCode::OK);
    let cancelled_case_body = json_body(cancelled_case_response).await;
    let cancelled_case_id = cancelled_case_body["data"]["id"]
        .as_str()
        .expect("cancelled-filter admission case id exists");

    let cancel_case_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/admissions/cases/{cancelled_case_id}/cancel"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("cancelled-filter admission case cancel succeeds");
    assert_eq!(cancel_case_response.status(), StatusCode::OK);

    let current_patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/patients")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "first_name": "Current",
                        "last_name": "Wardfilterprobe",
                        "date_of_birth": "1991-06-23",
                        "sex": "male"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("current-filter patient create succeeds");
    assert_eq!(current_patient_response.status(), StatusCode::OK);
    let current_patient_body = json_body(current_patient_response).await;
    let current_patient_id = current_patient_body["data"]["id"]
        .as_str()
        .expect("current-filter patient id exists");

    let current_case_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admissions/cases")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": current_patient_id,
                        "ward_id": ward_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("current-filter admission case create succeeds");
    assert_eq!(current_case_response.status(), StatusCode::OK);
    let current_case_body = json_body(current_case_response).await;
    let current_case_id = current_case_body["data"]["id"]
        .as_str()
        .expect("current-filter admission case id exists");

    let activate_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/admissions/cases/{current_case_id}/activate"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("current-filter admission activates");
    assert_eq!(activate_response.status(), StatusCode::OK);

    let ward_only_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients?limit=10&search=Wardfilterprobe&ward_id={ward_id}&include_total=true"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward-only patient list succeeds");
    assert_eq!(ward_only_response.status(), StatusCode::OK);
    let ward_only_body = json_body(ward_only_response).await;
    let ward_only_rows = ward_only_body["data"]
        .as_array()
        .expect("ward-only patient list data exists");
    assert_eq!(ward_only_body["meta"]["total_count"], 1);
    assert_eq!(ward_only_rows[0]["id"], current_patient_id);
    assert!(ward_only_rows[0]["patient_location"].is_string());
    assert!(
        ward_only_rows
            .iter()
            .all(|row| row["id"].as_str() != Some(cancelled_patient_id)),
        "ward-only patient registry filter must not include cancelled historical admissions"
    );

    let explicit_cancelled_response = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients?limit=10&search=Wardfilterprobe&ward_id={ward_id}&admission_status=cancelled&include_total=true"
                ))
                .header(AUTHORIZATION, auth_header)
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("explicit cancelled patient list succeeds");
    assert_eq!(explicit_cancelled_response.status(), StatusCode::OK);
    let explicit_cancelled_body = json_body(explicit_cancelled_response).await;
    let explicit_cancelled_rows = explicit_cancelled_body["data"]
        .as_array()
        .expect("explicit cancelled patient list data exists");
    assert_eq!(explicit_cancelled_body["meta"]["total_count"], 1);
    assert_eq!(explicit_cancelled_rows[0]["id"], cancelled_patient_id);
}

#[tokio::test]
async fn patient_registry_rejects_invalid_filter_ranges() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    for uri in [
        "/api/v2/patients?limit=1&age_min=80&age_max=20",
        "/api/v2/patients?limit=1&admission_start=2026-06-03&admission_end=2026-06-01",
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(uri)
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .body(Body::empty())
                    .expect("request builds"),
            )
            .await
            .expect("invalid filter request completes");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = json_body(response).await;
        assert_eq!(body["error"]["code"], "invalid_patient_registry_filter");
    }
}

#[tokio::test]
async fn patient_list_records_stable_query_metrics_without_phi_labels() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1&search=Ama%20Mensah")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(response.status(), StatusCode::OK);

    let metrics = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/metrics")
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("metrics request succeeds");
    assert_eq!(metrics.status(), StatusCode::OK);
    let bytes = to_bytes(metrics.into_body(), usize::MAX)
        .await
        .expect("metrics body reads");
    let body = String::from_utf8(bytes.to_vec()).expect("metrics body is utf-8");

    assert!(body.contains("query=\"patient.registry.list_projection\""));
    assert!(body.contains("route=\"/api/v2/patients\""));
    assert!(!body.contains("Ama"));
    assert!(!body.contains("Mensah"));
    assert!(!body.contains("P-0000000001"));
}

#[tokio::test]
async fn patient_registry_hot_path_reuses_scoped_cache_and_invalidates_on_write() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let claims = access_claims(&access_token);
    let user = app
        .state()
        .auth_user_for_claims(&claims)
        .await
        .expect("auth user lookup succeeds")
        .expect("auth user exists");
    let ctx = hms_access::RequestContext::new(
        "patient-list-cache-test".to_owned(),
        claims.session_id,
        user.clone(),
        user.features.clone(),
        hms_access::OffsiteState::Onsite,
        hms_access::ReauthState::from_authentication_time(Utc::now()),
    );
    let query = hms_domain::patients::PatientListQuery {
        cursor: None,
        limit: Some(5),
        search: Some("Ama".to_owned()),
        patient_id: None,
        status: None,
        record_status: None,
        vital_status: None,
        admission_start: None,
        admission_end: None,
        ward_id: None,
        admission_status: None,
        attending_id: None,
        age_min: None,
        age_max: None,
        include_total: Some(false),
        ordering: None,
    };

    let (first, first_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .list_patients(&ctx, query.clone())
            .await
    })
    .await;
    first.expect("first patient list succeeds");
    assert!(
        first_queries > 0,
        "first patient registry hot page should hydrate from the database"
    );

    let (second, second_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .list_patients(&ctx, query.clone())
            .await
    })
    .await;
    second.expect("cached patient list succeeds");
    assert_eq!(
        second_queries, 0,
        "same scoped patient registry hot page should stay off the database while warm"
    );

    let cross_session_ctx = hms_access::RequestContext::new(
        "patient-list-cross-session-cache-test".to_owned(),
        Uuid::new_v4(),
        user.clone(),
        user.features.clone(),
        hms_access::OffsiteState::Onsite,
        hms_access::ReauthState::from_authentication_time(Utc::now()),
    );
    let (cross_session, cross_session_queries) =
        hms_observability::with_request_query_counter(async {
            app.state()
                .patients_service()
                .list_patients(&cross_session_ctx, query.clone())
                .await
        })
        .await;
    cross_session.expect("cross-session cached patient list succeeds");
    assert_eq!(
        cross_session_queries, 0,
        "patient registry hot-page cache should survive session refresh when access scope is unchanged"
    );

    let mut same_scope_user = user.clone();
    same_scope_user.id = Uuid::new_v4();
    same_scope_user.email = "same-scope-registry-cache@hms.local".to_owned();
    let same_scope_ctx = hms_access::RequestContext::new(
        "patient-list-same-scope-cache-test".to_owned(),
        Uuid::new_v4(),
        same_scope_user,
        user.features.clone(),
        hms_access::OffsiteState::Onsite,
        hms_access::ReauthState::from_authentication_time(Utc::now()),
    );
    let (same_scope, same_scope_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .list_patients(&same_scope_ctx, query.clone())
            .await
    })
    .await;
    same_scope.expect("same-scope cached patient list succeeds");
    assert_eq!(
        same_scope_queries, 0,
        "patient registry hot-page cache should be facility-scoped after the registry access gate"
    );

    app.state()
        .patients_service()
        .create_patient(
            &ctx,
            hms_domain::patients::CreatePatientRequest {
                first_name: "Cache".to_owned(),
                last_name: "Probe".to_owned(),
                date_of_birth: chrono::NaiveDate::from_ymd_opt(1999, 1, 1).expect("valid date"),
                sex: hms_domain::patients::Sex::Female,
                duplicate_review: None,
            },
        )
        .await
        .expect("patient create succeeds");

    let (after_write, after_write_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .list_patients(&ctx, query)
            .await
    })
    .await;
    after_write.expect("patient list after write succeeds");
    assert!(
        after_write_queries > 0,
        "patient registry hot-page cache should be invalidated after patient writes"
    );
}

#[tokio::test]
async fn patient_chronicle_startup_hot_path_reuses_scoped_cache() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::ClinicalSummary,
    )
    .await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let claims = access_claims(&access_token);
    let user = app
        .state()
        .auth_user_for_claims(&claims)
        .await
        .expect("auth user lookup succeeds")
        .expect("auth user exists");
    let authorization_clock = app
        .state()
        .request_context_facts_for_claims(&claims, "/api/v2/patients/{id}/chronicle")
        .await
        .expect("request context proof lookup succeeds")
        .expect("request context proof exists")
        .authorization_clock;
    let ctx = hms_access::RequestContext::new(
        "chronicle-cache-test".to_owned(),
        claims.session_id,
        user.clone(),
        user.features.clone(),
        hms_access::OffsiteState::Onsite,
        hms_access::ReauthState::from_authentication_time(Utc::now()),
    )
    .with_authorization_clock(authorization_clock);

    let list_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(list_response.status(), StatusCode::OK);
    let list_body = json_body(list_response).await;
    let patient_id = Uuid::parse_str(
        list_body["data"][0]["id"]
            .as_str()
            .expect("patient id exists"),
    )
    .expect("patient id is a uuid");
    let query = hms_api::services::patients::ChronicleTimelineQuery {
        cursor: None,
        limit: Some(20),
        entry_type: None,
        search: None,
        encounter_id: None,
    };

    let (first, first_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .get_patient_chronicle(&ctx, patient_id, query.clone())
            .await
    })
    .await;
    first.expect("first Chronicle startup succeeds");
    assert!(
        first_queries > 0,
        "first Chronicle startup should hydrate from the database"
    );

    let (second, second_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .get_patient_chronicle(&ctx, patient_id, query.clone())
            .await
    })
    .await;
    second.expect("cached Chronicle startup succeeds");
    assert_eq!(
        second_queries, 1,
        "same scoped Chronicle startup should recheck access before serving cached PHI"
    );

    let cross_session_ctx = hms_access::RequestContext::new(
        "chronicle-cross-session-cache-test".to_owned(),
        Uuid::new_v4(),
        user.clone(),
        user.features.clone(),
        hms_access::OffsiteState::Onsite,
        hms_access::ReauthState::from_authentication_time(Utc::now()),
    )
    .with_authorization_clock(authorization_clock);
    let (cross_session, cross_session_queries) =
        hms_observability::with_request_query_counter(async {
            app.state()
                .patients_service()
                .get_patient_chronicle(&cross_session_ctx, patient_id, query.clone())
                .await
        })
        .await;
    cross_session.expect("cross-session cached Chronicle startup succeeds");
    assert_eq!(
        cross_session_queries, 1,
        "Chronicle startup cache should survive session refresh while rechecking access"
    );

    let offsite_ctx = hms_access::RequestContext::new(
        "chronicle-offsite-cache-test".to_owned(),
        Uuid::new_v4(),
        user.clone(),
        user.features.clone(),
        hms_access::OffsiteState::OffsiteReadOnly,
        hms_access::ReauthState::from_authentication_time(Utc::now()),
    )
    .with_authorization_clock(authorization_clock);
    let (offsite, offsite_queries) = hms_observability::with_request_query_counter(async {
        app.state()
            .patients_service()
            .get_patient_chronicle(&offsite_ctx, patient_id, query)
            .await
    })
    .await;
    let offsite = offsite.expect("offsite Chronicle startup succeeds");
    assert!(
        offsite_queries > 0,
        "offsite Chronicle startup must not reuse an onsite access-decision cache entry"
    );
    assert!(
        offsite.permissions.read_only,
        "offsite Chronicle startup should remain read-only"
    );
}

#[tokio::test]
async fn patient_chronicle_startup_is_shaped_bounded_and_query_budgeted() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::ClinicalSummary,
    )
    .await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let list_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(list_response.status(), StatusCode::OK);
    let list_body = json_body(list_response).await;
    let patient_id = list_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists");

    let (response, observed_queries) = hms_observability::with_request_query_counter(async {
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/v2/patients/{patient_id}/chronicle?limit=20"))
                    .header(AUTHORIZATION, auth_header)
                    .body(Body::empty())
                    .expect("request builds"),
            )
            .await
    })
    .await;
    let response = response.expect("chronicle startup succeeds");
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        observed_queries <= 3,
        "Chronicle startup should stay within the request-context, patient, and shaped-read budget; observed {observed_queries}"
    );

    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("response body reads");
    assert!(
        bytes.len() <= 150 * 1024,
        "Chronicle startup payload was {} bytes, above the 150KiB first-view budget",
        bytes.len()
    );
    let body: Value = serde_json::from_slice(&bytes).expect("response body is json");

    let startup = &body["data"];
    assert!(startup["patient"]["id"] == patient_id);
    for field in ["patient_code", "display_name", "date_of_birth", "sex"] {
        assert!(
            startup["patient"][field].is_string(),
            "missing patient.{field}"
        );
    }
    for field in ["encounter", "admission"] {
        assert!(startup["active_context"].get(field).is_some());
    }
    for field in ["problems", "allergies", "medications", "labs", "vitals"] {
        assert!(
            startup["summaries"][field].is_array(),
            "missing summaries.{field}"
        );
    }
    for field in ["care_team", "notes", "prescriptions"] {
        assert!(startup[field].is_array(), "missing {field}");
    }
    for alias in [
        "identity",
        "active_encounter",
        "active_admission",
        "active_medications",
        "allergies",
        "lab_results",
        "latest_vitals",
        "problems",
        "chart_entries",
    ] {
        assert!(
            startup.get(alias).is_none(),
            "redundant startup field {alias}"
        );
    }
    assert!(startup["generated_at"].is_string());
    assert!(startup["access_source"].is_string());
    let encounter_ids = startup["encounters"]
        .as_array()
        .expect("encounters is an array")
        .iter()
        .filter_map(|encounter| encounter["id"].as_str())
        .collect::<std::collections::HashSet<_>>();
    for entry in startup["timeline"]["data"]
        .as_array()
        .expect("timeline data is an array")
        .iter()
    {
        if let Some(encounter_id) = entry["encounter_id"].as_str() {
            assert!(
                encounter_ids.contains(encounter_id),
                "encounter-linked timeline entry must be present in Chronicle visit focus options"
            );
        }
    }
    assert!(startup["timeline"].get("results").is_none());
    assert_eq!(startup["timeline"]["page"]["limit"], 20);
    assert_eq!(startup["permissions"]["can_view_chronicle"], true);
}

#[tokio::test]
async fn patient_validation_rules_are_available_from_v2_contract() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients/validation-rules")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("validation rules request succeeds");

    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    let rules = body["data"].as_array().expect("rules are returned as data");
    assert!(
        rules.iter().any(|rule| {
            rule["field_name"] == "first_name"
                && rule["is_required"] == true
                && rule["is_active"] == true
        }),
        "baseline first_name required rule is exposed"
    );
    assert_eq!(body["page"]["has_next"], false);
}

#[tokio::test]
async fn patient_update_and_context_list_are_patient_access_scoped() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let list_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(list_response.status(), StatusCode::OK);
    let list_body = json_body(list_response).await;
    let patient_id = list_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists");

    let update_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/patients/{patient_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .header("x-request-id", "patient-update-test")
                .body(Body::from(
                    json!({
                        "first_name": "Akua",
                        "last_name": "Mensah",
                        "status": "active"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("patient update succeeds");
    let update_status = update_response.status();
    let update_body = json_body(update_response).await;
    assert_eq!(update_status, StatusCode::OK, "{update_body}");
    assert_eq!(update_body["data"]["first_name"], "Akua");
    assert_eq!(update_body["data"]["display_name"], "Akua Mensah");

    let context_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients/context?limit=5")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient context list succeeds");
    let context_status = context_response.status();
    let context_body = json_body(context_response).await;
    assert_eq!(context_status, StatusCode::OK, "{context_body}");
    assert_eq!(context_body["data"][0]["id"], patient_id);
    assert!(context_body["data"][0]["context_kind"].is_string());

    let filtered_context_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/context?limit=5&patient_id={patient_id}"
                ))
                .header(AUTHORIZATION, auth_header)
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("filtered patient context list succeeds");
    let filtered_context_status = filtered_context_response.status();
    let filtered_context_body = json_body(filtered_context_response).await;
    assert_eq!(
        filtered_context_status,
        StatusCode::OK,
        "{filtered_context_body}"
    );
    let filtered_context_data = filtered_context_body["data"]
        .as_array()
        .expect("filtered context data array");
    assert!(!filtered_context_data.is_empty());
    assert!(filtered_context_data
        .iter()
        .all(|entry| entry["id"] == patient_id));

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/patients/{patient_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .header("content-type", "application/json")
                .body(Body::from(json!({ "first_name": "Denied" }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("patient update denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}
