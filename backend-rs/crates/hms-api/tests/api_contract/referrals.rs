use super::*;

#[tokio::test]
async fn addressed_referrals_are_visible_and_actionable_in_the_exact_receiving_queue() {
    let app = app().await;
    let facility = app.state().facility_id();
    let pool = app.db_pool().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let (sender, receiver, patient): (Uuid, Uuid, Uuid) = sqlx::query_as(
        "SELECT (SELECT id FROM users WHERE facility_id=$1 AND email='owner@hms.local'),
                (SELECT id FROM users WHERE facility_id=$1 AND email='limited@hms.local'),
                (SELECT id FROM patients WHERE facility_id=$1 LIMIT 1)",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO user_features(user_id, feature_key) VALUES ($1,'patients'),($1,'referrals') ON CONFLICT DO NOTHING")
        .bind(receiver).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO user_permissions(user_id, permission_code) VALUES ($1,'patient.demographics.view'),($1,'referral.manage') ON CONFLICT DO NOTHING")
        .bind(receiver).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO user_patient_visibility(user_id, visibility) VALUES ($1,'demographics') ON CONFLICT DO NOTHING")
        .bind(receiver).execute(&pool).await.unwrap();
    let receiver_actor = Actor::login(&app, "limited@hms.local").await;
    let unit: Uuid = sqlx::query_scalar("INSERT INTO organization_units(id,facility_id,code,name,unit_type) VALUES (gen_random_uuid(),$1,'TEST-RECEIVE','Synthetic receiving service','service') RETURNING id")
        .bind(facility).fetch_one(&pool).await.unwrap();
    let create = |destination| json!({ "patient_id": patient, "destination": { "kind": "service", "id": destination }, "priority": "routine" });
    let impossible = api_post_json(
        app.clone(),
        &owner,
        "/api/v2/referrals",
        create(Uuid::new_v4()),
    )
    .await;
    assert_json_status(impossible, StatusCode::CONFLICT).await;
    let referral = assert_json_status(
        api_post_json(app.clone(), &owner, "/api/v2/referrals", create(unit)).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        referral["data"]["to_service"],
        "Synthetic receiving service"
    );
    let referral_id = referral["data"]["id"].as_str().unwrap();
    let detail = format!("/api/v2/referrals/{referral_id}");
    let accept = format!("{detail}/accept");
    assert_json_status(
        api_get(app.clone(), &receiver_actor, &detail).await,
        StatusCode::NOT_FOUND,
    )
    .await;
    let sent = assert_json_status(
        api_get(app.clone(), &owner, "/api/v2/referrals?mailbox=sent").await,
        StatusCode::OK,
    )
    .await;
    assert!(sent["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["id"] == referral_id));
    assert_json_status(
        api_post_json(app.clone(), &owner, &accept, json!({})).await,
        StatusCode::FORBIDDEN,
    )
    .await;

    sqlx::query("INSERT INTO permission_assignments(id,facility_id,grantee_user_id,permission_code,scope_type,scope_id,granted_by_user_id,status) VALUES(gen_random_uuid(),$1,$2,'referral.manage','organization_unit',$3,$4,'active')")
        .bind(facility).bind(receiver).bind(unit).bind(sender).execute(&pool).await.unwrap();
    let inbox = assert_json_status(
        api_get(
            app.clone(),
            &receiver_actor,
            "/api/v2/referrals?mailbox=inbox",
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert!(inbox["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["id"] == referral_id));
    let accepted = assert_json_status(
        api_post_json(app.clone(), &receiver_actor, accept, json!({})).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(accepted["data"]["status"], "accepted");
}

#[tokio::test]
async fn clinic_waitlist_promotion_and_cancel_publish_with_audit_atomically() {
    let app = app().await;
    let facility = app.state().facility_id();
    let pool = app.db_pool().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let patient: Uuid =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .expect("synthetic local patient exists");
    let created = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/referrals/clinic-waitlist",
            json!({"patient_id": patient, "service": "Medicine", "priority": "routine"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let entry: Uuid = created["data"]["id"].as_str().unwrap().parse().unwrap();
    let entry_path = format!("/api/v2/referrals/clinic-waitlist/{entry}");
    let promote_path = format!("{entry_path}/promote");
    let cancel_path = format!("{entry_path}/cancel");
    let first_start = "2099-02-13T10:00:00Z"
        .parse::<chrono::DateTime<Utc>>()
        .unwrap();
    let second_start = first_start + Duration::hours(1);
    let booking = |starts_at| {
        json!({
            "starts_at": starts_at,
            "ends_at": starts_at + Duration::minutes(30),
            "manual_booking_reason": "Synthetic waitlist promotion"
        })
    };
    let cancellation = json!({"reason": "Synthetic waitlist cancellation"});

    // A rejected audit must roll back the booking and entry transition.
    sqlx::query(
        "ALTER TABLE audit_events ADD CONSTRAINT test_reject_waitlist_audit
         CHECK (event_type NOT IN ('clinic_waitlist.promoted', 'clinic_waitlist.cancelled')) NOT VALID",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_json_status(
        api_post_json(app.clone(), &owner, &promote_path, booking(first_start)).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_json_status(
        api_post_json(app.clone(), &owner, &cancel_path, cancellation.clone()).await,
        StatusCode::CONFLICT,
    )
    .await;
    let unchanged = assert_json_status(
        api_get(app.clone(), &owner, &entry_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(unchanged["data"]["status"], "waiting");
    assert!(unchanged["data"]["scheduled_appointment_id"].is_null());
    let booking_counts = || async {
        sqlx::query_as::<_, (i64, i64)>(
            "SELECT count(DISTINCT a.id), count(h.id)
             FROM appointments a
             LEFT JOIN appointment_history h ON h.appointment_id = a.id
               AND h.facility_id = a.facility_id AND h.event_type = 'manual_booked'
             WHERE a.facility_id = $1 AND a.patient_id = $2 AND a.starts_at IN ($3, $4)",
        )
        .bind(facility)
        .bind(patient)
        .bind(first_start)
        .bind(second_start)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(booking_counts().await, (0, 0));
    sqlx::query("ALTER TABLE audit_events DROP CONSTRAINT test_reject_waitlist_audit")
        .execute(&pool)
        .await
        .unwrap();

    // Different non-overlapping times isolate waitlist exclusivity from
    // the ordinary patient/time overlap rule.
    let (first, second) = tokio::join!(
        api_post_json(app.clone(), &owner, &promote_path, booking(first_start)),
        api_post_json(app.clone(), &owner, &promote_path, booking(second_start)),
    );
    let (winner, rejected) = if first.status() == StatusCode::OK {
        (first, second)
    } else {
        (second, first)
    };
    let promoted = assert_json_status(winner, StatusCode::OK).await;
    assert_eq!(promoted["data"]["status"], "promoted");
    assert_json_status(rejected, StatusCode::CONFLICT).await;
    assert_json_status(
        api_post_json(app.clone(), &owner, &promote_path, booking(first_start)).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_json_status(
        api_post_json(app.clone(), &owner, &cancel_path, cancellation).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(booking_counts().await, (1, 1));

    let audit: Vec<(String, serde_json::Value)> = sqlx::query_as(
        "SELECT event_type, metadata FROM audit_events
         WHERE facility_id = $1 AND resource_type = 'clinic_waitlist_entry' AND resource_id = $2",
    )
    .bind(facility)
    .bind(entry)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        audit,
        vec![(
            "clinic_waitlist.promoted".to_owned(),
            json!({"appointment_id": promoted["data"]["scheduled_appointment_id"]}),
        )],
    );
}

#[tokio::test]
async fn clinic_waitlist_filters_active_entries_before_cursor_paging() {
    let app = app().await;
    let facility = app.state().facility_id();
    let pool = app.db_pool().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::Demographics,
    )
    .await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let patient: Uuid =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .expect("synthetic local patient exists");

    let oldest = "2000-01-01T00:00:00Z"
        .parse::<chrono::DateTime<Utc>>()
        .expect("valid fixture timestamp");
    for (position, status) in ["cancelled", "waiting", "offered", "promoted"]
        .into_iter()
        .enumerate()
    {
        sqlx::query(
            "INSERT INTO clinic_waitlist_entries
                (id, facility_id, patient_id, service, priority, status, created_at)
             VALUES ($1, $2, $3, 'Medicine', 'routine', $4, $5)",
        )
        .bind(Uuid::new_v4())
        .bind(facility)
        .bind(patient)
        .bind(status)
        .bind(oldest + Duration::seconds(position as i64))
        .execute(&pool)
        .await
        .expect("synthetic waitlist entry inserts");
    }

    let active_path = "/api/v2/referrals/clinic-waitlist?limit=1&active_only=true";
    let first = api_get(app.clone(), &owner, active_path).await;
    assert_eq!(first.status(), StatusCode::OK);
    let first = json_body(first).await;
    assert_eq!(first["data"].as_array().unwrap().len(), 1);
    assert_eq!(first["data"][0]["status"], "waiting");
    assert_eq!(first["page"]["has_next"], true);
    let cursor = first["page"]["next_cursor"].as_str().expect("next cursor");

    let second = api_get(
        app.clone(),
        &owner,
        format!("{active_path}&cursor={cursor}"),
    )
    .await;
    assert_eq!(second.status(), StatusCode::OK);
    let second = json_body(second).await;
    assert_eq!(second["data"].as_array().unwrap().len(), 1);
    assert_eq!(second["data"][0]["status"], "offered");
    assert_eq!(second["page"]["has_next"], false);
    assert!(second["page"]["next_cursor"].is_null());
    let offered_id = second["data"][0]["id"].as_str().unwrap();
    let offered_path = format!("/api/v2/referrals/clinic-waitlist/{offered_id}");
    let exact = api_get(app.clone(), &owner, &offered_path).await;
    assert_eq!(exact.status(), StatusCode::OK);
    assert_eq!(json_body(exact).await["data"], second["data"][0]);

    let foreign_facility = Uuid::new_v4();
    let foreign_entry = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         SELECT $1, 'SYN-WAIT-FOREIGN', 'Synthetic foreign waitlist', deployment_profile
         FROM facilities WHERE id = $2",
    )
    .bind(foreign_facility)
    .bind(facility)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO clinic_waitlist_entries (id, facility_id, patient_id, service, priority, status)
         VALUES ($1, $2, $3, 'Medicine', 'routine', 'offered')",
    )
    .bind(foreign_entry)
    .bind(foreign_facility)
    .bind(patient)
    .execute(&pool)
    .await
    .unwrap();
    for id in [foreign_entry, Uuid::new_v4()] {
        let missing = api_get(
            app.clone(),
            &owner,
            format!("/api/v2/referrals/clinic-waitlist/{id}"),
        )
        .await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            json_body(missing).await["error"]["code"],
            "clinic_waitlist_not_found"
        );
    }

    for unfiltered_path in [
        "/api/v2/referrals/clinic-waitlist?limit=1",
        "/api/v2/referrals/clinic-waitlist?limit=1&active_only=false",
    ] {
        let unfiltered = api_get(app.clone(), &owner, unfiltered_path).await;
        assert_eq!(unfiltered.status(), StatusCode::OK);
        let unfiltered = json_body(unfiltered).await;
        assert_eq!(unfiltered["data"][0]["status"], "cancelled");
        let cancelled_id = unfiltered["data"][0]["id"].as_str().unwrap();
        let cancelled = api_get(
            app.clone(),
            &owner,
            format!("/api/v2/referrals/clinic-waitlist/{cancelled_id}"),
        )
        .await;
        assert_eq!(cancelled.status(), StatusCode::NOT_FOUND);
    }

    let limited = Actor::login(&app, "limited@hms.local").await;
    let denied = api_get(app.clone(), &limited, active_path).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        api_get(app, &limited, offered_path).await.status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn referrals_sla_and_clinic_waitlist_are_patient_access_scoped() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let patient_response = app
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
    assert_eq!(patient_response.status(), StatusCode::OK);
    let patient_body = json_body(patient_response).await;
    let patient_id = patient_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists")
        .to_owned();

    let services = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/scheduling/services?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("scheduling services load");
    assert_eq!(services.status(), StatusCode::OK);
    let services_body = json_body(services).await;
    let service_id = services_body["data"][0]["id"]
        .as_str()
        .expect("service id exists")
        .to_owned();

    let clinics = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/clinics?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("clinics load");
    assert_eq!(clinics.status(), StatusCode::OK);
    let clinics_body = json_body(clinics).await;
    let clinic_id = clinics_body["data"][0]["id"]
        .as_str()
        .expect("clinic id exists")
        .to_owned();

    let referral_session_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/sessions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "clinic_id": clinic_id,
                        "owner_type": "clinic",
                        "owner_id": clinic_id,
                        "name": "Referral scheduling block",
                        "mode": "capacity_block",
                        "starts_at": "2026-05-20T09:00:00Z",
                        "ends_at": "2026-05-20T10:00:00Z",
                        "capacity": 1,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("referral scheduling session create succeeds");
    assert_eq!(referral_session_response.status(), StatusCode::OK);
    let referral_session_body = json_body(referral_session_response).await;
    let referral_session_id = referral_session_body["data"]["id"]
        .as_str()
        .expect("referral session id exists")
        .to_owned();

    let waitlist_session_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/sessions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "clinic_id": clinic_id,
                        "owner_type": "clinic",
                        "owner_id": clinic_id,
                        "name": "Waitlist promotion block",
                        "mode": "capacity_block",
                        "starts_at": "2026-05-21T10:00:00Z",
                        "ends_at": "2026-05-21T11:00:00Z",
                        "capacity": 1,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("waitlist scheduling session create succeeds");
    assert_eq!(waitlist_session_response.status(), StatusCode::OK);
    let waitlist_session_body = json_body(waitlist_session_response).await;
    let waitlist_session_id = waitlist_session_body["data"]["id"]
        .as_str()
        .expect("waitlist session id exists")
        .to_owned();

    let referral_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/referrals")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "to_service": "Medicine",
                        "priority": "urgent",
                        "reason": "Medical review"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("referral create succeeds");
    assert_eq!(referral_response.status(), StatusCode::OK);
    let referral_body = json_body(referral_response).await;
    assert_eq!(referral_body["data"]["status"], "sent");
    assert_eq!(referral_body["data"]["reason"], "Medical review");
    assert!(referral_body["data"]["sla_due_at"].is_string());
    let referral_id = referral_body["data"]["id"]
        .as_str()
        .expect("referral id exists");

    let accept_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/referrals/{referral_id}/accept"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "acceptance_notes": "Accepted for same-day review" }).to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("referral accept succeeds");
    assert_eq!(accept_response.status(), StatusCode::OK);
    let accept_body = json_body(accept_response).await;
    assert_eq!(accept_body["data"]["status"], "accepted");
    assert_eq!(
        accept_body["data"]["acceptance_notes"],
        "Accepted for same-day review"
    );

    let schedule_referral_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/referrals")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "to_service": "Eye Clinic",
                        "priority": "routine",
                        "reason": "Ophthalmology review"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("schedule referral create succeeds");
    assert_eq!(schedule_referral_response.status(), StatusCode::OK);
    let schedule_referral_body = json_body(schedule_referral_response).await;
    let schedule_referral_id = schedule_referral_body["data"]["id"]
        .as_str()
        .expect("schedule referral id exists");
    let direct_referral_schedule_without_reason = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/referrals/{schedule_referral_id}/schedule"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "starts_at": "2026-05-20T09:00:00Z",
                        "ends_at": "2026-05-20T09:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("direct referral schedule without reason is handled");
    assert_eq!(
        direct_referral_schedule_without_reason.status(),
        StatusCode::BAD_REQUEST
    );

    let scheduled_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/referrals/{schedule_referral_id}/schedule"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "starts_at": "2026-05-20T09:00:00Z",
                        "ends_at": "2026-05-20T09:30:00Z",
                        "session_id": referral_session_id,
                        "service_id": service_id,
                        "clinic_id": clinic_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("referral schedule succeeds");
    assert_eq!(scheduled_response.status(), StatusCode::OK);
    let scheduled_body = json_body(scheduled_response).await;
    assert_eq!(scheduled_body["data"]["status"], "scheduled");
    assert!(scheduled_body["data"]["scheduled_appointment_id"].is_string());
    assert!(scheduled_body["data"]["scheduled_at"].is_string());
    let scheduled_appointment_id = scheduled_body["data"]["scheduled_appointment_id"]
        .as_str()
        .expect("scheduled appointment id exists");
    let scheduled_appointment_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/appointments/{scheduled_appointment_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("scheduled appointment detail succeeds");
    assert_eq!(scheduled_appointment_response.status(), StatusCode::OK);
    let scheduled_appointment_body = json_body(scheduled_appointment_response).await;
    assert_eq!(
        scheduled_appointment_body["data"]["clinic_session_id"],
        referral_session_id
    );

    let detail_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/referrals/{referral_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("referral detail succeeds");
    assert_eq!(detail_response.status(), StatusCode::OK);
    let detail_body = json_body(detail_response).await;
    assert_eq!(detail_body["data"]["id"], referral_id);

    let sla_state_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/referrals/{referral_id}/sla-state"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("referral SLA state succeeds");
    assert_eq!(sla_state_response.status(), StatusCode::OK);
    let sla_state_body = json_body(sla_state_response).await;
    assert_eq!(sla_state_body["data"]["referral_id"], referral_id);
    assert_eq!(sla_state_body["data"]["status"], "accepted");

    let context_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/referrals/{referral_id}/response"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("response context request builds"),
        )
        .await
        .expect("response context loads");
    assert_eq!(context_response.status(), StatusCode::OK);
    let context = json_body(context_response).await;
    let complete_response=app.clone().oneshot(Request::builder().method(Method::POST).uri(format!("/api/v2/patients/{patient_id}/referrals/{referral_id}/response/commands")).header(AUTHORIZATION,auth_header.clone()).header("content-type","application/json").body(Body::from(json!({"client_request_id":Uuid::new_v4(),"expected_version":context["data"]["version"],"expected_context_token":context["data"]["context_token"],"operation":"complete","specialist_notes":"Specialist review completed","recommendations":"Continue care and follow up","amendment_reason":null}).to_string())).expect("reviewed complete request builds")).await.expect("reviewed referral completes");
    assert_eq!(complete_response.status(), StatusCode::OK);
    let complete_body = json_body(complete_response).await;
    assert!(complete_body["data"]["response"]["status"] == "completed");
    assert!(complete_body["data"]["response"]["specialist_notes"] == "Specialist review completed");

    let decline_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/referrals")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "to_service": "Surgery",
                        "priority": "routine",
                        "reason": "Surgical review"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("decline referral create succeeds");
    assert_eq!(decline_response.status(), StatusCode::OK);
    let decline_body = json_body(decline_response).await;
    let decline_referral_id = decline_body["data"]["id"]
        .as_str()
        .expect("decline referral id exists");
    let declined_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/referrals/{decline_referral_id}/decline"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "decline_reason": "Needs orthopedics instead" }).to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("referral decline succeeds");
    assert_eq!(declined_response.status(), StatusCode::OK);
    let declined_body = json_body(declined_response).await;
    assert_eq!(declined_body["data"]["status"], "declined");
    assert_eq!(
        declined_body["data"]["decline_reason"],
        "Needs orthopedics instead"
    );

    let sla_dashboard_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/referrals/sla-dashboard")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("referral SLA dashboard succeeds");
    assert_eq!(sla_dashboard_response.status(), StatusCode::OK);
    let sla_dashboard_body = json_body(sla_dashboard_response).await;
    assert!(sla_dashboard_body["data"]["risk_summary"]["total"]
        .as_i64()
        .is_some());

    let waitlist_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/referrals/clinic-waitlist")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service": "Medicine",
                        "priority": "urgent"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("waitlist create succeeds");
    assert_eq!(waitlist_response.status(), StatusCode::OK);
    let waitlist_body = json_body(waitlist_response).await;
    assert_eq!(waitlist_body["data"]["status"], "waiting");

    let offer_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/referrals/clinic-waitlist/offer-next")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "service": "Medicine" }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("offer next succeeds");
    assert_eq!(offer_response.status(), StatusCode::OK);
    let offer_body = json_body(offer_response).await;
    assert_eq!(offer_body["data"]["status"], "offered");
    let waitlist_id = offer_body["data"]["id"]
        .as_str()
        .expect("waitlist id exists");

    let promote_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/referrals/clinic-waitlist/{waitlist_id}/promote"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "starts_at": "2026-05-21T10:00:00Z",
                        "ends_at": "2026-05-21T10:30:00Z",
                        "session_id": waitlist_session_id,
                        "service_id": service_id,
                        "clinic_id": clinic_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("waitlist promote succeeds");
    assert_eq!(promote_response.status(), StatusCode::OK);
    let promote_body = json_body(promote_response).await;
    assert_eq!(promote_body["data"]["status"], "promoted");
    assert!(promote_body["data"]["scheduled_appointment_id"].is_string());
    let waitlist_appointment_id = promote_body["data"]["scheduled_appointment_id"]
        .as_str()
        .expect("waitlist appointment id exists");
    let waitlist_appointment_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/appointments/{waitlist_appointment_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("waitlist appointment detail succeeds");
    assert_eq!(waitlist_appointment_response.status(), StatusCode::OK);
    let waitlist_appointment_body = json_body(waitlist_appointment_response).await;
    assert_eq!(
        waitlist_appointment_body["data"]["clinic_session_id"],
        waitlist_session_id
    );

    let cancel_waitlist_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/referrals/clinic-waitlist")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service": "Surgery",
                        "priority": "routine"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancel waitlist create succeeds");
    assert_eq!(cancel_waitlist_response.status(), StatusCode::OK);
    let cancel_waitlist_body = json_body(cancel_waitlist_response).await;
    let cancel_waitlist_id = cancel_waitlist_body["data"]["id"]
        .as_str()
        .expect("cancel waitlist id exists");
    let cancel_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/referrals/clinic-waitlist/{cancel_waitlist_id}/cancel"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "reason": "Patient no longer needs referral" }).to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("waitlist cancel succeeds");
    assert_eq!(cancel_response.status(), StatusCode::OK);
    let cancel_body = json_body(cancel_response).await;
    assert_eq!(cancel_body["data"]["status"], "cancelled");
    assert_eq!(
        cancel_body["data"]["cancellation_reason"],
        "Patient no longer needs referral"
    );

    let list_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/referrals?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("referral list succeeds");
    assert_eq!(list_response.status(), StatusCode::OK);
    let list_body = json_body(list_response).await;
    assert_eq!(list_body["page"]["limit"], 1);

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/referrals?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("referral denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}
