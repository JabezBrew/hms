//! Count both observed SQL events and successful SQLx checkouts on the
//! production HTTP path. These reads use one checkout per statement.
mod support;

use axum::http::header::{ETAG, IF_NONE_MATCH};
use axum::response::Response;
use hms_observability::{sqlx_pool_wait_layer, RequestMetricsSnapshot};
use std::sync::Once;
use support::*;
use tracing_subscriber::layer::SubscriberExt;

fn install_checkout_telemetry() {
    // Register the listener before any fixture opens a pool. SQLx checkouts
    // share one tracing callsite, while the HTTP recorder is request-local.
    static TELEMETRY: Once = Once::new();
    TELEMETRY.call_once(|| {
        tracing::subscriber::set_global_default(
            tracing_subscriber::registry().with(sqlx_pool_wait_layer()),
        )
        .expect("install SQLx checkout telemetry for this test binary");
    });
}

fn assert_read(response: &Response, surface: &str, status: StatusCode, expected: u64) {
    assert_eq!(response.status(), status, "{surface} status");
    // Wrapping the router in another recorder misses the middleware's inner scope.
    let metrics = response
        .extensions()
        .get::<RequestMetricsSnapshot>()
        .expect("HTTP telemetry recorded the request");
    assert_eq!(
        metrics.session_probe_count, 1,
        "{surface} live session check"
    );
    assert_eq!(metrics.db_query_count, expected, "{surface} query events");
    assert_eq!(
        metrics.db_pool_wait_count() as u64,
        expected,
        "{surface} checkouts"
    );
}

#[tokio::test]
async fn protected_pages_keep_one_live_probe_and_at_most_one_projection_read() {
    install_checkout_telemetry();
    let app = app().await;
    let actor = Actor::login(&app, "owner@hms.local").await;

    // Login primes the access context. The first read still loads each
    // projection. Inventory catalog and billing queries run again on repeat.
    for (surface, path, repeat) in [
        ("registry", "/api/v2/patients?limit=20&search=Ama", 1),
        ("ward board", "/api/v2/wards/board?limit=25", 1),
        ("dispenses", "/api/v2/pharmacy/dispenses?limit=20", 1),
        (
            "inventory summary",
            "/api/v2/inventory/dashboard-summary",
            2,
        ),
        ("items", "/api/v2/inventory/items?limit=20", 2),
        (
            "locations",
            "/api/v2/inventory/storage-locations?limit=20",
            2,
        ),
        ("billing summary", "/api/v2/billing/dashboard-summary", 2),
        ("invoices", "/api/v2/billing/invoices?limit=20", 2),
        ("payments", "/api/v2/billing/payments?limit=20", 2),
        (
            "service prices",
            "/api/v2/billing/service-prices?limit=20",
            2,
        ),
        ("claims", "/api/v2/nhis/claims?limit=20", 2),
    ] {
        for expected in [2, repeat] {
            let response = api_get(app.clone(), &actor, path).await;
            assert_read(&response, surface, StatusCode::OK, expected);
        }
    }

    for expected in [2, 1] {
        let response = api_post_json(
            app.clone(),
            &actor,
            "/api/v2/search/omni",
            json!({"q":"Ama", "types":["patients","appointments","laboratory"], "limit":8}),
        )
        .await;
        assert_read(&response, "omni", StatusCode::OK, expected);
        let body = json_body(response).await;
        assert!(body["data"]["groups"]["patients"][0]["id"].is_string());
    }
}

#[tokio::test]
async fn chronicle_rechecks_relationship_before_reusing_a_warm_projection() {
    install_checkout_telemetry();
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "changing the seeded assignment requires an isolated fixture"
    );
    let app = app().await;
    require_test_care_team(&app).await;
    let user = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let patient = Uuid::from_u128(hms_db::provision::PATIENT_ONE_ID);
    grant_test_patient_visibility(&app, user, PatientDataVisibility::ClinicalSummary).await;
    let actor = Actor::login(&app, "owner@hms.local").await;
    let path = format!("/api/v2/patients/{patient}/chronicle");
    let cold = api_get(app.clone(), &actor, &path).await;
    assert_read(&cold, "cold Chronicle", StatusCode::OK, 3);
    let tag = cold.headers()[ETAG].clone();
    let body = json_body(cold).await;
    assert!(body["data"]["access_source"] == "workflow");
    let warm = api_get(app.clone(), &actor, &path).await;
    assert_read(&warm, "warm Chronicle", StatusCode::OK, 2);

    let revalidate = || {
        let request = Request::get(path.as_str())
            .header(AUTHORIZATION, actor.bearer())
            .header(IF_NONE_MATCH, tag.clone())
            .body(Body::empty())
            .expect("conditional read builds");
        app.clone().oneshot(request)
    };
    let unchanged = revalidate().await.unwrap();
    assert_read(
        &unchanged,
        "unchanged Chronicle",
        StatusCode::NOT_MODIFIED,
        2,
    );

    // Change durable evidence independently of this instance's caches.
    let deleted = sqlx::query(
        "DELETE FROM patient_contexts
         WHERE facility_id = $1 AND user_id = $2 AND patient_id = $3 AND context_kind = 'assigned'",
    )
    .bind(app.state().facility_id())
    .bind(user)
    .bind(patient)
    .execute(&app.db_pool().await)
    .await
    .expect("remove the isolated assignment");
    assert_eq!(deleted.rows_affected(), 1);
    let denied = revalidate().await.unwrap();
    assert_read(&denied, "unassigned Chronicle", StatusCode::FORBIDDEN, 2);
    assert!(!denied.headers().contains_key(ETAG));
}

