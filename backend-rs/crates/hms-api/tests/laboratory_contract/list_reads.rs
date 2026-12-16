use crate::support::*;
use hms_db::provision::{self, BaselineProvisioning, PerformanceSeedConfig};
use hms_observability::RequestMetricsSnapshot;
use std::time::Duration as StdDuration;

const CATALOG: &str = "/api/v2/laboratory/test-catalog";
// Each list includes the live session and network probe plus its page.
// Catalog also retains the timeout, identity, policy, grants and final deadline.
const CATALOG_QUERIES: u64 = 7;
const READS: [(&str, u64); 4] = [
    ("/api/v2/laboratory/orders", 2),
    (CATALOG, CATALOG_QUERIES),
    ("/api/v2/laboratory/specimens", 2),
    ("/api/v2/laboratory/results", 2),
];

fn require_isolated_database() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "laboratory fixtures and authority changes require an isolated database"
    );
}

async fn laboratory_reader(app: &TestApp) -> Actor {
    let user = Uuid::from_u128(provision::LIMITED_USER_ID);
    grant_test_permission(app, user, PermissionCode::LaboratoryOrderManage).await;
    grant_test_permission(app, user, PermissionCode::PatientDemographicsView).await;
    grant_test_feature(app, user, FeatureKey::Laboratory).await;
    grant_test_patient_visibility(app, user, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(app, user, PatientDataVisibility::Laboratory).await;
    Actor::login(app, "limited@hms.local").await
}

fn query_count(response: &axum::response::Response) -> u64 {
    response
        .extensions()
        .get::<RequestMetricsSnapshot>()
        .expect("production telemetry records this request")
        .db_query_count
}

#[tokio::test]
async fn warm_laboratory_pages_count_all_queries_and_reject_remote_logout() {
    require_isolated_database();
    let (config, database) = hospital_app_database();
    let writer = app_with_config(config.clone(), database.clone()).await;
    let reader = app_with_config(config, database).await;
    let pool = writer.db_pool().await;
    provision::provision_performance_seed(
        &pool,
        &BaselineProvisioning::hms_local(DeploymentProfile::Hospital),
        PerformanceSeedConfig {
            patient_count: 21,
            lab_order_count: 21,
            chronicled_patient_count: 0,
            notes_per_chronicle_patient: 0,
            inventory_item_count: 0,
            admission_count: 0,
            invoice_count: 0,
        },
    )
    .await
    .expect("synthetic laboratory pages are provisioned");
    let actor = laboratory_reader(&writer).await;
    let warm = api_get(reader.clone(), &actor, CATALOG).await;
    assert_eq!(warm.status(), StatusCode::OK);
    let catalog_rows = json_body(warm).await["data"].as_array().unwrap().len();
    assert!(catalog_rows > 1);

    for (path, expected) in READS {
        let available = if path == CATALOG { catalog_rows } else { 21 };
        for limit in [1_usize, 20] {
            let response = api_get(reader.clone(), &actor, format!("{path}?limit={limit}")).await;
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(query_count(&response), expected, "{path} limit {limit}");
            let body = json_body(response).await;
            assert_eq!(body["page"]["limit"], limit);
            let rows = body["data"].as_array().expect("list rows");
            assert_eq!(rows.len(), limit.min(available));
            assert_eq!(body["page"]["has_next"], available > limit);
        }
    }

    // A separate API instance cannot evict the reader's in-memory context.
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
    for (path, _) in READS {
        let denied = api_get(reader.clone(), &actor, format!("{path}?limit=20")).await;
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(query_count(&denied), 1, "revoked access stops at the probe");
        assert!(json_body(denied).await.get("data").is_none());
    }
}

async fn wait_for_reader(writer: &mut sqlx::Transaction<'_, sqlx::Postgres>) {
    tokio::time::timeout(StdDuration::from_secs(2), async {
        while !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM pg_locks
               WHERE locktype='transactionid' AND NOT granted
                 AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
             )",
        )
        .fetch_one(&mut **writer)
        .await
        .unwrap()
        {
            tokio::time::sleep(StdDuration::from_millis(2)).await;
        }
    })
    .await
    .expect("the catalog reader waits for this transaction");
}

async fn assert_authority_denied(denied: axum::response::Response, expected_queries: u64) {
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(query_count(&denied), expected_queries);
    assert!(!denied.headers().contains_key("etag"));
    let body = json_body(denied).await;
    assert!(body["error"]["code"] == "laboratory_authority_required");
    assert!(body.get("data").is_none());
}

