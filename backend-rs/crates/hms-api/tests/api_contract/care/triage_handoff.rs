use super::*;

#[tokio::test]
async fn completed_triage_clinic_handoff_books_once_and_reads_the_original_receipt() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let patient = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/patients",
            json!({
                "first_name": "Synthetic", "last_name": "Triagehandoff",
                "date_of_birth": "1995-04-12", "sex": "female"
            }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let clinic = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/clinics",
            json!({ "code": "TRIAGE-HANDOFF", "name": "Synthetic handoff clinic" }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let services = assert_json_status(
        api_get(app.clone(), &owner, "/api/v2/scheduling/services").await,
        StatusCode::OK,
    )
    .await;
    let service = services["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["is_active"] == true)
        .expect("active bookable service");
    let intake = assert_json_status(
        api_post_json(app.clone(), &owner, "/api/v2/care-areas/emergency/intake", json!({
            "patient_id": patient["data"]["id"], "acuity": "urgent", "idempotency_key": "triage-handoff-http"
        })).await,
        StatusCode::OK,
    ).await;
    let triage = &intake["data"]["triage"];
    let triage_id = triage["id"].as_str().unwrap();
    let request = Uuid::new_v4();
    let handoff_path = format!("/api/v2/triage/{triage_id}/clinic-handoff");
    let receipt_path = format!("{handoff_path}/receipts/{request}");
    let booking = json!({
        "client_request_id": request,
        "clinic_id": clinic["data"]["id"],
        "service_id": service["id"],
        "starts_at": "2038-06-02T09:00:00Z",
        "ends_at": "2038-06-02T09:30:00Z",
        "manual_booking_reason": "Reviewed walk-in handoff"
    });

    assert_eq!(
        api_get(app.clone(), &owner, &receipt_path).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api_get(app.clone(), &owner, &handoff_path).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        api_post_json(app.clone(), &owner, &handoff_path, booking.clone())
            .await
            .status(),
        StatusCode::CONFLICT
    );
    assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("/api/v2/triage/{triage_id}/assessment"),
            json!({ "acuity": "urgent" }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert!(assert_json_status(
        api_get(app.clone(), &owner, &handoff_path).await,
        StatusCode::OK
    )
    .await["data"]
        .is_null());
    let mut past = booking.clone();
    past["starts_at"] = json!("2020-06-02T09:00:00Z");
    past["ends_at"] = json!("2020-06-02T09:30:00Z");
    assert_eq!(
        api_post_json(app.clone(), &owner, &handoff_path, past)
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api_get(app.clone(), &owner, &receipt_path).await.status(),
        StatusCode::NOT_FOUND
    );

    let saved = assert_json_status(
        api_post_json(app.clone(), &owner, &handoff_path, booking.clone()).await,
        StatusCode::OK,
    )
    .await;
    let appointment_id = saved["data"]["appointment_id"].as_str().unwrap();
    assert_eq!(saved["data"]["triage_id"], triage_id);
    assert_eq!(saved["data"]["visit_id"], triage["visit_id"]);
    let appointment = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/appointments/{appointment_id}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(appointment["data"]["patient_id"], patient["data"]["id"]);
    assert_eq!(appointment["data"]["clinic_id"], clinic["data"]["id"]);
    assert_eq!(appointment["data"]["status"], "scheduled");
    for path in [&handoff_path, &receipt_path] {
        assert_eq!(
            api_get(app.clone(), &limited, path).await.status(),
            StatusCode::FORBIDDEN
        );
    }
    let current = assert_json_status(
        api_get(app.clone(), &owner, &handoff_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(current["data"], saved["data"]);
    let original = assert_json_status(
        api_get(app.clone(), &owner, &receipt_path).await,
        StatusCode::OK,
    )
    .await;
    let typed: hms_domain::care::TriageClinicHandoffRequest =
        serde_json::from_value(booking.clone()).unwrap();
    use sha2::{Digest, Sha256};
    let input = Sha256::digest(serde_json::to_vec(&typed).unwrap());
    let digest: String = input.iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(
        original["data"],
        json!({
            "triage_id": triage_id,
            "visit_id": triage["visit_id"],
            "appointment_id": appointment_id,
            "patient_id": patient["data"]["id"],
            "facility_id": app.state().facility_id(),
            "recorded_by_user_id": Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
            "client_request_id": request,
            "input_digest": digest
        })
    );
    let replay = assert_json_status(
        api_post_json(app.clone(), &owner, &handoff_path, booking.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(replay["data"], saved["data"]);

    let mut changed = booking.clone();
    changed["manual_booking_reason"] = json!("Changed booking reason");
    assert_eq!(
        api_post_json(app.clone(), &owner, &handoff_path, changed)
            .await
            .status(),
        StatusCode::CONFLICT
    );
    let mut duplicate = booking;
    duplicate["client_request_id"] = json!(Uuid::new_v4());
    assert_eq!(
        api_post_json(app.clone(), &owner, &handoff_path, duplicate)
            .await
            .status(),
        StatusCode::CONFLICT
    );
    let latest_triage = assert_json_status(
        api_get(app.clone(), &owner, format!("/api/v2/triage/{triage_id}")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(latest_triage["data"]["status"], "completed");

    let pool = app.db_pool().await;
    let patient_id = Uuid::parse_str(patient["data"]["id"].as_str().unwrap()).unwrap();
    let appointment_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM appointments WHERE facility_id=$1 AND patient_id=$2",
    )
    .bind(app.state().facility_id())
    .bind(patient_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(appointment_count, 1);
}
