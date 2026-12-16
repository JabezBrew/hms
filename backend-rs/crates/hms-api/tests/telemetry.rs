use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::routing::get;
use axum::Router;
use hms_api::middleware::telemetry;
use tower::util::ServiceExt;
use uuid::Uuid;

#[tokio::test]
async fn missing_and_duplicate_probes_cannot_cancel_in_request_coverage() {
    let app = Router::new()
        .route(
            "/api/v2/probe-test/:id",
            get(|| async {})
                .post(|| async { hms_observability::record_session_probe() })
                .put(|| async {
                    hms_observability::record_session_probe();
                    hms_observability::record_session_probe();
                }),
        )
        .route_layer(axum::middleware::from_fn(telemetry::layer));
    let id = Uuid::new_v4();
    for (method, count) in [(Method::GET, 0), (Method::PUT, 2), (Method::POST, 1)] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(format!("/api/v2/probe-test/{id}"))
                    .header("X-Facility-Code", "FORGED")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let snapshot = response
            .extensions()
            .get::<hms_observability::RequestMetricsSnapshot>()
            .unwrap();
        assert_eq!(snapshot.session_probe_count, count);
    }
    let metrics = hms_observability::prometheus_metrics();
    assert!(metrics.contains(r#"hms_api_route_requests_total{route_pattern="/api/v2/probe-test/:id",status_bucket="2xx",facility_safe="_unknown"} 3"#));
    assert!(metrics.contains(r#"hms_api_single_session_probe_requests_total{route_pattern="/api/v2/probe-test/:id",status_bucket="2xx",facility_safe="_unknown"} 1"#));
    assert!(!metrics.contains("FORGED"));
    assert!(!metrics.contains(&id.to_string()));
}

#[tokio::test]
async fn telemetry_uses_matched_route_patterns_not_raw_paths() {
    let patient_id = Uuid::new_v4();
    let app = Router::new()
        .route(
            "/api/v2/telemetry-test/:id",
            get(|| async { (StatusCode::OK, "ok") }),
        )
        .route(
            "/api/v2/telemetry-test/:id/pending",
            get(|| async { StatusCode::GATEWAY_TIMEOUT })
                .post(|| async { StatusCode::REQUEST_TIMEOUT }),
        )
        .route_layer(axum::middleware::from_fn(telemetry::layer));

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/telemetry-test/{patient_id}"))
                .header("X-Facility-Code", "FORGEDCANARY")
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("request succeeds");

    assert_eq!(response.status(), StatusCode::OK);
    for (method, status) in [
        (Method::GET, StatusCode::GATEWAY_TIMEOUT),
        (Method::POST, StatusCode::REQUEST_TIMEOUT),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(format!("/api/v2/telemetry-test/{patient_id}/pending"))
                    .header("X-Facility-Code", "TIMEOUTCANARY")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), status);
    }
    let metrics = hms_observability::prometheus_metrics();
    assert!(metrics.contains("route=\"/api/v2/telemetry-test/:id\""));
    assert!(
        metrics.contains(r#"hms_api_route_requests_total{route_pattern="/api/v2/telemetry-test/:id",status_bucket="2xx",facility_safe="_unknown"} 1"#)
    );
    assert!(
        metrics.contains(r#"hms_api_response_payload_bytes_count{route_pattern="/api/v2/telemetry-test/:id",status_bucket="2xx",facility_safe="_unknown"} 1"#)
    );
    for bucket in ["4xx", "5xx"] {
        assert!(metrics.contains(&format!(
            r#"hms_api_route_requests_total{{route_pattern="/api/v2/telemetry-test/:id/pending",status_bucket="{bucket}",facility_safe="_unknown"}} 1"#
        )));
    }
    assert!(!metrics.contains("FORGEDCANARY"));
    assert!(!metrics.contains("TIMEOUTCANARY"));
    assert!(!metrics.contains(&patient_id.to_string()));
}
