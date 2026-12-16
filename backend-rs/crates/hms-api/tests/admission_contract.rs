mod support;

use std::convert::Infallible;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Bytes, HttpBody};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH, RETRY_AFTER};
use axum::response::Response;
use hyper::body::Frame;
use support::*;
use tokio::sync::oneshot;
use tokio::time::{timeout, Instant};

const QUEUE_WAIT: Duration = Duration::from_millis(150);

// Hold the real JSON extractor after admission, without sleeps, SQL locks or a
// test-only route. Dropping the request future models a disconnected caller.
struct StalledUpload(Option<oneshot::Sender<()>>);

impl HttpBody for StalledUpload {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        _: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        if let Some(started) = self.0.take() {
            started.send(()).unwrap();
        }
        Poll::Pending
    }
}

async fn hold_upload(
    app: &TestApp,
    path: &str,
    actor: Option<&Actor>,
) -> impl Future<Output = Result<Response, Infallible>> {
    let (started, reading) = oneshot::channel();
    let mut request = Request::post(path).header(CONTENT_TYPE, "application/json");
    if let Some(actor) = actor {
        request = request.header(AUTHORIZATION, actor.bearer());
    }
    let request = request
        .body(Body::new(StalledUpload(Some(started))))
        .unwrap();
    let mut pending = Box::pin(app.clone().oneshot(request));
    tokio::select! {
        _ = &mut pending => panic!("request completed before reading its body"),
        result = timeout(Duration::from_secs(5), reading) => {
            result.expect("body read started promptly").expect("body was polled");
        }
    }
    pending
}

async fn assert_rejected(response: Response, request_id: &str) {
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(response.headers()[RETRY_AFTER], "1");
    assert_eq!(response.headers()[CACHE_CONTROL], "private, no-store");
    assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
    assert_eq!(response.headers()["x-request-id"], request_id);
    assert!(!response.headers().contains_key(ETAG));
    let snapshot = response
        .extensions()
        .get::<hms_observability::RequestMetricsSnapshot>()
        .expect("ordinary request telemetry covers admission");
    assert_eq!(snapshot.db_query_count, 0);
    let body = to_bytes(response.into_body(), 1024).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert!(
        body == json!({
            "request_id": request_id,
            "error": {
                "code": "admission_rejected",
                "message": "The service is busy. Try again shortly.",
                "details": {}
            }
        })
    );
}

