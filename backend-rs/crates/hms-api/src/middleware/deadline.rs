//! One budget for a read, including access checks, pool waits and all statements.
use std::time::Duration;

use axum::extract::{MatchedPath, Request, State};
use axum::http::{header::CACHE_CONTROL, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::network;
use crate::{error::ApiError, services::dashboard::realtime, state::AppState};

#[derive(Clone, Copy)]
pub(crate) struct ReadDeadlines {
    clinical: Duration,
    background: Duration,
}

impl ReadDeadlines {
    pub(crate) fn new(state: &AppState) -> Self {
        Self {
            clinical: state.database_statement_timeout(),
            background: state.background_database_statement_timeout(),
        }
    }

    fn budget(self, method: &Method, path: &str) -> Option<Duration> {
        // Readiness owns its 503 contract. Never interrupt a write, upload or
        // socket upgrade, or turn an uncertain commit into a retryable read.
        if matches!(
            path,
            realtime::ROUTE | "/api/v2/health/alive" | "/api/v2/health/ready"
        ) || !(matches!(*method, Method::GET | Method::HEAD) || network::read_post(method, path))
        {
            return None;
        }
        Some(if background_read(method, path) {
            self.background
        } else {
            self.clinical
        })
    }
}

pub(crate) fn background_read(method: &Method, path: &str) -> bool {
    network::ops_read(method, path)
        || matches!(
            (method.as_str(), path),
            (
                "POST",
                "/api/v2/search/omni" | "/api/v2/admin/audit-events/search"
            ) | (
                "GET" | "HEAD",
                "/api/v2/dashboards/admin-v2/capacity"
                    | "/api/v2/appointments/upcoming"
                    | "/api/v2/dashboards/snapshot"
                    | "/api/v2/wards/analytics"
                    | "/api/v2/referrals/sla-dashboard"
                    | "/api/v2/inventory/analytics/consumption"
                    | "/api/v2/inventory/dashboard-summary"
                    | "/api/v2/billing/dashboard-summary"
                    | "/api/v2/admin/audit-events"
                    | "/api/v2/admin/audit-events/stats"
                    | "/api/v2/admin/audit-exports/:request_id"
                    | "/api/v2/nhis/exports"
            )
        )
}

pub(crate) async fn layer(
    State(deadlines): State<ReadDeadlines>,
    path: MatchedPath,
    request: Request,
    next: Next,
) -> Response {
    let Some(budget) = deadlines.budget(request.method(), path.as_str()) else {
        return next.run(request).await;
    };

    // The request directly owns this future. Either a disconnected client or
    // an elapsed deadline drops pending work, including SQLx acquisition.
    match tokio::time::timeout(budget, next.run(request)).await {
        Ok(response) => response,
        Err(_) => {
            let mut response = ApiError {
                status: StatusCode::GATEWAY_TIMEOUT,
                code: "read_deadline_exceeded",
                message: "The requested data took too long to load.",
                details: serde_json::json!({}),
            }
            .into_response();
            response
                .headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::body::{to_bytes, Body};
    use axum::http::Request as HttpRequest;
    use axum::middleware::from_fn_with_state;
    use axum::routing::{get, post};
    use axum::Router;
    use tokio::io::AsyncWriteExt;
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::{Notify, Semaphore};
    use tokio::time::timeout;
    use tower::ServiceExt;

    use super::*;

    const LIMITS: ReadDeadlines = ReadDeadlines {
        clinical: Duration::from_millis(3),
        background: Duration::from_millis(8),
    };

    #[test]
    fn budgets_follow_methods_and_route_templates() {
        for (method, path) in [
            (Method::GET, "/api/v2/wards/board"),
            (Method::GET, "/api/v2/admin/chronicle-access"),
            (Method::HEAD, "/api/v2/admin/chronicle-access"),
            (Method::HEAD, "/api/v2/triage"),
            (Method::POST, "/api/v2/wards/board/search"),
            (Method::POST, "/api/v2/patients/search"),
        ] {
            assert_eq!(LIMITS.budget(&method, path), Some(LIMITS.clinical));
        }
        for (method, path) in [
            (Method::GET, "/api/v2/dashboards/admin-v2/capacity"),
            (Method::GET, "/api/v2/wards/analytics"),
            (Method::HEAD, "/api/v2/admin/audit-exports/:request_id"),
            (Method::GET, "/api/v2/ops/performance"),
            (Method::POST, "/api/v2/admin/audit-events/search"),
            (Method::POST, "/api/v2/search/omni"),
        ] {
            assert_eq!(LIMITS.budget(&method, path), Some(LIMITS.background));
        }
        for (method, path) in [
            (Method::GET, realtime::ROUTE),
            (Method::PUT, "/api/v2/admin/chronicle-access"),
            (Method::GET, "/api/v2/health/ready"),
            (Method::HEAD, "/api/v2/health/alive"),
            (
                Method::POST,
                "/api/v2/patients/:patient_id/clinical/observation-rounds",
            ),
            (Method::POST, "/api/v2/patients/identity/lookup"),
            (Method::POST, "/api/v2/auth/login"),
            (Method::POST, "/api/v2/nhis/batches/:id/export"),
            (
                Method::POST,
                "/api/v2/admin/audit-exports/:request_id/download",
            ),
            (Method::POST, "/api/v2/search/omni/extra"),
            (Method::PATCH, "/api/v2/search/omni"),
            (Method::DELETE, "/api/v2/wards/analytics"),
        ] {
            assert_eq!(LIMITS.budget(&method, path), None);
        }
    }

    fn stalled_read(limits: ReadDeadlines) -> (Router, Arc<Notify>, Arc<Semaphore>) {
        let started = Arc::new(Notify::new());
        let slot = Arc::new(Semaphore::new(1));
        let signal = started.clone();
        let semaphore = slot.clone();
        let router = Router::new()
            .route(
                "/api/v2/search/omni",
                post(move || async move {
                    let _permit = semaphore.acquire().await.unwrap();
                    signal.notify_one();
                    std::future::pending::<StatusCode>().await
                }),
            )
            .route_layer(from_fn_with_state(limits, layer));
        (router, started, slot)
    }

    #[tokio::test]
    async fn expiry_releases_pending_work_and_returns_only_the_safe_error_envelope() {
        let (router, _, slot) = stalled_read(LIMITS);
        let request = HttpRequest::post("/api/v2/search/omni?probe=ignored")
            .header("x-request-timeout-ms", "60000")
            .body(Body::from("ignored"))
            .unwrap();
        let response = timeout(Duration::from_secs(2), router.oneshot(request))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(slot.available_permits(), 1);
        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
        assert!(!response.headers().contains_key("retry-after"));
        let body = to_bytes(response.into_body(), 1024).await.unwrap();
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let id = uuid::Uuid::parse_str(value["request_id"].as_str().unwrap()).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "request_id": id,
                "error": {
                    "code": "read_deadline_exceeded",
                    "message": "The requested data took too long to load.",
                    "details": {}
                }
            })
        );
    }

    #[tokio::test]
    async fn disconnect_releases_a_pending_read_before_its_deadline() {
        let (router, started, slot) = stalled_read(ReadDeadlines {
            background: Duration::from_secs(60),
            ..LIMITS
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let outcome = timeout(Duration::from_secs(3), async {
            let mut client = TcpStream::connect(addr).await.unwrap();
            client.write_all(
                b"POST /api/v2/search/omni HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n",
            ).await.unwrap();
            started.notified().await;
            assert_eq!(slot.available_permits(), 0);
            drop(client);
            drop(slot.acquire().await.unwrap());
        })
        .await;
        server.abort();
        let _ = server.await;
        outcome.expect("disconnect must release the request without waiting for the deadline");
    }

    #[tokio::test]
    async fn slow_write_and_read_denial_keep_their_original_outcomes() {
        let router = Router::new()
            .route(
                "/api/v2/wards/board",
                get(|| async { StatusCode::FORBIDDEN }),
            )
            .route(
                "/api/v2/clinical/notes",
                post(|| async {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    StatusCode::CREATED
                }),
            )
            .route_layer(from_fn_with_state(LIMITS, layer));
        for (request, expected) in [
            (
                HttpRequest::get("/api/v2/wards/board"),
                StatusCode::FORBIDDEN,
            ),
            (
                HttpRequest::post("/api/v2/clinical/notes"),
                StatusCode::CREATED,
            ),
        ] {
            let response = router
                .clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), expected);
        }
    }
}
