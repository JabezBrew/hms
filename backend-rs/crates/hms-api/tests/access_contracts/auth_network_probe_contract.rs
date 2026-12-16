use crate::support::*;
use axum::{extract::ConnectInfo, response::Response};
use hms_domain::network::{NetworkAccessDecision, NetworkDecisionReason, NetworkOffsiteMode};
use hms_observability::RequestMetricsSnapshot;
use std::net::SocketAddr;

async fn publish_policy(app: &TestApp, actor: &Actor, version: i64, mode: NetworkOffsiteMode) {
    let body = json!({
        "client_request_id": Uuid::new_v4(),
        "expected_version": version,
        "onsite_cidrs": ["127.0.0.1/32", "::1/128"],
        "offsite_mode": mode,
        "reason": "Synthetic network access review"
    });
    let response = app
        .clone()
        .oneshot(
            Request::put("/api/v2/admin/network-policy")
                .header(AUTHORIZATION, actor.bearer())
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        json_body(response).await["data"]["policy"]["version"],
        version + 1
    );
}

async fn offsite_access(app: &TestApp, actor: &Actor) -> Response {
    let request = Request::get("/api/v2/auth/network-access")
        .header(AUTHORIZATION, actor.bearer())
        .extension(ConnectInfo(
            "192.0.2.23:44000".parse::<SocketAddr>().unwrap(),
        ))
        .body(Body::empty())
        .unwrap();
    app.clone().oneshot(request).await.unwrap()
}

fn assert_one_probe(response: &Response) {
    let metrics = response
        .extensions()
        .get::<RequestMetricsSnapshot>()
        .unwrap();
    assert_eq!(metrics.session_probe_count, 1);
    assert_eq!(
        metrics.db_query_count, 1,
        "one live session and policy probe"
    );
}

async fn decision(response: Response) -> NetworkAccessDecision {
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_value(json_body(response).await["data"].take()).unwrap()
}

#[tokio::test]
async fn warm_probe_refreshes_clock_and_policy_and_rejects_remote_logout() {
    // Independent caches share only durable session and policy state.
    let (config, database) = hospital_app_database();
    let writer = app_with_config(config.clone(), database.clone()).await;
    let reader = app_with_config(config, database).await;
    enroll_owner_test_passkey(&writer).await;
    let actor = Actor::login(&writer, "owner@hms.local").await;
    publish_policy(&writer, &actor, 1, NetworkOffsiteMode::FreshReauth).await;
    // Only one caller should hydrate. Every caller needs its own live probe
    // after any wait, even when several requests start on a cold instance.
    let (first, second) = tokio::join!(
        offsite_access(&reader, &actor),
        offsite_access(&reader, &actor)
    );
    let mut counts = [&first, &second].map(|response| {
        let metrics = response
            .extensions()
            .get::<RequestMetricsSnapshot>()
            .unwrap();
        assert_eq!(metrics.session_probe_count, 1);
        metrics.db_query_count
    });
    counts.sort_unstable();
    assert_eq!(counts, [1, 3]);
    let first = decision(first).await;
    assert_eq!(
        decision(second).await.reason,
        NetworkDecisionReason::OffsiteFreshReauth
    );
    assert_eq!(first.reason, NetworkDecisionReason::OffsiteFreshReauth);
    let deadline = first.reauth_expires_at.unwrap();

    let marker: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&reader.db_pool().await)
        .await
        .unwrap();
    let response = offsite_access(&reader, &actor).await;
    assert_one_probe(&response);
    let warm = decision(response).await;
    let clock = warm.auth_clock.unwrap();
    assert!(clock.database_observed_at >= marker);
    assert!(warm.evaluated_at >= clock.database_observed_at);
    assert_eq!(warm.reauth_expires_at, Some(deadline));
    assert!(warm.access_allowed && !warm.read_only);

    publish_policy(&writer, &actor, 2, NetworkOffsiteMode::Deny).await;
    let response = offsite_access(&reader, &actor).await;
    assert_one_probe(&response);
    let denied = decision(response).await;
    assert_eq!(denied.policy_version, Some(3));
    assert_eq!(denied.reason, NetworkDecisionReason::OffsiteDenied);
    assert!(!denied.access_allowed && denied.read_only);

    let logout = writer
        .oneshot(
            Request::post("/api/v2/auth/logout")
                .header(COOKIE, actor.cookie_header())
                .header("x-hms-csrf", actor.csrf_token())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(logout.status(), StatusCode::OK);
    let revoked = offsite_access(&reader, &actor).await;
    assert_eq!(revoked.status(), StatusCode::UNAUTHORIZED);
    assert_one_probe(&revoked);
    assert!(json_body(revoked).await.get("data").is_none());
}

