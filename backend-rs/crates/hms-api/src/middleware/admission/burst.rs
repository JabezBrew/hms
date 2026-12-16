//! Phase 4B with a modeled client. Both arms use real Axum admission and
//! synthetic handlers. This does not measure SQL, the browser or the network.

use std::sync::Arc;
use std::time::Duration;

use axum::body::{to_bytes, Body};
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, RETRY_AFTER};
use axum::http::{Method, Request, StatusCode};
use axum::middleware::from_fn_with_state;
use axum::routing::{get, post};
use axum::Router;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio::time::{sleep, sleep_until, Instant};
use tower::ServiceExt;

use super::{layer, Admission, AdmissionConfig, AdmissionRejected};
use crate::error::ApiErrorResponse;

const SEARCH: &str = "/api/v2/search/omni";
const AUTH: &str = "/api/v2/auth/me";
const ROUNDS: usize = 20;

async fn work(State(pool): State<Arc<Semaphore>>, method: Method) -> StatusCode {
    let _slot = pool.acquire().await.unwrap();
    sleep(Duration::from_millis(if method == Method::POST {
        240
    } else {
        1
    }))
    .await;
    StatusCode::OK
}

#[derive(Clone, Copy)]
enum Read {
    Search,
    Retry { original: Instant },
    Session,
    FollowUpSession,
}

async fn call(app: Router, read: Read, at: Instant) -> (Read, Instant, Instant, bool) {
    if at > Instant::now() {
        sleep_until(at).await;
    }
    let search = matches!(read, Read::Search | Read::Retry { .. });
    let request = if search {
        Request::post(SEARCH)
    } else {
        Request::get(AUTH)
    };
    let start = Instant::now();
    let response = app
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let ok = response.status() == StatusCode::OK;
    if !ok {
        assert!(search, "a critical session request was rejected");
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(response.extensions().get::<AdmissionRejected>().is_some());
        assert_eq!(response.headers()[RETRY_AFTER], "1");
        assert_eq!(response.headers()[CACHE_CONTROL], "private, no-store");
        let body = to_bytes(response.into_body(), 1024).await.unwrap();
        let error: ApiErrorResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(error.error.code, "admission_rejected");
    }
    (read, start, Instant::now(), ok)
}

#[derive(Default)]
struct Samples {
    initial: Vec<Duration>,
    recovered: Vec<Duration>,
    sessions: Vec<Duration>,
    follow_up: Vec<Duration>,
    before_release: usize,
    retries: usize,
}

async fn burst(samples: &mut Samples, retry: bool, seed: &mut u32) {
    let admission = Arc::new(Admission::new(AdmissionConfig::default(), 5));
    let app = Router::new()
        .route(SEARCH, post(work))
        .route(AUTH, get(work))
        .with_state(Arc::new(Semaphore::new(5)))
        .route_layer(from_fn_with_state(admission.clone(), layer));

    let mut requests = JoinSet::new();
    for _ in 0..32 {
        requests.spawn(call(app.clone(), Read::Search, Instant::now()));
    }

    let mut rejected = 0;
    let mut first_release = None;
    let mut sessions = Vec::new();
    while let Some(result) = requests.join_next().await {
        let (read, start, end, ok) = result.unwrap();
        match read {
            Read::Search if ok => {
                samples.initial.push(end - start);
                first_release.get_or_insert(end);
            }
            Read::Search => {
                rejected += 1;
                // Four active and four queued leave 24 overflow responses.
                // Start sessions only after observing actual saturation.
                if rejected == 24 {
                    assert_eq!(admission.operational.running.available_permits(), 0);
                    assert_eq!(admission.operational.waiting.available_permits(), 0);
                    let later = end + Duration::from_millis(1250);
                    for _ in 0..10 {
                        requests.spawn(call(app.clone(), Read::Session, end));
                        requests.spawn(call(app.clone(), Read::FollowUpSession, later));
                    }
                }
                if retry {
                    // The same deterministic uniform draws as the client probe.
                    *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    let jitter = (u64::from(*seed) * 1000) >> 32;
                    let at = end + Duration::from_millis(1000 + jitter);
                    requests.spawn(call(app.clone(), Read::Retry { original: start }, at));
                    samples.retries += 1;
                }
            }
            Read::Retry { original } => {
                if ok {
                    samples.recovered.push(end - original);
                }
            }
            Read::Session => {
                sessions.push(end);
                samples.sessions.push(end - start);
            }
            Read::FollowUpSession => samples.follow_up.push(end - start),
        }
    }
    assert_eq!(rejected, 28);
    let release = first_release.unwrap();
    samples.before_release += sessions.iter().filter(|&&end| end < release).count();

    // After both waves drain, all reservations must be reusable by fresh reads.
    for (lane, capacity) in [(&admission.operational, 4), (&admission.critical, 32)] {
        assert_eq!(lane.running.available_permits(), capacity);
        assert_eq!(lane.waiting.available_permits(), capacity);
    }
    assert!(call(app, Read::Search, Instant::now()).await.3);
}

fn tails_ms(values: &mut [Duration]) -> [f64; 2] {
    values.sort_unstable();
    [95, 99].map(|p| {
        let rank = (values.len() * p).div_ceil(100);
        values[rank - 1].as_secs_f64() * 1000.0
    })
}

#[tokio::test]
#[ignore = "paired wall-clock admission probe, about 85 seconds"]
async fn paired_omni_search_recovery() {
    let mut samples = [Samples::default(), Samples::default()];
    let mut seed = 42;
    for round in 0..ROUNDS {
        for arm in [round % 2, 1 - round % 2] {
            burst(&mut samples[arm], arm == 1, &mut seed).await;
        }
    }

    for (arm, mut data) in samples.into_iter().enumerate() {
        assert_eq!(data.initial.len(), 4 * ROUNDS);
        assert_eq!(data.sessions.len(), 10 * ROUNDS);
        assert_eq!(data.follow_up.len(), 10 * ROUNDS);
        assert_eq!(data.before_release, 10 * ROUNDS);
        assert_eq!(data.retries, arm * 28 * ROUNDS);
        let recovered = data.recovered.len();
        assert!(recovered >= arm * 12 * ROUNDS);
        let recovery_ms = (arm == 1).then(|| tails_ms(&mut data.recovered));
        println!(
            "retry={arm} initial_ok={} retries={} recovered={recovered} final_refusals={} \
             sessions_before_release={} p95_p99_ms search={:.3?} recovery={recovery_ms:.3?} \
             session={:.3?} follow_up={:.3?}",
            data.initial.len(),
            data.retries,
            28 * ROUNDS - recovered,
            data.before_release,
            tails_ms(&mut data.initial),
            tails_ms(&mut data.sessions),
            tails_ms(&mut data.follow_up),
        );
    }
}
