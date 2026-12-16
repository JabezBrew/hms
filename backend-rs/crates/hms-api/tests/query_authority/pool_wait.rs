use std::time::Duration;

use axum::http::{header::CACHE_CONTROL, StatusCode};
use hms_observability::RequestMetricsSnapshot;
use tokio::time::timeout;

use crate::support::{api_get, app_with_config, hospital_app_database, json_body, Actor};

#[tokio::test]
async fn read_deadline_covers_auth_checkout_and_cancelled_policy_read_releases_the_slot() {
    crate::prepare_test();
    let (mut config, database) = hospital_app_database();
    config.database_max_connections = 1;
    config.database_statement_timeout_ms = 8_000;
    config.background_database_statement_timeout_ms = 800;
    let app = app_with_config(config, database).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let state = app.state();
    let policy = "/api/v2/auth/network-access";
    let dashboard = "/api/v2/dashboards/admin-v2/capacity";
    assert_eq!(
        api_get(app.clone(), &owner, policy).await.status(),
        StatusCode::OK
    );

    // A positive control ensures a disabled listener cannot pass the
    // zero-checkout case.
    let checkouts = |response: &axum::response::Response| {
        response
            .extensions()
            .get::<RequestMetricsSnapshot>()
            .unwrap()
            .db_pool_wait_count()
    };
    let warm = api_get(app.clone(), &owner, policy).await;
    assert_eq!(warm.status(), StatusCode::OK);
    assert_eq!(checkouts(&warm), 1);

    let mut blocker = crate::lock_policy(&app).await;
    // The critical and operational requests have independent admission slots.
    // Only the first can check out a connection from the shared auth pool.
    let response = tokio::select! {
        _ = api_get(app.clone(), &owner, policy) => panic!("policy read finished while locked"),
        response = async {
            crate::wait_for_policy_reader(&mut blocker).await;
            assert_eq!(state.auth_postgres_pool_max_connections(), 1);
            assert_eq!(state.auth_postgres_pool_size(), 1);
            assert_eq!(state.auth_postgres_pool_idle(), 0);
            timeout(Duration::from_secs(2), api_get(app.clone(), &owner, dashboard))
                .await
                .expect("the read deadline must precede SQLx checkout timeout")
        } => response,
    };
    assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(checkouts(&response), 0);
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    let body = json_body(response).await;
    assert!(body["error"]["code"] == "read_deadline_exceeded");
    assert!(body.get("data").is_none());

    // Dropping the first read must free the slot before its statement timeout.
    // The user's own session check remains independent of network policy.
    let me = timeout(
        Duration::from_secs(2),
        api_get(app.clone(), &owner, "/api/v2/auth/me"),
    )
    .await
    .expect("session check completes with the policy table still locked");
    assert_eq!(me.status(), StatusCode::OK);
    blocker.rollback().await.unwrap();
    assert_eq!(
        api_get(app.clone(), &owner, dashboard).await.status(),
        StatusCode::OK
    );
    state.close_pools().await;
}
