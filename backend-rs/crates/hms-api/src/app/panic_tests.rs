use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, RETRY_AFTER};
use axum::http::{Method, StatusCode};
use axum::routing::get;
use axum::Router;

use crate::config::AdmissionConfig;
use crate::middleware::{admission::Admission, request_id::REQUEST_ID_HEADER};

async fn interrupted(
    State(writes): State<Arc<AtomicUsize>>,
    method: Method,
    body: String,
) -> StatusCode {
    if method == Method::POST {
        // Model a side effect which already happened before the response failed.
        writes.fetch_add(1, Ordering::SeqCst);
    }
    tokio::task::yield_now().await;
    panic!("panic-canary {body}");
}

#[tokio::test]
async fn http_panics_stay_private_and_do_not_replay_writes() {
    // The production hook, tracing subscriber and metric registry are process-wide.
    const CHILD: &str = "HMS_HTTP_PANIC_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "app::panic_tests::http_panics_stay_private_and_do_not_replay_writes",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("RUST_LOG", "hms_api=info")
            .output()
            .unwrap();
        let output = [child.stdout, child.stderr].concat();
        let logs = String::from_utf8_lossy(&output);
        assert!(!logs.contains("canary"), "private marker reached logs");
        assert!(child.status.success(), "HTTP panic probe failed");
        assert_eq!(logs.matches("hms_process_panic").count(), 2);
        assert!(logs.contains("/api/v2/panic-test/:id"));
        return;
    }

    crate::middleware::tracing::init_tracing();
    let writes = Arc::new(AtomicUsize::new(0));
    let router = Router::new()
        .route("/api/v2/panic-test/:id", get(interrupted).post(interrupted))
        .route("/api/v2/next", get(|| async { StatusCode::NO_CONTENT }))
        .with_state(writes.clone());
    let config = AdmissionConfig {
        operational_limit: 1,
        ..AdmissionConfig::default()
    };
    let app = super::with_request_layers(router, Arc::new(Admission::new(config, 2)));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();

    for method in [Method::GET, Method::POST] {
        let url = format!("http://{addr}/api/v2/panic-test/path-canary?q=query-canary");
        let mut request = client
            .request(method.clone(), url)
            .header(REQUEST_ID_HEADER, "id-canary");
        if method == Method::POST {
            request = request.body("body-canary");
        }
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        assert_eq!(response.headers()[CACHE_CONTROL], "private, no-store");
        assert!(!response.headers().contains_key(RETRY_AFTER));
        assert_eq!(response.headers()[REQUEST_ID_HEADER], "id-canary");
        for (name, value) in response.headers() {
            if name != REQUEST_ID_HEADER {
                assert!(!String::from_utf8_lossy(value.as_bytes()).contains("canary"));
            }
        }
        assert_eq!(
            response.json::<serde_json::Value>().await.unwrap(),
            serde_json::json!({
                "request_id": "id-canary",
                "error": {
                    "code": "request_outcome_unknown",
                    "message": "The outcome of this request is unknown.",
                    "details": {}
                }
            })
        );

        // Both routes share the only operational permit.
        let next = client
            .get(format!("http://{addr}/api/v2/next"))
            .send()
            .await
            .unwrap();
        assert_eq!(next.status(), StatusCode::NO_CONTENT);
    }
    server.abort();
    let _ = server.await;
    assert_eq!(writes.load(Ordering::SeqCst), 1);
    let metrics = hms_observability::prometheus_metrics();
    assert!(!metrics.contains("canary"));
    assert!(metrics.contains("\nhms_process_panics_total 2\n"));
    assert!(metrics.contains(r#"hms_api_route_requests_total{route_pattern="/api/v2/panic-test/:id",status_bucket="5xx",facility_safe="_unknown"} 2"#));
}
