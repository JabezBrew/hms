use crate::support::*;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH, VARY};
use axum::http::HeaderValue;
use axum::response::Response;

async fn revalidate(
    app: &TestApp,
    actor: Option<&Actor>,
    path: &str,
    tag: &HeaderValue,
) -> Response {
    let mut request = Request::get(path)
        .header(IF_NONE_MATCH, tag)
        .header("x-facility-code", "FORGEDCANARY");
    if let Some(actor) = actor {
        request = request.header(AUTHORIZATION, actor.bearer());
    }
    app.clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

fn assert_private_validation(headers: &HeaderMap) {
    assert_eq!(headers[CACHE_CONTROL], "private, no-cache");
    assert_eq!(headers[VARY], "Authorization, Accept-Encoding");
}

#[tokio::test]
async fn hot_reads_and_catalogs_revalidate_only_with_current_access() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    // A missing projection changes refresh_queued on the first read.
    hms_db::dashboard::refresh_dashboard_projection(
        &app.db_pool().await,
        app.state().facility_id(),
        DeploymentProfile::Hospital,
    )
    .await
    .unwrap();

    for path in [
        "/api/v2/dashboards/snapshot",
        "/api/v2/wards/board?limit=1",
        "/api/v2/pharmacy/dispenses?limit=1",
        "/api/v2/system/deployment-capabilities",
        "/api/v2/wards?limit=1",
        "/api/v2/clinical/medication-catalog?limit=1",
        "/api/v2/clinical/note-templates?limit=1",
        "/api/v2/laboratory/test-catalog?limit=1",
        "/api/v2/inventory/items?limit=1",
    ] {
        let initial = api_get(app.clone(), &owner, path).await;
        assert_eq!(initial.status(), StatusCode::OK, "{path}");
        assert_private_validation(initial.headers());
        assert_eq!(initial.headers()[CONTENT_TYPE], "application/json");
        let tag = initial.headers()[ETAG].clone();
        let request_id = initial.headers()["x-request-id"].clone();
        assert!(tag.as_bytes().starts_with(b"W/\""));
        assert!(json_body(initial).await.get("data").is_some(), "{path}");

        let repeat = revalidate(&app, Some(&owner), path, &tag).await;
        assert_eq!(repeat.status(), StatusCode::NOT_MODIFIED, "{path}");
        assert_private_validation(repeat.headers());
        assert_eq!(repeat.headers()[ETAG], tag);
        assert_ne!(repeat.headers()["x-request-id"], request_id);
        assert!(to_bytes(repeat.into_body(), 0).await.unwrap().is_empty());

        for (actor, expected) in [
            (None, StatusCode::UNAUTHORIZED),
            (Some(&limited), StatusCode::FORBIDDEN),
        ] {
            let denied = revalidate(&app, actor, path, &tag).await;
            assert_eq!(denied.status(), expected, "{path}");
            assert!(!denied.headers().contains_key(ETAG));
            assert!(json_body(denied).await.get("data").is_none());
        }
    }

    // A 304 can legitimately advertise the size of the matching 200 via
    // Content-Length. The payload histogram measures actual body bytes.
    let metrics = hms_observability::prometheus_metrics();
    // Access was rechecked on the 304 and the limited user's 403. Only the
    // anonymous 401 has no verified facility, despite the identical header.
    assert!(!metrics.contains("FORGEDCANARY"));
    for facility in ["HMS", "_unknown"] {
        assert!(metrics.contains(&format!(
            r#"hms_api_route_requests_total{{route_pattern="/api/v2/wards/board",status_bucket="4xx",facility_safe="{facility}"}} "#
        )));
    }
    let labels = r#"{route_pattern="/api/v2/wards/board",status_bucket="3xx",facility_safe="HMS"}"#;
    let observed = |suffix: &str| {
        let prefix = format!("hms_api_response_payload_bytes_{suffix}{labels} ");
        metrics
            .lines()
            .find_map(|line| line.strip_prefix(&prefix))
            .and_then(|value| value.parse::<f64>().ok())
    };
    assert_eq!(observed("count"), Some(1.0));
    assert_eq!(observed("sum"), Some(0.0));
}