#[tokio::test]
async fn operational_saturation_preserves_clinical_capacity_and_sheds_before_authentication() {
    let (mut config, database) = hospital_app_database();
    config.admission.critical_limit = 1;
    config.admission.operational_limit = 1;
    config.admission.queue_timeout = QUEUE_WAIT;
    let app = app_with_config(config, database).await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let search = hold_upload(&app, "/api/v2/search/omni", Some(&owner)).await;

    let export_id = Uuid::new_v4().to_string();
    let request_id = Uuid::new_v4().to_string();
    let export = || {
        let request = Request::get(format!(
            "/api/v2/admin/audit-exports/{export_id}?probe=QUERYCANARY"
        ))
        .header(AUTHORIZATION, "Bearer INVALIDCANARY")
        .header("x-facility-code", "FORGEDCANARY")
        .header("x-request-id", request_id.as_str())
        .header(IF_NONE_MATCH, "*")
        .body(Body::empty())
        .unwrap();
        app.clone().oneshot(request)
    };

    // Fill the one waiting slot before polling the overflow request. Cancelling
    // that waiter must leave room for a full queue wait on the next request.
    let mut waiter = Box::pin(api_get(app.clone(), &owner, "/api/v2/dashboards/snapshot"));
    tokio::select! {
        biased;
        _ = &mut waiter => panic!("dashboard bypassed operational admission"),
        result = timeout(QUEUE_WAIT / 2, export()) => {
            assert_rejected(result.expect("overflow must shed immediately").unwrap(), &request_id).await;
        }
    }
    drop(waiter);

    let start = Instant::now();
    let rejected = timeout(Duration::from_millis(500), export())
        .await
        .expect("queue deadline must be short")
        .unwrap();
    assert!(start.elapsed() >= QUEUE_WAIT);
    assert_rejected(rejected, &request_id).await;

    for path in ["/api/v2/auth/me", "/api/v2/wards/board?limit=1"] {
        assert_eq!(
            api_get(app.clone(), &owner, path).await.status(),
            StatusCode::OK
        );
    }

    let login = hold_upload(&app, "/api/v2/auth/login", None).await;
    let metrics = api_get(app.clone(), &owner, "/api/v2/metrics").await;
    assert_eq!(metrics.status(), StatusCode::OK);
    let metrics = text_body(metrics).await;
    let mut samples = metrics
        .lines()
        .filter(|line| line.starts_with("hms_api_admission_rejected_total{"));
    assert!(
        samples.next()
            == Some(
                r#"hms_api_admission_rejected_total{route_pattern="/api/v2/admin/audit-exports/:request_id",status_bucket="5xx",facility_safe="_unknown"} 2"#
            )
    );
    assert!(samples.next().is_none());
    assert!(metrics.contains(
        r#"hms_api_route_requests_total{route_pattern="/api/v2/admin/audit-exports/:request_id",status_bucket="5xx",facility_safe="_unknown"} 2"#
    ));
    assert!(metrics.contains(
        r#"hms_api_route_requests_total{route_pattern="/api/v2/auth/me",status_bucket="2xx",facility_safe="HMS"} "#
    ));
    for value in [
        export_id.as_str(),
        request_id.as_str(),
        "QUERYCANARY",
        "INVALIDCANARY",
        "FORGEDCANARY",
    ] {
        assert!(!metrics.contains(value));
    }

    // Both lanes are bounded. Cancelling each active upload releases only its
    // own permit, and the ordinary authorization checks still apply.
    assert_eq!(
        api_get(app.clone(), &owner, "/api/v2/auth/me")
            .await
            .status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    drop(search);
    assert_eq!(
        api_get(app.clone(), &owner, "/api/v2/dashboards/snapshot")
            .await
            .status(),
        StatusCode::OK
    );
    let anonymous = Request::get(format!("/api/v2/admin/audit-exports/{export_id}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(anonymous).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    drop(login);
    assert_eq!(
        api_get(app, &owner, "/api/v2/auth/me").await.status(),
        StatusCode::OK
    );
}

struct PacedUpload(tokio::sync::mpsc::Receiver<Bytes>);

impl HttpBody for PacedUpload {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.0
            .poll_recv(cx)
            .map(|chunk| chunk.map(|bytes| Ok(Frame::data(bytes))))
    }
}

#[tokio::test]
async fn stalled_sign_in_releases_capacity_while_progressing_uploads_finish() {
    let (mut config, database) = hospital_app_database();
    config.admission.critical_limit = 2;
    let app = app_with_config(config, database).await;
    let started = Instant::now();
    let stalled = hold_upload(&app, "/api/v2/auth/login", None).await;
    let (send, receive) = tokio::sync::mpsc::channel(1);
    let paced = Request::post("/api/v2/auth/login")
        .header(CONTENT_TYPE, "application/json")
        .body(Body::new(PacedUpload(receive)))
        .unwrap();

    let ((), response, ()) = tokio::join!(
        async {
            let expired = timeout(Duration::from_secs(15), stalled)
                .await
                .expect("an idle body must release its permit")
                .unwrap();
            assert!(started.elapsed() >= Duration::from_secs(10));
            assert_eq!(expired.status(), StatusCode::REQUEST_TIMEOUT);
            assert_eq!(expired.headers()[CACHE_CONTROL], "no-store");
            assert!(!expired.headers().contains_key(RETRY_AFTER));
            assert!(!expired.headers().contains_key(SET_COOKIE));
            assert_eq!(
                expired
                    .extensions()
                    .get::<hms_observability::RequestMetricsSnapshot>()
                    .unwrap()
                    .db_query_count,
                0
            );
            assert_eq!(
                json_body(expired).await["error"]["code"],
                "request_body_timeout"
            );

            let anonymous = Request::get("/api/v2/auth/me").body(Body::empty()).unwrap();
            let denied = app.clone().oneshot(anonymous).await.unwrap();
            assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        },
        app.clone().oneshot(paced),
        async move {
            // A 512 KiB payload takes longer than the idle limit in total.
            // The missing fields still have to reach normal login validation.
            send.send(Bytes::from_static(b"{")).await.unwrap();
            tokio::time::sleep(Duration::from_secs(6)).await;
            send.send(Bytes::from(vec![b' '; 512 * 1024]))
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_secs(6)).await;
            send.send(Bytes::from_static(b"}")).await.unwrap();
            drop(send);
        },
    );
    let response = response.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        json_body(response).await["error"]["code"],
        "invalid_login_request"
    );
}