#[tokio::test]
async fn catalog_revalidation_rejects_a_network_version_changed_during_publication() {
    require_isolated_database();
    let app = app().await;
    let actor = laboratory_reader(&app).await;
    let page = api_get(app.clone(), &actor, CATALOG).await;
    assert_eq!(page.status(), StatusCode::OK);
    let revalidate = || {
        Request::get(CATALOG)
            .header(AUTHORIZATION, actor.bearer())
            .header("if-none-match", page.headers()["etag"].clone())
            .body(Body::empty())
            .unwrap()
    };

    // Both versions permit this connection. The initial probe can still read
    // the old version while the protected catalog transaction waits for SHARE.
    let mut writer = app.db_pool().await.begin().await.unwrap();
    sqlx::query("UPDATE facility_network_policies SET version=version+1 WHERE facility_id=$1")
        .bind(app.state().facility_id())
        .execute(&mut *writer)
        .await
        .unwrap();
    let publish = async {
        wait_for_reader(&mut writer).await;
        writer.commit().await.unwrap();
    };
    let (response, ()) = tokio::join!(app.clone().oneshot(revalidate()), publish);
    assert_authority_denied(response.unwrap(), 4).await;

    let current = app.oneshot(revalidate()).await.unwrap();
    assert_eq!(current.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(query_count(&current), 7);
}

#[tokio::test]
async fn clinical_catalog_reads_current_entitlements_after_the_facility_lock_wait() {
    require_isolated_database();
    let app = app().await;
    let actor = laboratory_reader(&app).await;
    let page = api_get(app.clone(), &actor, CATALOG).await;
    assert_eq!(page.status(), StatusCode::OK);
    let facility = app.state().facility_id();
    let mut writer = app.db_pool().await.begin().await.unwrap();
    // Use the entitlement writer's parent lock. A statement that joined the
    // override before the wait would retain the previous snapshot.
    sqlx::query("SELECT id FROM facilities WHERE id=$1 FOR UPDATE")
        .bind(facility)
        .fetch_one(&mut *writer)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO facility_feature_entitlements(facility_id,feature_key,enabled)
         VALUES($1,'laboratory',false)
         ON CONFLICT(facility_id,feature_key) DO UPDATE SET enabled=false",
    )
    .bind(facility)
    .execute(&mut *writer)
    .await
    .unwrap();
    let disable = async {
        wait_for_reader(&mut writer).await;
        writer.commit().await.unwrap();
    };
    let (denied, ()) = tokio::join!(api_get(app.clone(), &actor, CATALOG), disable);
    assert_authority_denied(denied, 5).await;
}

#[tokio::test]
async fn clinical_catalog_rechecks_session_revocation_after_waiting_for_the_user() {
    require_isolated_database();
    let app = app().await;
    let actor = laboratory_reader(&app).await;
    let page = api_get(app.clone(), &actor, CATALOG).await;
    assert_eq!(page.status(), StatusCode::OK);
    let claims = access_claims(actor.bearer().strip_prefix("Bearer ").unwrap());
    let mut writer = app.db_pool().await.begin().await.unwrap();
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE")
        .bind(claims.sub)
        .fetch_one(&mut *writer)
        .await
        .unwrap();
    let revoke = async {
        wait_for_reader(&mut writer).await;
        // A session lock taken before the user lock would block this writer.
        sqlx::query(
            "SELECT session_id FROM refresh_sessions WHERE session_id=$1 FOR UPDATE NOWAIT",
        )
        .bind(claims.session_id)
        .fetch_one(&mut *writer)
        .await
        .unwrap();
        sqlx::query("UPDATE refresh_sessions SET revoked_at=clock_timestamp() WHERE session_id=$1")
            .bind(claims.session_id)
            .execute(&mut *writer)
            .await
            .unwrap();
        writer.commit().await.unwrap();
    };
    let revalidate = Request::get(CATALOG)
        .header(AUTHORIZATION, actor.bearer())
        .header("if-none-match", page.headers()["etag"].clone())
        .body(Body::empty())
        .unwrap();
    let (response, ()) = tokio::join!(app.oneshot(revalidate), revoke);
    assert_authority_denied(response.unwrap(), 3).await;
}

#[tokio::test]
async fn offsite_catalog_rechecks_the_locked_sessions_password_freshness() {
    require_isolated_database();
    let app = app().await;
    let actor = laboratory_reader(&app).await;
    let claims = access_claims(actor.bearer().strip_prefix("Bearer ").unwrap());
    let pool = app.db_pool().await;
    sqlx::query(
        "UPDATE facility_network_policies SET offsite_mode='fresh_reauth', version=version+1
         WHERE facility_id=$1",
    )
    .bind(claims.facility_id)
    .execute(&pool)
    .await
    .unwrap();
    let offsite = || {
        Request::get(CATALOG)
            .extension(axum::extract::ConnectInfo(
                "192.0.2.23:44000".parse::<std::net::SocketAddr>().unwrap(),
            ))
            .header(AUTHORIZATION, actor.bearer())
            .body(Body::empty())
            .unwrap()
    };
    let warm = app.clone().oneshot(offsite()).await.unwrap();
    assert_eq!(warm.status(), StatusCode::OK);
    let fresh = app.clone().oneshot(offsite()).await.unwrap();
    assert_eq!(fresh.status(), StatusCode::OK);
    // Identity and grants each also validate the original and live credential.
    assert_eq!(query_count(&fresh), CATALOG_QUERIES + 2);

    // The live probe sees the committed fresh evidence. The session lock must
    // observe the writer's newly stale evidence before catalog publication.
    let mut writer = pool.begin().await.unwrap();
    sqlx::query(
        "UPDATE refresh_sessions SET password_verified_at=clock_timestamp()-interval '16 minutes'
         WHERE session_id=$1",
    )
    .bind(claims.session_id)
    .execute(&mut *writer)
    .await
    .unwrap();
    let expire = async {
        wait_for_reader(&mut writer).await;
        writer.commit().await.unwrap();
    };
    let (response, ()) = tokio::join!(app.oneshot(offsite()), expire);
    assert_authority_denied(response.unwrap(), 4).await;
}
