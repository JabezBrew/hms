//! Process-local admission before any access resolution or handler work.
//! Routers built from the same app state share the same reservations.

#[cfg(test)]
mod burst;
mod classify;
mod idle_body;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{MatchedPath, Request, State};
use axum::http::header::{HeaderValue, CACHE_CONTROL, RETRY_AFTER};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use tokio::sync::{Semaphore, SemaphorePermit};
use tokio::time::{timeout_at, Instant};

use self::classify::{classify, Lane};
use crate::config::AdmissionConfig;
use crate::error::ApiError;

// Readiness and metrics perform real dependency checks. Keep them available
// under application overload without allowing unbounded concurrent probes.
const PROBE_LIMIT: usize = 2;

pub(crate) struct Admission {
    critical: Capacity,
    operational: Capacity,
    probes: Capacity,
    queue_timeout: Duration,
}

impl Admission {
    pub(crate) fn new(config: AdmissionConfig, auth_pool_size: u32) -> Self {
        // Session and network checks share the authentication pool. Leave a
        // slot outside the operational lane whenever the pool has more than one.
        let operational_limit = config
            .operational_limit
            .min(auth_pool_size.saturating_sub(1).max(1) as usize);
        Self {
            critical: Capacity::new(config.critical_limit),
            operational: Capacity::new(operational_limit),
            probes: Capacity::new(PROBE_LIMIT),
            queue_timeout: config.queue_timeout,
        }
    }
}

struct Capacity {
    running: Semaphore,
    waiting: Semaphore,
}

impl Capacity {
    fn new(limit: usize) -> Self {
        Self {
            running: Semaphore::new(limit),
            waiting: Semaphore::new(limit),
        }
    }

    async fn acquire(&self, queue_timeout: Duration) -> Option<SemaphorePermit<'_>> {
        if let Ok(permit) = self.running.try_acquire() {
            return Some(permit);
        }

        // Keep at most one additional wave waiting in the FIFO. Never wait
        // for queue space. Dropping a request releases whichever slot it owns.
        let _waiting = self.waiting.try_acquire().ok()?;
        let deadline = Instant::now() + queue_timeout;
        let permit = timeout_at(deadline, self.running.acquire())
            .await
            .ok()?
            .ok()?;
        // Both the permit and timer may be ready after an executor stall.
        // Never dispatch a stale waiter, even when the permit won that poll.
        (Instant::now() < deadline).then_some(permit)
    }
}

pub(crate) async fn layer(
    State(admission): State<Arc<Admission>>,
    request: Request,
    next: Next,
) -> Response {
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map(MatchedPath::as_str)
        .unwrap_or("_unmatched");
    let capacity = match classify(request.method(), route) {
        Lane::Critical => &admission.critical,
        Lane::Operational => &admission.operational,
        Lane::Probe => &admission.probes,
        Lane::Bypass => return next.run(request).await,
    };
    let Some(_permit) = capacity.acquire(admission.queue_timeout).await else {
        return rejected(route);
    };
    // Hold through access checks and handler completion. A successful socket
    // upgrade hands off to the separately governed realtime session.
    idle_body::run(request, next).await
}

#[derive(Clone, Copy)]
pub(super) struct AdmissionRejected;

