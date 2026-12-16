use crate::support::*;
use axum::http::header::{ETAG, IF_NONE_MATCH};

#[tokio::test]
async fn policy_wait_crossing_idle_expiry_denies_a_warm_conditional_read() {
    crate::prepare_test();
    let app = app_with_expiry_wait().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let claims = access_claims(&token);
    let read = || {
        Request::get("/api/v2/system/deployment-capabilities")
            .header(AUTHORIZATION, format!("Bearer {token}"))
    };
    let initial = app
        .clone()
        .oneshot(read().body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(initial.status(), StatusCode::OK);
    let conditional = read()
        .header(IF_NONE_MATCH, initial.headers()[ETAG].clone())
        .body(Body::empty())
        .unwrap();

    // Keep the original, longer deadline in the warm context. Only the live
    // session probe can see the shortened idle horizon.
    let pool = app.db_pool().await;
    let mut blocker = crate::lock_policy(&app).await;
    let end: chrono::DateTime<Utc> = sqlx::query_scalar(
        "UPDATE refresh_sessions SET idle_expires_at = clock_timestamp() + interval '3 seconds'
         WHERE session_id = $1 RETURNING idle_expires_at",
    )
    .bind(claims.session_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    // The standalone cache probe used after a hydration wait must also
    // shorten the deadline, without reading the locked policy table.
    let (facts, queries) = hms_observability::with_request_query_counter(
        app.state()
            .request_context_facts_for_claims(&claims, "clock.test"),
    )
    .await;
    let facts = facts.unwrap().unwrap();
    assert_eq!(queries, 1);
    assert_eq!(facts.session_expires_at, end);
    assert!(facts.cache_expires_at <= end);

    let release = async {
        crate::wait_for_policy_reader(&mut blocker).await;
        let live: bool = sqlx::query_scalar("SELECT clock_timestamp() < $1::timestamptz")
            .bind(end)
            .fetch_one(&mut *blocker)
            .await
            .unwrap();
        assert!(live, "policy read must block before the idle deadline");
        let expired: bool = sqlx::query_scalar(
            "SELECT clock_timestamp() >= $1::timestamptz FROM pg_sleep_until($1::timestamptz)",
        )
        .bind(end)
        .fetch_one(&mut *blocker)
        .await
        .unwrap();
        assert!(
            expired,
            "release only after database time reaches the deadline"
        );
        blocker.rollback().await.unwrap();
    };
    let (response, ()) = tokio::join!(app.clone().oneshot(conditional), release);
    let response = response.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(!response.headers().contains_key(ETAG));
    let body = json_body(response).await;
    assert!(body["error"]["code"] == "authentication_required");
    assert!(body.get("data").is_none());
}
