use super::*;

#[tokio::test]
async fn scheduling_sessions_are_backend_authoritative_and_arrivals_create_visits() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let services = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/scheduling/services?limit=10")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("services list succeeds");
    assert_eq!(services.status(), StatusCode::OK);
    let services_body = json_body(services).await;
    let service_id = services_body["data"][0]["id"]
        .as_str()
        .expect("service id exists");
    assert_eq!(services_body["data"][0]["code"], "general");

    let invalid_service = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/services")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id": Uuid::new_v4(),
                        "code": "bad-duration",
                        "name": "Bad duration",
                        "default_duration_minutes": 0
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("invalid service duration is handled");
    assert_eq!(invalid_service.status(), StatusCode::BAD_REQUEST);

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
        .expect("clinics list succeeds");
    assert_eq!(clinics.status(), StatusCode::OK);
    let clinics_body = json_body(clinics).await;
    let clinic_id = clinics_body["data"][0]["id"]
        .as_str()
        .expect("clinic id exists");

    let unknown_clinic_id = Uuid::new_v4();
    let invalid_session_clinic = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/sessions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "clinic_id": unknown_clinic_id,
                        "owner_type": "clinic",
                        "owner_id": unknown_clinic_id,
                        "name": "Unknown clinic block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-01T08:00:00Z",
                        "ends_at": "2026-06-01T12:00:00Z",
                        "capacity": 1
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("unknown clinic session is handled");
    assert_eq!(invalid_session_clinic.status(), StatusCode::BAD_REQUEST);

    let invalid_template_weekday = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/templates")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "clinic_id": clinic_id,
                        "owner_type": "clinic",
                        "owner_id": clinic_id,
                        "name": "Invalid weekday template",
                        "mode": "capacity_block",
                        "weekdays": [0],
                        "starts_on": "2026-06-01",
                        "start_time": "13:00:00",
                        "end_time": "15:00:00",
                        "capacity": 4
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("invalid template weekday is handled");
    assert_eq!(invalid_template_weekday.status(), StatusCode::BAD_REQUEST);

    let unknown_service_id = Uuid::new_v4();
    let invalid_session_service = app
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
                        "name": "Invalid service block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-01T08:00:00Z",
                        "ends_at": "2026-06-01T12:00:00Z",
                        "capacity": 1,
                        "allowed_service_ids": [unknown_service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("invalid session service is handled");
    assert_eq!(invalid_session_service.status(), StatusCode::BAD_REQUEST);

    let unsupported_resource_owner = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/sessions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "owner_type": "resource",
                        "owner_id": Uuid::new_v4(),
                        "name": "Unregistered resource block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-01T08:00:00Z",
                        "ends_at": "2026-06-01T12:00:00Z",
                        "capacity": 1
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("unsupported resource owner is handled");
    assert_eq!(unsupported_resource_owner.status(), StatusCode::BAD_REQUEST);

    let service_owner_without_service = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/sessions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "owner_type": "service",
                        "name": "Missing service owner block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-01T08:00:00Z",
                        "ends_at": "2026-06-01T12:00:00Z",
                        "capacity": 1
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("missing service owner is handled");
    assert_eq!(
        service_owner_without_service.status(),
        StatusCode::BAD_REQUEST
    );

    let template = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/templates")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "clinic_id": clinic_id,
                        "service_code": "general",
                        "owner_type": "clinic",
                        "owner_id": clinic_id,
                        "name": "General OPD Monday Wednesday afternoon",
                        "mode": "capacity_block",
                        "weekdays": [1, 3],
                        "starts_on": "2026-06-01",
                        "start_time": "13:00:00",
                        "end_time": "15:00:00",
                        "capacity": 4,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("template create succeeds");
    assert_eq!(template.status(), StatusCode::OK);
    let template_body = json_body(template).await;
    let template_id = template_body["data"]["id"]
        .as_str()
        .expect("template id exists");
    assert_eq!(template_body["data"]["weekdays"], json!([1, 3]));

    let listed_templates = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/scheduling/templates?clinic_id={clinic_id}&service_id={service_id}&limit=10"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("template list succeeds");
    assert_eq!(listed_templates.status(), StatusCode::OK);
    let listed_templates_body = json_body(listed_templates).await;
    assert!(listed_templates_body["data"]
        .as_array()
        .expect("template data is an array")
        .iter()
        .any(|item| item["id"] == template_id));

    let generated = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/templates/generate")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "template_id": template_id,
                        "start_date": "2026-06-08",
                        "end_date": "2026-06-10"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("template generation succeeds");
    assert_eq!(generated.status(), StatusCode::OK);
    let generated_body = json_body(generated).await;
    assert_eq!(generated_body["data"]["generated_count"], 2);
    assert_eq!(generated_body["data"]["skipped_count"], 0);
    assert!(generated_body["data"]["sessions"]
        .as_array()
        .expect("generated sessions are an array")
        .iter()
        .all(|session| session["source_template_id"] == template_id));

    let generated_again = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/templates/generate")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "template_id": template_id,
                        "start_date": "2026-06-08",
                        "end_date": "2026-06-10"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("repeat template generation succeeds");
    assert_eq!(generated_again.status(), StatusCode::OK);
    let generated_again_body = json_body(generated_again).await;
    assert_eq!(generated_again_body["data"]["generated_count"], 0);
    assert_eq!(generated_again_body["data"]["skipped_count"], 2);

    let patients = app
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
    assert_eq!(patients.status(), StatusCode::OK);
    let patients_body = json_body(patients).await;
    let patient_id = patients_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists");

    let session = app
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
                        "service_code": "general",
                        "owner_type": "clinic",
                        "owner_id": clinic_id,
                        "name": "General OPD morning block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-02T08:00:00Z",
                        "ends_at": "2026-06-02T12:00:00Z",
                        "capacity": 1,
                        "allow_overbooking": true,
                        "overbook_limit": 1,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("session create succeeds");
    assert_eq!(session.status(), StatusCode::OK);
    let session_body = json_body(session).await;
    let session_id = session_body["data"]["id"]
        .as_str()
        .expect("session id exists");
    assert_eq!(session_body["data"]["mode"], "capacity_block");
    assert_eq!(session_body["data"]["remaining_capacity"], 1);

    let availability = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/scheduling/availability?start_date=2026-06-02&clinic_id={clinic_id}&service_id={service_id}&limit=20"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("availability succeeds");
    assert_eq!(availability.status(), StatusCode::OK);
    let availability_body = json_body(availability).await;
    let session_slot = availability_body["data"]["slots"]
        .as_array()
        .expect("availability slots are an array")
        .iter()
        .find(|slot| slot["session_id"] == session_id)
        .expect("created session slot is returned");
    assert_eq!(session_slot["status"], "free");
    assert_eq!(session_slot["capacity"]["remaining"], 1);

    let constrained_session_without_service = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "session_id": session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-02T08:00:00Z",
                        "ends_at": "2026-06-02T08:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("constrained session booking denial succeeds");
    assert_eq!(
        constrained_session_without_service.status(),
        StatusCode::CONFLICT
    );

    let appointment = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-02T08:00:00Z",
                        "ends_at": "2026-06-02T08:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("booking succeeds");
    assert_eq!(appointment.status(), StatusCode::OK);
    let appointment_body = json_body(appointment).await;
    let appointment_id = appointment_body["data"]["appointment"]["id"]
        .as_str()
        .expect("appointment id exists");
    assert_eq!(
        appointment_body["data"]["appointment"]["clinic_session_id"],
        session_id
    );

    let capacity_block_without_overbook_reason = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-02T09:00:00Z",
                        "ends_at": "2026-06-02T09:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("booking denial succeeds");
    assert_eq!(
        capacity_block_without_overbook_reason.status(),
        StatusCode::CONFLICT
    );

    let overbooked = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-02T09:00:00Z",
                        "ends_at": "2026-06-02T09:30:00Z",
                        "overbook_reason": "Clinician approved urgent review"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("overbooking succeeds");
    assert_eq!(overbooked.status(), StatusCode::OK);
    let overbooked_body = json_body(overbooked).await;
    assert_eq!(
        overbooked_body["data"]["appointment"]["overbook_reason"],
        "Clinician approved urgent review"
    );

    let practitioner_user_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let unknown_practitioner_user_id = Uuid::new_v4();
    let invalid_session_practitioner = app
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
                        "service_code": "general",
                        "practitioner_user_id": unknown_practitioner_user_id,
                        "owner_type": "practitioner",
                        "owner_id": unknown_practitioner_user_id,
                        "name": "Unknown practitioner block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-04T08:00:00Z",
                        "ends_at": "2026-06-04T12:00:00Z",
                        "capacity": 1,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("unknown practitioner session is handled");
    assert_eq!(
        invalid_session_practitioner.status(),
        StatusCode::BAD_REQUEST
    );

    let practitioner_session = app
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
                        "service_code": "general",
                        "practitioner_user_id": practitioner_user_id,
                        "owner_type": "practitioner",
                        "owner_id": practitioner_user_id,
                        "name": "Practitioner exception block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-04T08:00:00Z",
                        "ends_at": "2026-06-04T12:00:00Z",
                        "capacity": 1,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("practitioner session create succeeds");
    assert_eq!(practitioner_session.status(), StatusCode::OK);
    let practitioner_session_body = json_body(practitioner_session).await;
    let practitioner_session_id = practitioner_session_body["data"]["id"]
        .as_str()
        .expect("practitioner session id exists");

    let invalid_exception_scope = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/exceptions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "starts_at": "2026-06-04T09:00:00Z",
                        "ends_at": "2026-06-04T10:00:00Z",
                        "reason": "Missing exception target"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("missing exception target is handled");
    assert_eq!(invalid_exception_scope.status(), StatusCode::BAD_REQUEST);

    let invalid_exception_session = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/exceptions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "session_id": Uuid::new_v4(),
                        "starts_at": "2026-06-04T09:00:00Z",
                        "ends_at": "2026-06-04T10:00:00Z",
                        "reason": "Unknown session"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("unknown session exception is handled");
    assert_eq!(invalid_exception_session.status(), StatusCode::BAD_REQUEST);

    let exception = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/exceptions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "practitioner_user_id": practitioner_user_id,
                        "starts_at": "2026-06-04T09:00:00Z",
                        "ends_at": "2026-06-04T10:00:00Z",
                        "reason": "Practitioner unavailable"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("exception create succeeds");
    assert_eq!(exception.status(), StatusCode::OK);
    let exception_body = json_body(exception).await;
    let exception_id = exception_body["data"]["id"]
        .as_str()
        .expect("exception id exists");

    let exception_list = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/scheduling/exceptions?start_date=2026-06-04&end_date=2026-06-04&practitioner_user_id={practitioner_user_id}&limit=10"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("exception list succeeds");
    assert_eq!(exception_list.status(), StatusCode::OK);
    let exception_list_body = json_body(exception_list).await;
    let listed_exception = exception_list_body["data"]
        .as_array()
        .expect("exception data is an array")
        .iter()
        .find(|item| item["id"] == exception_id)
        .expect("created exception is listed");
    assert_eq!(listed_exception["reason"], "Practitioner unavailable");

    let unavailable = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/scheduling/availability?start_date=2026-06-04&practitioner_user_id={practitioner_user_id}&limit=20"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("exception availability succeeds");
    assert_eq!(unavailable.status(), StatusCode::OK);
    let unavailable_body = json_body(unavailable).await;
    let practitioner_slot = unavailable_body["data"]["slots"]
        .as_array()
        .expect("availability slots are an array")
        .iter()
        .find(|slot| slot["session_id"] == practitioner_session_id)
        .expect("practitioner session slot is returned");
    assert_eq!(practitioner_slot["status"], "busy-unavailable");
    assert_eq!(practitioner_slot["capacity"]["remaining"], 0);
    assert_eq!(practitioner_slot["capacity"]["overbook_remaining"], 0);

    let practitioner_exception_booking = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": practitioner_session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-04T09:15:00Z",
                        "ends_at": "2026-06-04T09:45:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("practitioner exception booking denial succeeds");
    assert_eq!(
        practitioner_exception_booking.status(),
        StatusCode::CONFLICT
    );

    let practitioner_appointment = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": practitioner_session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-04T10:15:00Z",
                        "ends_at": "2026-06-04T10:45:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("practitioner session booking succeeds");
    assert_eq!(practitioner_appointment.status(), StatusCode::OK);
    let practitioner_appointment_body = json_body(practitioner_appointment).await;
    assert_eq!(
        practitioner_appointment_body["data"]["appointment"]["practitioner_user_id"],
        practitioner_user_id.to_string()
    );

    // The booking from 10:15 to 10:45 overlaps two slots of another session
    // for the same practitioner. Neither slot can accept even an overbooking.
    let parallel = fixture_json_post(
        &app,
        Some(&access_token),
        "/api/v2/scheduling/sessions",
        json!({
            "clinic_id": clinic_id,
            "practitioner_user_id": practitioner_user_id,
            "owner_type": "practitioner",
            "owner_id": practitioner_user_id,
            "name": "Parallel fixed slots",
            "mode": "fixed_slot",
            "slot_minutes": 30,
            "starts_at": "2026-06-04T10:00:00Z",
            "ends_at": "2026-06-04T11:30:00Z",
            "capacity": 2,
            "allow_overbooking": true,
            "overbook_limit": 1
        }),
    )
    .await;
    assert_eq!(parallel.status(), StatusCode::OK);
    let parallel = json_body(parallel).await;
    assert_eq!(parallel["data"]["booked_count"], 0);
    assert_eq!(parallel["data"]["remaining_capacity"], 2);
    assert_eq!(parallel["data"]["overbook_remaining"], 3);

    let availability = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/api/v2/scheduling/availability?start_date=2026-06-04&practitioner_user_id={practitioner_user_id}&limit=20"
            ))
            .header(AUTHORIZATION, auth_header.clone())
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(availability.status(), StatusCode::OK);
    let availability = json_body(availability).await;
    let slots: Vec<_> = availability["data"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|slot| slot["session_id"] == parallel["data"]["id"])
        .collect();
    assert_eq!(slots.len(), 3);
    for slot in &slots[..2] {
        assert_eq!(slot["status"], "busy-unavailable");
        assert_eq!(slot["capacity"]["remaining"], 0);
        assert_eq!(slot["capacity"]["overbook_remaining"], 0);
    }
    assert_eq!(slots[2]["status"], "free");
    assert_eq!(slots[2]["capacity"]["remaining"], 2);

    let manual_without_reason = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-03T10:00:00Z",
                        "ends_at": "2026-06-03T10:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("manual denial succeeds");
    assert_eq!(manual_without_reason.status(), StatusCode::BAD_REQUEST);

    let manual_with_unknown_service = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": unknown_service_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-03T10:00:00Z",
                        "ends_at": "2026-06-03T10:30:00Z",
                        "manual_booking_reason": "Walk-in fallback approved by front desk lead"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("manual unknown service denial succeeds");
    assert_eq!(
        manual_with_unknown_service.status(),
        StatusCode::BAD_REQUEST
    );

    let manual = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-03T10:00:00Z",
                        "ends_at": "2026-06-03T10:30:00Z",
                        "manual_booking_reason": "Walk-in fallback approved by front desk lead"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("manual booking succeeds");
    assert_eq!(manual.status(), StatusCode::OK);

    let cancellable_session = app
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
                        "service_code": "general",
                        "owner_type": "clinic",
                        "owner_id": clinic_id,
                        "name": "Session cancellation block",
                        "mode": "capacity_block",
                        "starts_at": "2026-06-05T08:00:00Z",
                        "ends_at": "2026-06-05T12:00:00Z",
                        "capacity": 2,
                        "allowed_service_ids": [service_id]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancellable session create succeeds");
    assert_eq!(cancellable_session.status(), StatusCode::OK);
    let cancellable_session_body = json_body(cancellable_session).await;
    let cancellable_session_id = cancellable_session_body["data"]["id"]
        .as_str()
        .expect("cancellable session id exists");

    let cancellable_appointment = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": cancellable_session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-05T08:00:00Z",
                        "ends_at": "2026-06-05T08:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancellable appointment booking succeeds");
    assert_eq!(cancellable_appointment.status(), StatusCode::OK);
    let cancellable_appointment_body = json_body(cancellable_appointment).await;
    let cancellable_appointment_id = cancellable_appointment_body["data"]["appointment"]["id"]
        .as_str()
        .expect("cancellable appointment id exists");

    let cancelled_session = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/scheduling/sessions/{cancellable_session_id}/cancel"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "reason": "Clinic closed for emergency maintenance"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("session cancellation succeeds");
    assert_eq!(cancelled_session.status(), StatusCode::OK);
    let cancelled_session_body = json_body(cancelled_session).await;
    assert_eq!(cancelled_session_body["data"]["is_active"], false);

    let appointment_after_session_cancel = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/appointments/{cancellable_appointment_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("cancelled session appointment detail succeeds");
    assert_eq!(appointment_after_session_cancel.status(), StatusCode::OK);
    let appointment_after_session_cancel_body = json_body(appointment_after_session_cancel).await;
    assert_eq!(
        appointment_after_session_cancel_body["data"]["status"],
        "cancelled"
    );
    assert_eq!(
        appointment_after_session_cancel_body["data"]["cancellation_reason"],
        "Clinic closed for emergency maintenance"
    );

    let booking_into_cancelled_session = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/scheduling/appointments/book")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "service_id": service_id,
                        "session_id": cancellable_session_id,
                        "clinic_id": clinic_id,
                        "starts_at": "2026-06-05T09:00:00Z",
                        "ends_at": "2026-06-05T09:30:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancelled session booking denial succeeds");
    assert_eq!(
        booking_into_cancelled_session.status(),
        StatusCode::CONFLICT
    );

    let cancelled_appointment_arrival = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/scheduling/appointments/{cancellable_appointment_id}/arrive"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "clinic_id": clinic_id }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("cancelled appointment arrival denial succeeds");
    assert_eq!(cancelled_appointment_arrival.status(), StatusCode::CONFLICT);

    let arrival = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/scheduling/appointments/{appointment_id}/arrive"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "clinic_id": clinic_id }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("arrival succeeds");
    assert_eq!(arrival.status(), StatusCode::OK);
    let arrival_body = json_body(arrival).await;
    assert_eq!(arrival_body["data"]["appointment_id"], appointment_id);
    assert_eq!(arrival_body["data"]["status"], "waiting");

    let duplicate_arrival = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/scheduling/appointments/{appointment_id}/arrive"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "clinic_id": clinic_id }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("duplicate arrival succeeds");
    assert_eq!(duplicate_arrival.status(), StatusCode::OK);
    let duplicate_arrival_body = json_body(duplicate_arrival).await;
    assert_eq!(
        duplicate_arrival_body["data"]["id"],
        arrival_body["data"]["id"]
    );
    assert_eq!(
        duplicate_arrival_body["data"]["appointment_id"],
        appointment_id
    );

    let appointment_after_arrival = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/appointments/{appointment_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("appointment detail succeeds");
    assert_eq!(appointment_after_arrival.status(), StatusCode::OK);
    let appointment_after_arrival_body = json_body(appointment_after_arrival).await;
    assert_eq!(
        appointment_after_arrival_body["data"]["status"],
        "checked_in"
    );

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/scheduling/sessions?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("limited scheduling list denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn fixed_session_totals_exclude_exceptions_and_rescheduling_respects_patient_time() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let send = |method: Method, path: &str, body: Value| {
        app.clone().oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };

    let clinics = json_body(
        send(Method::GET, "/api/v2/clinics?limit=1", Value::Null)
            .await
            .unwrap(),
    )
    .await;
    let clinic = clinics["data"][0]["id"].as_str().unwrap();
    let patients = json_body(
        send(Method::GET, "/api/v2/patients?limit=1", Value::Null)
            .await
            .unwrap(),
    )
    .await;
    let patient = patients["data"][0]["id"].as_str().unwrap();
    let created = send(
        Method::POST,
        "/api/v2/scheduling/sessions",
        json!({
            "name":"Synthetic fixed slots", "mode":"fixed_slot", "slot_minutes":30,
            "clinic_id":clinic, "owner_type":"clinic", "owner_id":clinic,
            "capacity":20, "allow_overbooking":true, "overbook_limit":1,
            "starts_at":"2032-04-12T08:00:00Z", "ends_at":"2032-04-12T12:00:00Z"
        }),
    )
    .await
    .unwrap();
    assert_eq!(created.status(), StatusCode::OK);
    let created = json_body(created).await;
    let session = created["data"]["id"].as_str().unwrap();
    assert_eq!(created["data"]["capacity"], 20);
    assert_eq!(created["data"]["remaining_capacity"], 160);
    assert_eq!(created["data"]["overbook_remaining"], 168);

    let book = |start: &str, end: &str| {
        send(
            Method::POST,
            "/api/v2/scheduling/appointments/book",
            json!({
                "patient_id":patient, "clinic_id":clinic, "session_id":session,
                "starts_at":start, "ends_at":end
            }),
        )
    };
    let first = book("2032-04-12T08:00:00Z", "2032-04-12T08:30:00Z")
        .await
        .unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let first = json_body(first).await;
    let first_path = format!(
        "/api/v2/appointments/{}",
        first["data"]["appointment"]["id"].as_str().unwrap()
    );
    let adjacent = book("2032-04-12T08:30:00Z", "2032-04-12T09:00:00Z")
        .await
        .unwrap();
    assert_eq!(adjacent.status(), StatusCode::OK);
    let duplicate = book("2032-04-12T08:30:00Z", "2032-04-12T09:00:00Z")
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(duplicate).await["error"]["code"],
        "appointment_patient_overlap"
    );

    let moved = send(
        Method::PATCH,
        &first_path,
        json!({
            "starts_at":"2032-04-12T08:30:00Z", "ends_at":"2032-04-12T09:00:00Z"
        }),
    )
    .await
    .unwrap();
    assert_eq!(moved.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(moved).await["error"]["code"],
        "appointment_patient_overlap"
    );

    let blocked = send(
        Method::POST,
        "/api/v2/scheduling/exceptions",
        json!({
            "session_id":session, "reason":"Synthetic pause",
            "starts_at":"2032-04-12T09:00:00Z", "ends_at":"2032-04-12T09:30:00Z"
        }),
    )
    .await
    .unwrap();
    assert_eq!(blocked.status(), StatusCode::OK);
    let moved = send(
        Method::PATCH,
        &first_path,
        json!({
            "starts_at":"2032-04-12T09:00:00Z", "ends_at":"2032-04-12T09:30:00Z"
        }),
    )
    .await
    .unwrap();
    assert_eq!(moved.status(), StatusCode::CONFLICT);
    let available = json_body(
        send(
            Method::GET,
            &format!("/api/v2/scheduling/availability?start_date=2032-04-12&clinic_id={clinic}"),
            Value::Null,
        )
        .await
        .unwrap(),
    )
    .await;
    let slots: Vec<_> = available["data"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|slot| slot["session_id"] == session)
        .collect();
    assert_eq!(slots.len(), 8);
    assert_eq!(slots[0]["capacity"]["remaining"], 19);
    assert_eq!(slots[1]["capacity"]["remaining"], 19);
    assert_eq!(slots[2]["status"], "busy-unavailable");
    assert_eq!(slots[2]["capacity"]["remaining"], 0);
    assert_eq!(slots[2]["capacity"]["overbook_remaining"], 0);
    assert_eq!(slots[3]["capacity"]["remaining"], 20);
    let sessions = json_body(
        send(
            Method::GET,
            &format!("/api/v2/scheduling/sessions?date=2032-04-12&clinic_id={clinic}"),
            Value::Null,
        )
        .await
        .unwrap(),
    )
    .await;
    let listed = sessions["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == session)
        .unwrap();
    assert_eq!(listed["booked_count"], 2);
    assert_eq!(listed["remaining_capacity"], 138);
    assert_eq!(listed["overbook_remaining"], 145);
}
