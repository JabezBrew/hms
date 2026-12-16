use std::time::Duration;

use axum::http::{header::CACHE_CONTROL, StatusCode};
use serde_json::json;
use sqlx::{Postgres, Transaction};
use tokio::time::{sleep, timeout};

use crate::support::{
    api_get, api_post_json, app_with_config, grant_test_patient_visibility, hospital_app_database,
    json_body, Actor, PatientDataVisibility, TestApp, Uuid,
};

async fn single_slot_app(background_timeout_ms: u32) -> (TestApp, Actor) {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "table locks require an isolated fixture",
    );
    let (mut config, database) = hospital_app_database();
    config.database_max_connections = 1;
    config.background_database_max_connections = 1;
    config.background_database_statement_timeout_ms = background_timeout_ms;
    let app = app_with_config(config, database).await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    (app, owner)
}

// Observe only a waiter on the relation held by this transaction. Other
// concurrent fixtures may have identical relation OIDs in their databases.
async fn reader_blocked(blocker: &mut Transaction<'_, Postgres>, relation: &str) -> bool {
    sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT 1 FROM pg_locks
           WHERE locktype = 'relation' AND relation = to_regclass($1)
             AND mode = 'AccessShareLock' AND NOT granted
             AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
         )",
    )
    .bind(relation)
    .fetch_one(&mut **blocker)
    .await
    .expect("inspect the fixture's lock waiters")
}

pub(super) async fn wait_for_reader(blocker: &mut Transaction<'_, Postgres>, relation: &str) {
    timeout(Duration::from_secs(2), async {
        while !reader_blocked(blocker, relation).await {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("a real repository read reaches the held relation");
}

async fn wait_for_cancellation(blocker: &mut Transaction<'_, Postgres>, relation: &str) {
    timeout(Duration::from_secs(1), async {
        while reader_blocked(blocker, relation).await {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the pending SQL read stops before its statement timeout");
}

async fn search(app: &TestApp, owner: &Actor) -> axum::response::Response {
    api_post_json(
        app.clone(),
        owner,
        "/api/v2/search/omni",
        json!({"q": "synthetic", "limit": 1}),
    )
    .await
}

#[tokio::test]
async fn exhausted_search_pool_leaves_clinical_reads_available() {
    let (app, owner) = single_slot_app(8_000).await;
    let state = app.state();
    let mut blocker = app.db_pool().await.begin().await.unwrap();
    sqlx::query("LOCK TABLE search_documents IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();

    let (response, ()) = tokio::join!(search(&app, &owner), async {
        wait_for_reader(&mut blocker, "search_documents").await;
        assert_eq!(state.background_postgres_pool_max_connections(), 1);
        assert_eq!(state.background_postgres_pool_size(), 1);
        assert_eq!(state.background_postgres_pool_idle(), 0);

        for route in ["/api/v2/triage?limit=1", "/api/v2/wards/board?limit=1"] {
            let response = api_get(app.clone(), &owner, route).await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        assert!(reader_blocked(&mut blocker, "search_documents").await);
        blocker.rollback().await.unwrap();
    });
    assert_eq!(response.status(), StatusCode::OK);
    state.close_pools().await;
}

#[tokio::test]
async fn background_read_deadline_includes_access_checks_and_allows_retry() {
    let (app, owner) = single_slot_app(800).await;
    let mut blocker = app.db_pool().await.begin().await.unwrap();
    // Hold the auth versions read before the search statement can start.
    // The background route deadline must expire before the clinical budget.
    sqlx::query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let (response, ()) = timeout(Duration::from_secs(2), async {
        tokio::join!(search(&app, &owner), wait_for_reader(&mut blocker, "users"))
    })
    .await
    .expect("the background read deadline covers request context resolution");
    wait_for_cancellation(&mut blocker, "users").await;
    blocker.rollback().await.unwrap();
    assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    let body = json_body(response).await;
    assert!(body["error"]["code"] == "read_deadline_exceeded");
    assert!(body.get("data").is_none());
    assert_eq!(search(&app, &owner).await.status(), StatusCode::OK);
    app.state().close_pools().await;
}

#[tokio::test]
async fn dropping_a_pending_search_releases_its_postgres_reader() {
    let (app, owner) = single_slot_app(8_000).await;
    let mut blocker = app.db_pool().await.begin().await.unwrap();
    sqlx::query("LOCK TABLE search_documents IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    tokio::select! {
        _ = search(&app, &owner) => panic!("search completed while its table was locked"),
        () = wait_for_reader(&mut blocker, "search_documents") => {}
    }
    wait_for_cancellation(&mut blocker, "search_documents").await;
    blocker.rollback().await.unwrap();
    assert_eq!(search(&app, &owner).await.status(), StatusCode::OK);
    app.state().close_pools().await;
}
