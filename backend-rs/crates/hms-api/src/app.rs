use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};

use crate::middleware::{deadline, request_id, telemetry};
use crate::openapi::openapi_value;
use crate::routes;
use crate::state::AppState;

pub fn build_app(state: AppState) -> Router {
    Router::new()
        .nest("/api/v2/health", routes::health::routes())
        .nest("/api/v2/auth", routes::auth::routes())
        .nest("/api/v2/system", routes::system::routes())
        .merge(routes::patients::routes())
        .merge(routes::care::routes())
        .merge(routes::ward::routes())
        .merge(routes::patient_handover::routes())
        .merge(routes::outpatient_handover::routes())
        .merge(routes::treatment_courses::routes())
        .merge(routes::admission_advisories::routes())
        .merge(routes::clinical::routes())
        .merge(routes::clinical_notes::routes())
        .merge(routes::consent::routes())
        .merge(routes::laboratory::routes())
        .merge(routes::inventory::routes())
        .merge(routes::pharmacy::routes())
        .merge(routes::billing::routes())
        .merge(routes::referrals::routes())
        .merge(routes::scheduling::routes())
        .merge(routes::admin::routes())
        .merge(routes::roster::routes())
        .merge(routes::dashboard::routes())
        .merge(routes::search::routes())
        .merge(routes::observability::routes())
        .merge(routes::ops::routes())
        .route("/api/v2/metrics", get(crate::handlers::health::metrics))
        .route("/api/v2/openapi.json", get(openapi_handler))
        .merge(routes::network::routes())
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            crate::middleware::network::layer,
        ))
        .route_layer(middleware::from_fn_with_state(
            deadline::ReadDeadlines::new(&state),
            deadline::layer,
        ))
        .route_layer(middleware::from_fn(telemetry::layer))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            request_id::layer,
        ))
        .with_state(state)
}

async fn openapi_handler() -> Json<serde_json::Value> {
    Json(openapi_value())
}
