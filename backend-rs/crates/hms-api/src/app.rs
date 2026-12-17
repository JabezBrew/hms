use std::sync::Arc;

use axum::body::Bytes;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::StatusCode;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;

use crate::error::ApiError;
use crate::middleware::{admission::Admission, deadline, request_id, telemetry};
use crate::openapi::openapi_bytes;
use crate::routes;
use crate::state::AppState;

pub fn build_app(state: AppState) -> Router {
    // Resolve once before accepting traffic. Route clones share the bytes.
    let document = openapi_bytes();
    let admission = state.admission();
    let router = Router::new()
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
        .route(
            "/api/v2/openapi.json",
            get(move || openapi_handler(document)),
        )
        .merge(routes::network::routes())
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            crate::middleware::network::layer,
        ))
        .route_layer(middleware::from_fn_with_state(
            deadline::ReadDeadlines::new(&state),
            deadline::layer,
        ))
        .with_state(state);
    with_request_layers(router, admission)
}

fn with_request_layers(router: Router, admission: Arc<Admission>) -> Router {
    // Reject overload before access resolution or any database work.
    // Keep correlation, telemetry and panic containment outside the queue.
    router
        .route_layer(middleware::from_fn_with_state(
            admission,
            crate::middleware::admission::layer,
        ))
        .route_layer(middleware::from_fn(telemetry::layer))
        .layer(middleware::from_fn(request_id::layer))
}

#[cfg(test)]
mod panic_tests;

async fn openapi_handler(document: Option<Bytes>) -> Response {
    match document {
        Some(bytes) => ([(CONTENT_TYPE, "application/json")], bytes).into_response(),
        None => (
            [(CACHE_CONTROL, "no-store")],
            ApiError {
                status: StatusCode::SERVICE_UNAVAILABLE,
                code: "openapi_unavailable",
                message: "The API schema is unavailable.",
                details: serde_json::json!({}),
            },
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn failed_openapi_initialization_does_not_attempt_request_time_generation() {
        let response = openapi_handler(None).await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        let error: crate::error::ApiErrorResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(error.error.code, "openapi_unavailable");
        assert_eq!(error.error.details, serde_json::json!({}));
    }
}
