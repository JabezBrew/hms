use super::*;
use sha2::{Digest, Sha256};

pub(super) struct Handoff {
    pub(super) patient_id: Uuid,
    pub(super) triage_id: Uuid,
    pub(super) visit_id: Uuid,
    pub(super) request: Uuid,
    pub(super) path: String,
    pub(super) receipt_path: String,
    pub(super) booking: Value,
}

// Report only the status if setup or recovery fails.
pub(super) async fn success(response: axum::response::Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    json_body(response).await
}

impl Handoff {
    async fn intake(app: &TestApp, owner: &Actor) -> Self {
        let patient = success(
            api_post_json(
                app.clone(),
                owner,
                "/api/v2/patients",
                json!({
                    "first_name": "Synthetic", "last_name": "Triagehandoff",
                    "date_of_birth": "1995-04-12", "sex": "female"
                }),
            )
            .await,
        )
        .await;
        let clinic = success(
            api_post_json(
                app.clone(),
                owner,
                "/api/v2/clinics",
                json!({ "code": "TRIAGE-HANDOFF", "name": "Synthetic handoff clinic" }),
            )
            .await,
        )
        .await;
        let services =
            success(api_get(app.clone(), owner, "/api/v2/scheduling/services").await).await;
        let service = services["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["is_active"] == true)
            .expect("active bookable service");
        let intake = success(
            api_post_json(
                app.clone(),
                owner,
                "/api/v2/care-areas/emergency/intake",
                json!({
                    "patient_id": patient["data"]["id"],
                    "acuity": "urgent",
                    "idempotency_key": "triage-handoff-http"
                }),
            )
            .await,
        )
        .await;
        let triage = &intake["data"]["triage"];
        let triage_id = triage["id"].as_str().unwrap().parse().unwrap();
        let request = Uuid::new_v4();
        let path = format!("/api/v2/triage/{triage_id}/clinic-handoff");
        let receipt_path = format!("{path}/receipts/{request}");
        let starts_at = Utc::now() + Duration::days(7);
        let booking = json!({
            "client_request_id": request,
            "clinic_id": clinic["data"]["id"],
            "service_id": service["id"],
            "starts_at": starts_at,
            "ends_at": starts_at + Duration::minutes(30),
            "manual_booking_reason": "Reviewed walk-in handoff"
        });
        Self {
            patient_id: patient["data"]["id"].as_str().unwrap().parse().unwrap(),
            triage_id,
            visit_id: triage["visit_id"].as_str().unwrap().parse().unwrap(),
            request,
            path,
            receipt_path,
            booking,
        }
    }

    async fn assess(&self, app: &TestApp, owner: &Actor) {
        success(
            api_post_json(
                app.clone(),
                owner,
                format!("/api/v2/triage/{}/assessment", self.triage_id),
                json!({ "acuity": "urgent" }),
            )
            .await,
        )
        .await;
    }

    pub(super) async fn prepare(app: &TestApp, owner: &Actor) -> Self {
        let handoff = Self::intake(app, owner).await;
        handoff.assess(app, owner).await;
        handoff
    }

    pub(super) fn assert_receipt(&self, original: &Value, facility: Uuid, appointment: Uuid) {
        let typed: hms_domain::care::TriageClinicHandoffRequest =
            serde_json::from_value(self.booking.clone()).unwrap();
        let digest = Sha256::digest(serde_json::to_vec(&typed).unwrap());
        assert!(
            original["data"]
                == json!({
                    "triage_id": self.triage_id,
                    "visit_id": self.visit_id,
                    "appointment_id": appointment,
                    "patient_id": self.patient_id,
                    "facility_id": facility,
                    "recorded_by_user_id": Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
                    "client_request_id": self.request,
                    "input_digest": format!("{digest:x}")
                }),
            "receipt must match the original actor, scope and reviewed command"
        );
    }

    pub(super) async fn assert_counts(&self, pool: &hms_db::PgPool, facility: Uuid, expected: i64) {
        let counts: (i64, i64, i64, i64) = sqlx::query_as(
            "SELECT
             (SELECT count(*) FROM appointments WHERE facility_id=$1 AND patient_id=$2),
             (SELECT count(*) FROM triage_clinic_handoffs WHERE facility_id=$1 AND triage_id=$3),
             (SELECT count(*) FROM appointment_history h JOIN appointments a
                ON a.facility_id=h.facility_id AND a.id=h.appointment_id
                WHERE a.facility_id=$1 AND a.patient_id=$2 AND h.event_type='manual_booked'),
             (SELECT count(*) FROM audit_events WHERE facility_id=$1 AND resource_type='triage'
                AND resource_id=$3 AND event_type='triage.clinic_handoff_booked')",
        )
        .bind(facility)
        .bind(self.patient_id)
        .bind(self.triage_id)
        .fetch_one(pool)
        .await
        .expect("handoff effects can be counted");
        assert_eq!(counts, (expected, expected, expected, expected));
    }
}

#[tokio::test]
async fn completed_triage_clinic_handoff_books_once_and_reads_the_original_receipt() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let handoff = Handoff::intake(&app, &owner).await;
    let handoff_path = handoff.path.as_str();
    let receipt_path = handoff.receipt_path.as_str();
    let booking = &handoff.booking;
    let triage_id = handoff.triage_id;