#[tokio::test]
async fn malformed_configured_policy_denies_warm_and_cold_reads() {
    let app = app_without_network_policy().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let claims = access_claims(&token);
    let read = |path| {
        app.clone().oneshot(
            Request::get(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
    };
    let missing = read("/api/v2/auth/network-access").await.unwrap();
    assert_one_probe(&missing);
    let policy = decision(missing).await;
    assert_eq!(policy.reason, NetworkDecisionReason::PolicyUnconfigured);
    assert!(policy.read_only && policy.access_allowed);

    // This pair passes the per-row SQL constraints and fails the domain
    // aggregate check. A configured deny cannot degrade to unconfigured.
    sqlx::query(
        "INSERT INTO facility_network_policies(facility_id, version, onsite_cidrs, offsite_mode)
         VALUES($1, 1, ARRAY['0.0.0.0/1', '128.0.0.0/1']::cidr[], 'deny')
         ON CONFLICT (facility_id) DO UPDATE
         SET version=1, onsite_cidrs=EXCLUDED.onsite_cidrs, offsite_mode='deny'",
    )
    .bind(claims.facility_id)
    .execute(&app.db_pool().await)
    .await
    .unwrap();
    for expected_reads in [1, 3] {
        if expected_reads == 3 {
            app.state()
                .invalidate_auth_cache_for_user(claims.facility_id, claims.sub);
        }
        let response = read("/api/v2/clinical/note-templates").await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        let metrics = response
            .extensions()
            .get::<RequestMetricsSnapshot>()
            .unwrap();
        assert_eq!(metrics.db_query_count, expected_reads);
        assert_eq!(metrics.session_probe_count, 1);
        assert!(json_body(response).await["error"]["code"] == "network_access_denied");
    }
    assert_eq!(
        read("/api/v2/auth/sessions").await.unwrap().status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn missing_policy_storage_denies_data_but_preserves_own_session_access() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "policy storage outage requires an isolated fixture"
    );
    let app = app().await;
    let actor = Actor::login(&app, "owner@hms.local").await;
    let probe = "/api/v2/auth/network-access";
    let warm = api_get(app.clone(), &actor, probe).await;
    assert_eq!(warm.status(), StatusCode::OK);
    assert_one_probe(&warm);

    let pool = app.db_pool().await;
    sqlx::query("ALTER TABLE facility_network_policies RENAME TO unavailable_policies")
        .execute(&pool)
        .await
        .unwrap();
    for route in [probe, "/api/v2/clinical/note-templates"] {
        let response = api_get(app.clone(), &actor, route).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        let body = json_body(response).await;
        assert!(body["error"]["code"] == "network_policy_unavailable");
        assert!(body.get("data").is_none());
    }
    for route in ["/api/v2/auth/me", "/api/v2/auth/sessions"] {
        let response = api_get(app.clone(), &actor, route).await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    sqlx::query("ALTER TABLE unavailable_policies RENAME TO facility_network_policies")
        .execute(&pool)
        .await
        .unwrap();
    let recovered = api_get(app, &actor, probe).await;
    assert_eq!(recovered.status(), StatusCode::OK);
    assert_one_probe(&recovered);
}
