//! Exercise the live access checks through the HTTP stack, including cache hits.
mod support;

#[path = "query_authority/pool_wait.rs"]
mod pool_wait;
#[path = "query_authority/scope_switch.rs"]
mod scope_switch;
#[path = "query_authority/stale_expiry.rs"]
mod stale_expiry;
#[path = "query_authority/warm_304.rs"]
mod warm_304;

use sqlx::{Postgres, Transaction};
use std::sync::Once;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tracing_subscriber::layer::SubscriberExt;

fn prepare_test() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "policy locks and authority changes require an isolated fixture"
    );
    // SQLx registers its checkout callsite on first use. Install the layer
    // before any test opens a pool. Each HTTP request keeps its own recorder.
    static TELEMETRY: Once = Once::new();
    TELEMETRY.call_once(|| {
        tracing::subscriber::set_global_default(
            tracing_subscriber::registry().with(hms_observability::sqlx_pool_wait_layer()),
        )
        .expect("install SQLx checkout telemetry for this test binary");
    });
}

async fn lock_policy(app: &support::TestApp) -> Transaction<'static, Postgres> {
    let mut blocker = app.db_pool().await.begin().await.unwrap();
    sqlx::query("LOCK TABLE facility_network_policies IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    blocker
}

// Identify the reader blocked by this test's transaction even if another
// isolated database cloned from the same template has identical relation OIDs.
async fn wait_for_policy_reader(blocker: &mut Transaction<'_, Postgres>) {
    timeout(Duration::from_secs(2), async {
        while !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
                 SELECT 1 FROM pg_locks
                 WHERE relation = 'facility_network_policies'::regclass
                   AND mode = 'AccessShareLock' AND NOT granted
                   AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
             )",
        )
        .fetch_one(&mut **blocker)
        .await
        .unwrap()
        {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("a live policy read reaches the lock");
}
