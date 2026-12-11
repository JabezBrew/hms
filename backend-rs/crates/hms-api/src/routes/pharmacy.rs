use axum::routing::{get, post};
use axum::Router;

use crate::handlers::pharmacy;
use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v2/pharmacy/discharge-supply",
            get(crate::handlers::discharge_supply::pharmacy_queue),
        )
        .route(
            "/api/v2/pharmacy/discharge-supply/issue-requests/:request_id",
            get(crate::handlers::discharge_supply::original_issue),
        )
        .route(
            "/api/v2/pharmacy/discharge-supply/:discharge_case_id/:prescription_id/issue",
            post(crate::handlers::discharge_supply::issue),
        )
        .route(
            "/api/v2/pharmacy/dispensing-locations",
            get(pharmacy::list_locations),
        )
        .route(
            "/api/v2/pharmacy/dispensing-queue",
            get(pharmacy::list_queue),
        )
        .route(
            "/api/v2/pharmacy/dispensing-queue/:id",
            get(pharmacy::get_queue_item),
        )
        .route(
            "/api/v2/pharmacy/dispensing-queue/:id/dispense",
            post(pharmacy::dispense_queue_item),
        )
        .route(
            "/api/v2/pharmacy/dispensing-issue-requests/:client_request_id",
            get(pharmacy::recover_reviewed_issue),
        )
}
