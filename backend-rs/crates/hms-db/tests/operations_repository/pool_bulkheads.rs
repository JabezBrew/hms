use std::time::Duration;

use hms_db::pool::{connect_with_statement_timeout, require_same_database, PgPool};
use hms_db::test_support::TestDatabase;
use tokio::time::{sleep, timeout};

fn isolated_database() -> anyhow::Result<TestDatabase> {
    anyhow::ensure!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "pool contract tests require independent Docker databases"
    );
    TestDatabase::create()
}

async fn backend_with_timeout(pool: &PgPool, expected_ms: i32) -> anyhow::Result<i32> {
    let (pid, ms): (i32, i32) = sqlx::query_as(
        "SELECT pg_backend_pid(), setting::integer FROM pg_catalog.pg_settings
         WHERE name = 'statement_timeout' AND unit = 'ms'",
    )
    .fetch_one(pool)
    .await?;
    assert_eq!(ms, expected_ms);
    Ok(pid)
}

#[tokio::test]
async fn postgres_cancels_the_statement_and_the_same_session_can_be_reused() -> anyhow::Result<()> {
    let db = isolated_database()?;
    let pool = connect_with_statement_timeout(db.database_url(), 1, 0, 300, None).await?;
    let pid = backend_with_timeout(&pool, 300).await?;
    let error = timeout(
        Duration::from_secs(2),
        sqlx::query("SELECT pg_sleep(5)").execute(&pool),
    )
    .await?
    .expect_err("PostgreSQL should interrupt the statement");
    assert_eq!(
        error
            .as_database_error()
            .and_then(|db| db.code())
            .as_deref(),
        Some("57014"),
        "server-side query cancellation",
    );
    assert!(backend_with_timeout(&pool, 300).await? == pid);
    pool.close().await;
    Ok(())
}

// Read just the wait state for our isolated backend. No query text, connection
// strings, user names or database names leave PostgreSQL.
async fn sleeping(monitor: &PgPool, pid: i32) -> sqlx::Result<Option<bool>> {
    sqlx::query_scalar(
        "SELECT state = 'active' AND wait_event IS NOT DISTINCT FROM 'PgSleep'
         FROM pg_stat_activity WHERE datname = current_database() AND pid = $1",
    )
    .bind(pid)
    .fetch_optional(monitor)
    .await
}

#[tokio::test]
async fn abandoned_backend_exits_and_replacement_keeps_the_timeout() -> anyhow::Result<()> {
    let db = isolated_database()?;
    let monitor = hms_db::connect(db.database_url()).await?;
    let pool = connect_with_statement_timeout(db.database_url(), 1, 0, 8_000, None).await?;
    let pid = backend_with_timeout(&pool, 8_000).await?;
    tokio::select! {
        _ = sqlx::query("SELECT pg_sleep(10)").execute(&pool) => {
            panic!("the long statement should still be running at cancellation")
        }
        observed = timeout(Duration::from_secs(2), async {
            while sleeping(&monitor, pid).await? != Some(true) {
                sleep(Duration::from_millis(10)).await;
            }
            Ok::<_, sqlx::Error>(())
        }) => observed??,
    }

    // Stopping the Rust future alone would leave pg_sleep active for 8s.
    timeout(Duration::from_secs(2), async {
        while sleeping(&monitor, pid).await?.is_some() {
            sleep(Duration::from_millis(10)).await;
        }
        Ok::<_, sqlx::Error>(())
    })
    .await
    .expect("the disconnected backend exits before the statement timeout")?;
    assert!(backend_with_timeout(&pool, 8_000).await? != pid);
    pool.close().await;
    monitor.close().await;
    Ok(())
}

#[tokio::test]
async fn identity_probe_rejects_other_databases_on_the_same_cluster() -> anyhow::Result<()> {
    let db = isolated_database()?;
    let other_db = isolated_database()?;
    let base = hms_db::connect(db.database_url()).await?;
    let same = connect_with_statement_timeout(db.database_url(), 1, 0, 3_000, None).await?;
    let other = connect_with_statement_timeout(other_db.database_url(), 1, 0, 3_000, None).await?;

    require_same_database(&base, &same).await?;
    assert!(require_same_database(&base, &other).await.is_err());
    require_same_database(&base, &same).await?;
    tokio::join!(base.close(), same.close(), other.close());
    Ok(())
}