#[tokio::test]
async fn chronicle_withholds_all_projections_when_an_audited_grant_expires_during_sql() {
    use std::time::Duration;

    install_checkout_telemetry();
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "blocking projection reads requires an isolated fixture"
    );
    let app = app_with_expiry_wait().await;
    let actor = Actor::login(&app, "owner@hms.local").await;
    let created = api_post_json(
        app.clone(),
        &actor,
        "/api/v2/patients",
        json!({
            "first_name": "Synthetic", "last_name": "Fixture",
            "date_of_birth": "1999-01-01", "sex": "female"
        }),
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    let patient: Uuid =
        serde_json::from_value(json_body(created).await["data"]["id"].take()).unwrap();
    let path = format!("/api/v2/patients/{patient}/chronicle");

    // The isolated patient has no ordinary care relationship. Block only the
    // clinical projection, leaving the access lookup and durable audit free.
    let pool = app.db_pool().await;
    let mut blocker = pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE patient_problems IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let grant = Uuid::new_v4();
    let end: chrono::DateTime<Utc> = sqlx::query_scalar(
        "INSERT INTO patient_break_glass_grants
         (id, facility_id, user_id, patient_id, category, started_at, expires_at)
         VALUES ($1, $2, $3, $4, 'urgent_clinical_continuity',
                 statement_timestamp() + interval '2 seconds' - interval '2 hours',
                 statement_timestamp() + interval '2 seconds') RETURNING expires_at",
    )
    .bind(grant)
    .bind(app.state().facility_id())
    .bind(Uuid::from_u128(hms_db::provision::OWNER_USER_ID))
    .bind(patient)
    .fetch_one(&pool)
    .await
    .unwrap();

    let release = async {
        tokio::time::timeout(Duration::from_secs(2), async {
            while !sqlx::query_scalar::<_, bool>(
                "SELECT count(DISTINCT pid) = 3 FROM pg_locks
                 WHERE relation = 'patient_problems'::regclass
                   AND mode = 'AccessShareLock' AND NOT granted
                   AND pg_backend_pid() = ANY(pg_blocking_pids(pid))",
            )
            .fetch_one(&mut *blocker)
            .await
            .unwrap()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("all three authorized projections reach the blocker");
        let audited_while_live: bool = sqlx::query_scalar(
            "SELECT chronicle_view_audited_at IS NOT NULL AND clock_timestamp() < expires_at
             FROM patient_break_glass_grants WHERE id = $1",
        )
        .bind(grant)
        .fetch_one(&mut *blocker)
        .await
        .unwrap();
        assert!(audited_while_live);
        sqlx::query("SELECT pg_sleep_until($1::timestamptz + interval '25 milliseconds')")
            .bind(end)
            .execute(&mut *blocker)
            .await
            .unwrap();
        blocker.rollback().await.unwrap();
    };
    let conditional = Request::get(path.as_str())
        .header(AUTHORIZATION, actor.bearer())
        .header(IF_NONE_MATCH, "*")
        .body(Body::empty())
        .unwrap();
    let (startup, timeline, print, ()) = tokio::join!(
        app.clone().oneshot(conditional),
        api_get(app.clone(), &actor, format!("{path}/timeline")),
        api_get(app.clone(), &actor, format!("{path}/print")),
        release,
    );
    for response in [startup.unwrap(), timeline, print] {
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(!response.headers().contains_key(ETAG));
        let body = json_body(response).await;
        assert!(body["error"]["code"] == "patient_access_denied");
        assert!(body.get("data").is_none());
    }
}