    assert_eq!(
        api_get(app.clone(), &owner, receipt_path).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api_get(app.clone(), &owner, handoff_path).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        api_post_json(app.clone(), &owner, handoff_path, booking.clone())
            .await
            .status(),
        StatusCode::CONFLICT
    );
    handoff.assess(&app, &owner).await;
    assert!(success(api_get(app.clone(), &owner, handoff_path).await).await["data"].is_null());
    let mut past = booking.clone();
    past["starts_at"] = json!("2020-06-02T09:00:00Z");
    past["ends_at"] = json!("2020-06-02T09:30:00Z");
    assert_eq!(
        api_post_json(app.clone(), &owner, handoff_path, past)
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api_get(app.clone(), &owner, receipt_path).await.status(),
        StatusCode::NOT_FOUND
    );

    let saved =
        success(api_post_json(app.clone(), &owner, handoff_path, booking.clone()).await).await;
    let appointment_id = saved["data"]["appointment_id"].as_str().unwrap();
    assert!(saved["data"]["triage_id"] == json!(triage_id));
    assert!(saved["data"]["visit_id"] == json!(handoff.visit_id));
    let appointment = success(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/appointments/{appointment_id}"),
        )
        .await,
    )
    .await;
    assert!(appointment["data"]["patient_id"] == json!(handoff.patient_id));
    assert!(appointment["data"]["clinic_id"] == booking["clinic_id"]);
    assert_eq!(appointment["data"]["status"], "scheduled");
    for path in [handoff_path, receipt_path] {
        assert_eq!(
            api_get(app.clone(), &limited, path).await.status(),
            StatusCode::FORBIDDEN
        );
    }
    let current = success(api_get(app.clone(), &owner, handoff_path).await).await;
    assert!(current["data"] == saved["data"]);
    let original = success(api_get(app.clone(), &owner, receipt_path).await).await;
    handoff.assert_receipt(
        &original,
        app.state().facility_id(),
        appointment_id.parse().unwrap(),
    );
    let replay =
        success(api_post_json(app.clone(), &owner, handoff_path, booking.clone()).await).await;
    assert!(replay["data"] == saved["data"]);

    let mut changed = booking.clone();
    changed["manual_booking_reason"] = json!("Changed booking reason");
    assert_eq!(
        api_post_json(app.clone(), &owner, handoff_path, changed)
            .await
            .status(),
        StatusCode::CONFLICT
    );
    let mut duplicate = booking.clone();
    duplicate["client_request_id"] = json!(Uuid::new_v4());
    assert_eq!(
        api_post_json(app.clone(), &owner, handoff_path, duplicate)
            .await
            .status(),
        StatusCode::CONFLICT
    );
    let latest_triage =
        success(api_get(app.clone(), &owner, format!("/api/v2/triage/{triage_id}")).await).await;
    assert_eq!(latest_triage["data"]["status"], "completed");

    let pool = app.db_pool().await;
    handoff
        .assert_counts(&pool, app.state().facility_id(), 1)
        .await;
}
