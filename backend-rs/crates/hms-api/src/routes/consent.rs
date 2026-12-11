use axum::routing::{get, post};
use axum::Router;

use crate::handlers::consent;
use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v2/consents",
            get(consent::list_consent_grants).post(consent::create_consent_grant),
        )
        .route(
            "/api/v2/consents/:id/revoke",
            post(consent::revoke_consent_grant),
        )
        .route(
            "/api/v2/patients/:patient_id/chronicle/consents",
            get(consent::list_patient_consent_grants).post(consent::create_patient_consent_grant),
        )
        .route(
            "/api/v2/patients/:patient_id/chronicle/consents/:grant_id/revoke",
            post(consent::revoke_patient_consent_grant),
        )
        .route(
            "/api/v2/patients/:patient_id/chronicle/consents/requests/:request_id",
            get(consent::get_patient_consent_command_receipt),
        )
}
