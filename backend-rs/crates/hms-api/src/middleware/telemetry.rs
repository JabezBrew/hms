use std::cell::Cell;
use std::time::{Duration, Instant};

use axum::body::{Body, HttpBody};
use axum::extract::{MatchedPath, Request};
use axum::http::header::{CACHE_CONTROL, CONTENT_LENGTH};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use hms_domain::auth::AuthUser;
use tracing::{debug, info, warn};

use crate::error::ApiError;
use crate::middleware::admission::AdmissionRejected;
use crate::middleware::request_id::{current_request_id, RequestId};

const SLOW_REQUEST_LOG_THRESHOLD: Duration = Duration::from_millis(100);

tokio::task_local! {
    static VERIFIED_FACILITY: Cell<Option<String>>;
}

// Only the authenticated user's database-backed facility can supply a label.
// A request may fail or time out before the extractors complete.
pub(crate) fn record_authenticated_facility(user: &AuthUser) {
    let _ = VERIFIED_FACILITY.try_with(|facility| facility.set(Some(user.facility_code.clone())));
}

pub async fn layer(
    matched_path: Option<MatchedPath>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let method = request.method().clone();
    let route_pattern = matched_path
        .as_ref()
        .map(|path| path.as_str().to_owned())
        .unwrap_or_else(|| "_unmatched".to_owned());
    let request_id = request
        .extensions()
        .get::<RequestId>()
        .map(|request_id| request_id.0.clone())
        .unwrap_or_else(current_request_id);
    let started_at = Instant::now();

    let ((outcome, facility), request_metrics) = hms_observability::with_request_metrics_recorder(
        VERIFIED_FACILITY.scope(Cell::new(None), async move {
            // Drop a panicking request, including its admission permit, in
            // place. Spawning a separate task would detach it on disconnect.
            let outcome = hms_observability::isolate_task(next.run(request)).await;
            (outcome, VERIFIED_FACILITY.with(Cell::take))
        }),
    )
    .await;
    let panicked = outcome.is_err();
    let mut response = outcome.unwrap_or_else(unknown_outcome);
    let status = response.status().as_u16();
    let status_bucket = hms_observability::status_bucket_from_code(status);
    let payload_bytes = response_payload_bytes(&response);
    let elapsed = started_at.elapsed();
    let rejected = response.extensions().get::<AdmissionRejected>().is_some();
    // The metrics encoder maps empty input to its canonical "_unknown" label.
    let facility_safe = facility.as_deref().unwrap_or_default();
    let method = match method.as_str() {
        known @ ("GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "CONNECT"
        | "TRACE") => known,
        _ => "OTHER",
    };

    hms_observability::record_http_request(
        method,
        &route_pattern,
        status,
        elapsed,
        request_metrics.db_query_count,
    );
    hms_observability::record_http_route_metrics(
        &route_pattern,
        status_bucket,
        facility_safe,
        elapsed,
        payload_bytes,
        &request_metrics,
    );
    if rejected {
        // The rejection counter records every shed request. Avoid a warning
        // storm and do not log the incoming request ID before admission.
        debug!(route = %route_pattern, duration_ms = elapsed.as_millis(), "request shed");
    } else if panicked {
        // Correlate the response, but omit caller-controlled IDs from panic logs.
        warn!(
            method = %method,
            route = %route_pattern,
            status = status,
            duration_ms = elapsed.as_millis(),
            "request outcome unknown"
        );
    } else if matches!(
        response.status(),
        StatusCode::REQUEST_TIMEOUT | StatusCode::GATEWAY_TIMEOUT
    ) {
        // A stalled upload or access check may never have established identity.
        warn!(
            method = %method,
            route = %route_pattern,
            status = status,
            duration_ms = elapsed.as_millis(),
            db_query_count = request_metrics.db_query_count,
            "request timed out"
        );
    } else if status >= 500 {
        warn!(
            request_id = %request_id,
            method = %method,
            route = %route_pattern,
            status = status,
            duration_ms = elapsed.as_millis(),
            db_query_count = request_metrics.db_query_count,
            "request completed"
        );
    } else if status >= 400 || elapsed >= SLOW_REQUEST_LOG_THRESHOLD {
        info!(
            request_id = %request_id,
            method = %method,
            route = %route_pattern,
            status = status,
            duration_ms = elapsed.as_millis(),
            db_query_count = request_metrics.db_query_count,
            "request completed"
        );
    } else {
        debug!(
            request_id = %request_id,
            method = %method,
            route = %route_pattern,
            status = status,
            duration_ms = elapsed.as_millis(),
            db_query_count = request_metrics.db_query_count,
            "request completed"
        );
    }

    // Keep the recorder's PHI-free snapshot available to internal middleware and
    // contract tests without exposing diagnostics in the HTTP payload or headers.
    response.extensions_mut().insert(request_metrics);
    response
}

#[cold]
fn unknown_outcome(_: hms_observability::TaskPanicked) -> Response {
    // Publication may have already committed. Never mark this as a known
    // rejection or send retry guidance. The caller needs its original receipt.
    (
        [(CACHE_CONTROL, "private, no-store")],
        ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "request_outcome_unknown",
            message: "The outcome of this request is unknown.",
            details: serde_json::json!({}),
        },
    )
        .into_response()
}

fn response_payload_bytes(response: &Response) -> Option<u64> {
    // A 304 Content-Length describes the equivalent 200 representation.
    if response.status() == axum::http::StatusCode::NOT_MODIFIED {
        return Some(0);
    }
    response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .or_else(|| response.body().size_hint().exact())
}