fn rejected(route_pattern: &str) -> Response {
    hms_observability::record_admission_rejected(route_pattern);
    let mut response = ApiError {
        status: StatusCode::SERVICE_UNAVAILABLE,
        code: "admission_rejected",
        message: "The service is busy. Try again shortly.",
        details: serde_json::json!({}),
    }
    .into_response();
    response.extensions_mut().insert(AdmissionRejected);
    let headers = response.headers_mut();
    headers.insert(RETRY_AFTER, HeaderValue::from_static("1"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    response
}

#[cfg(test)]
mod tests {
    use std::future::{pending, poll_fn, Future};
    use std::pin::Pin;
    use std::task::Poll;

    use axum::body::Body;
    use axum::http::Request as HttpRequest;
    use axum::middleware::from_fn_with_state;
    use axum::routing::get;
    use axum::Router;
    use tower::ServiceExt;

    use super::*;

    async fn poll_once<F: Future>(mut future: Pin<&mut F>) -> Poll<F::Output> {
        poll_fn(|cx| Poll::Ready(future.as_mut().poll(cx))).await
    }

    #[test]
    fn operational_work_leaves_an_auth_slot_when_possible() {
        for (auth_slots, configured, expected) in
            [(5, 6, 4), (5, 2, 2), (8, 6, 6), (2, 6, 1), (1, 6, 1)]
        {
            let admission = Admission::new(
                AdmissionConfig {
                    operational_limit: configured,
                    ..AdmissionConfig::default()
                },
                auth_slots,
            );
            assert_eq!(admission.operational.running.available_permits(), expected);
            assert_eq!(admission.operational.waiting.available_permits(), expected);
            assert_eq!(admission.critical.running.available_permits(), 32);
        }
    }

    #[tokio::test]
    async fn overflow_is_immediate_and_cancelled_waiters_return_their_slots() {
        let capacity = Capacity::new(1);
        let budget = Duration::from_secs(5);
        let running = capacity.acquire(budget).await.unwrap();
        let mut waiting = Box::pin(capacity.acquire(budget));
        assert!(poll_once(waiting.as_mut()).await.is_pending());
        let mut overflow = Box::pin(capacity.acquire(budget));
        assert!(matches!(
            poll_once(overflow.as_mut()).await,
            Poll::Ready(None)
        ));
        drop(waiting);

        let mut replacement = Box::pin(capacity.acquire(budget));
        assert!(poll_once(replacement.as_mut()).await.is_pending());
        drop(running);
        let permit = replacement.await.unwrap();
        assert_eq!(capacity.waiting.available_permits(), 1);
        assert_eq!(capacity.running.available_permits(), 0);
        drop(permit);
        assert_eq!(capacity.running.available_permits(), 1);
    }

    #[tokio::test]
    async fn expiry_wins_even_if_a_permit_is_available_on_the_next_poll() {
        let capacity = Capacity::new(1);
        let budget = Duration::from_millis(5);
        let running = capacity.acquire(budget).await.unwrap();
        let mut stalled = Box::pin(capacity.acquire(budget));
        assert!(poll_once(stalled.as_mut()).await.is_pending());
        tokio::time::sleep(budget).await;
        drop(running);
        assert!(stalled.await.is_none());
        assert_eq!(capacity.running.available_permits(), 1);
        assert_eq!(capacity.waiting.available_permits(), 1);
    }

    #[tokio::test]
    async fn cancelling_an_admitted_handler_releases_its_reservation() {
        let admission = Arc::new(Admission::new(
            AdmissionConfig {
                critical_limit: 1,
                ..AdmissionConfig::default()
            },
            5,
        ));
        let app = Router::new()
            .route("/api/v2/auth/me", get(pending::<StatusCode>))
            .route_layer(from_fn_with_state(admission.clone(), layer));
        let request = HttpRequest::get("/api/v2/auth/me")
            .body(Body::empty())
            .unwrap();
        let mut blocked = Box::pin(app.oneshot(request));
        assert!(poll_once(blocked.as_mut()).await.is_pending());
        assert_eq!(admission.critical.running.available_permits(), 0);
        drop(blocked);
        assert_eq!(admission.critical.running.available_permits(), 1);
    }

    #[tokio::test]
    async fn dependency_probes_are_bounded_without_blocking_liveness_or_handlers() {
        let admission = Arc::new(Admission::new(
            AdmissionConfig {
                queue_timeout: Duration::from_millis(5),
                ..AdmissionConfig::default()
            },
            5,
        ));
        let ok = || async { StatusCode::NO_CONTENT };
        let app = Router::new()
            .route("/api/v2/health/ready", get(ok))
            .route("/api/v2/health/alive", get(ok))
            .route("/api/v2/metrics", get(ok))
            .route("/api/v2/auth/me", get(ok))
            .route("/api/v2/dashboards/snapshot", get(ok))
            .route_layer(from_fn_with_state(admission.clone(), layer));

        let _busy = admission
            .probes
            .running
            .try_acquire_many(PROBE_LIMIT as u32)
            .unwrap();
        for (path, expected) in [
            ("/api/v2/health/ready", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/v2/metrics", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/v2/health/alive", StatusCode::NO_CONTENT),
            ("/api/v2/auth/me", StatusCode::NO_CONTENT),
            ("/api/v2/dashboards/snapshot", StatusCode::NO_CONTENT),
        ] {
            let request = HttpRequest::get(path).body(Body::empty()).unwrap();
            assert_eq!(
                app.clone().oneshot(request).await.unwrap().status(),
                expected
            );
        }
        assert_eq!(admission.probes.waiting.available_permits(), PROBE_LIMIT);
    }
}
