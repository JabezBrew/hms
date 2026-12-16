use std::time::Duration;

use anyhow::{anyhow, ensure};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
pub use sqlx::PgPool;
use sqlx::{ConnectOptions, Connection};
use tokio::time::timeout;
use url::Url;
use uuid::Uuid;

// Per client connection. The transaction pool tracks 200 statements per server.
const STATEMENT_CAPACITY: usize = 128;
const DISCONNECT_CHECK_MS: i32 = 100;
const RELEASE_GRACE: Duration = Duration::from_millis(100);

/// The transaction pooler owns a distinct server pool for each fixed alias.
/// The base database remains available to the worker and startup work.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TimeoutPoolAlias {
    Clinical,
    Auth,
    Background,
}

impl TimeoutPoolAlias {
    fn name(self) -> &'static str {
        match self {
            Self::Clinical => "hms_clinical",
            Self::Auth => "hms_auth",
            Self::Background => "hms_background",
        }
    }
}

fn connection_options(database_url: &str) -> anyhow::Result<PgConnectOptions> {
    let url = Url::parse(database_url)?;
    let options = PgConnectOptions::from_url(&url)?;
    // Keep explicitly smaller caches, including the operator's zero opt-out.
    // SQLx applies repeated options in order, with the last value winning.
    let capacity = url
        .query_pairs()
        .filter(|(name, _)| name == "statement-cache-capacity")
        .map(|(_, value)| value.parse::<usize>())
        .last()
        .transpose()?
        .unwrap_or(STATEMENT_CAPACITY);
    Ok(options.statement_cache_capacity(capacity.min(STATEMENT_CAPACITY)))
}

fn pool_options(max_connections: u32, min_connections: u32) -> PgPoolOptions {
    let max_connections = max_connections.max(1);
    PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(min_connections.min(max_connections))
        .acquire_timeout(Duration::from_secs(5))
        // hms-observability consumes the numeric checkout event without logging it.
        .acquire_time_level(log::LevelFilter::Info)
        .idle_timeout(Duration::from_secs(300))
        .max_lifetime(Duration::from_secs(1800))
        // A proxy can retire idle sockets. Detect that before handing one to
        // the caller, since retrying a failed clinical write is unsafe.
        .test_before_acquire(true)
}

pub async fn connect(database_url: &str) -> anyhow::Result<PgPool> {
    connect_with_max_connections(database_url, 10).await
}

pub async fn connect_with_max_connections(
    database_url: &str,
    max_connections: u32,
) -> anyhow::Result<PgPool> {
    connect_with_limits(database_url, max_connections, 0).await
}

pub async fn connect_with_limits(
    database_url: &str,
    max_connections: u32,
    min_connections: u32,
) -> anyhow::Result<PgPool> {
    Ok(pool_options(max_connections, min_connections)
        .connect_with(connection_options(database_url)?)
        .await?)
}

fn timeout_options(
    database_url: &str,
    statement_timeout_ms: u32,
    alias: Option<TimeoutPoolAlias>,
) -> anyhow::Result<PgConnectOptions> {
    ensure!(
        (1..=i32::MAX as u32).contains(&statement_timeout_ms),
        "Invalid database statement timeout."
    );
    let options = connection_options(database_url)
        .map_err(|_| anyhow!("Invalid application database configuration."))?;
    if let Some(alias) = alias {
        let database = options.get_database().unwrap_or(options.get_username());
        ensure!(
            ![
                TimeoutPoolAlias::Clinical,
                TimeoutPoolAlias::Auth,
                TimeoutPoolAlias::Background
            ]
            .iter()
            .any(|reserved| database.eq_ignore_ascii_case(reserved.name())),
            "The application database conflicts with a reserved pool alias."
        );
        // PgBouncer 1.24 cannot track these settings per client. Each alias
        // establishes them in connect_query on *every physical server*.
        return Ok(options.database(alias.name()));
    }

    // Direct PostgreSQL startup options also apply to replacement sessions.
    Ok(options.options([
        ("statement_timeout", statement_timeout_ms.to_string()),
        (
            "client_connection_check_interval",
            DISCONNECT_CHECK_MS.to_string(),
        ),
    ]))
}

/// API request pools only. A transaction pooler requires
/// the respective dedicated alias, followed by a startup identity check against
/// the base pool with [require_same_database]. Never SET a session timeout on
/// a shared transaction-pooled connection.
pub async fn connect_with_statement_timeout(
    database_url: &str,
    max_connections: u32,
    min_connections: u32,
    statement_timeout_ms: u32,
    alias: Option<TimeoutPoolAlias>,
) -> anyhow::Result<PgPool> {
    ensure!(max_connections > 0, "Invalid database pool size.");
    let options = timeout_options(database_url, statement_timeout_ms, alias)?;
    pool_options(max_connections, min_connections)
        // Replace the ordinary checkout ping with a single liveness and
        // transaction-state check. If BEGIN was cancelled after dispatch,
        // SQLx's transaction depth can still be zero on an open transaction.
        // SQLx 0.8.6 PgTransactionManager::begin returns BeginFailed after
        // SELECT 1 completes outside a transaction. An active transaction
        // returns Ok, an aborted one errors. Discard both and any socket
        // failure. Recheck these semantics with every SQLx upgrade.
        .test_before_acquire(false)
        .before_acquire(|connection, _| {
            Box::pin(async move {
                Ok(matches!(
                    connection.begin_with("SELECT 1").await,
                    Err(sqlx::Error::BeginFailed)
                ))
            })
        })
        .after_connect(move |connection, _| {
            Box::pin(async move {
                // Refuse an ignored startup option or a misconfigured alias.
                // pg_settings reports normalized milliseconds even for "3s".
                let verified = sqlx::query_scalar::<_, bool>(
                    "SELECT count(*) = 2 FROM pg_catalog.pg_settings
                     WHERE unit = 'ms' AND (
                         (name = 'statement_timeout' AND setting = $1) OR
                         (name = 'client_connection_check_interval' AND setting = $2)
                     )",
                )
                .bind(statement_timeout_ms.to_string())
                .bind(DISCONNECT_CHECK_MS.to_string())
                .fetch_one(connection)
                .await;
                if matches!(verified, Ok(true)) {
                    Ok(())
                } else {
                    // SQLx logs callback errors. Never forward driver details.
                    Err(sqlx::Error::Protocol(
                        "Database deadlines unavailable.".into(),
                    ))
                }
            })
        })
        .after_release(|connection, _| {
            Box::pin(async move {
                // SQLx 0.8 ordinarily waits for an abandoned query during its
                // release ping. flush drains pending results/rollbacks without
                // another query. Close undrained sockets so PostgreSQL can
                // detect the disconnect, even after the route future is gone.
                Ok(matches!(
                    timeout(RELEASE_GRACE, connection.flush()).await,
                    Ok(Ok(()))
                ))
            })
        })
        .connect_with(options)
        .await
        .map_err(|_| anyhow!("Application database deadlines could not be established."))
}

/// Tighten a transaction's statement budget without raising a shorter API
/// deadline. PostgreSQL reports zero for an unlimited session. Preserve
/// repository-specific lock and idle limits in the same database round trip.
pub(crate) async fn limit_transaction(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    statement_ms: i32,
    lock_ms: Option<i32>,
    idle_ms: Option<i32>,
) -> anyhow::Result<()> {
    ensure!(statement_ms > 0, "Invalid transaction statement timeout.");
    sqlx::query(
        "SELECT pg_catalog.set_config('statement_timeout',
                    LEAST(NULLIF(setting::integer, 0), $1)::text, true),
                CASE WHEN $2::integer IS NOT NULL THEN
                    pg_catalog.set_config('lock_timeout', $2::text, true) END,
                CASE WHEN $3::integer IS NOT NULL THEN
                    pg_catalog.set_config('idle_in_transaction_session_timeout', $3::text, true) END
         FROM pg_catalog.pg_settings WHERE name = 'statement_timeout' AND unit = 'ms'",
    )
    .bind(statement_ms)
    .bind(lock_ms)
    .bind(idle_ms)
    .fetch_one(&mut **tx)
    .await?;
    Ok(())
}

/// Probe a transaction-pooled alias without exposing database identifiers.
/// A random transaction-level advisory lock only conflicts within the same
/// database on the same cluster. The probe cannot leave a session lock behind.
pub async fn require_same_database(
    source_pool: &PgPool,
    other_pool: &PgPool,
) -> anyhow::Result<()> {
    let probe = async {
        let key = Uuid::new_v4().as_u64_pair().1 as i64;
        let mut source = source_pool.begin().await?;
        let query = "SELECT pg_catalog.pg_try_advisory_xact_lock($1), current_user::text";
        let (held, owner): (bool, String) = sqlx::query_as(query)
            .bind(key)
            .fetch_one(&mut *source)
            .await?;
        let (acquired, user): (bool, String) = sqlx::query_as(query)
            .bind(key)
            .fetch_one(other_pool)
            .await?;
        source.rollback().await?;
        Ok::<_, sqlx::Error>(held && !acquired && owner == user)
    };
    ensure!(
        matches!(timeout(Duration::from_secs(5), probe).await, Ok(Ok(true))),
        "Database pool identity could not be confirmed."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_statement_caches_and_respects_disabled_caching() {
        for (query, expected) in [
            ("", "128"),
            ("statement-cache-capacity=0", "0"),
            ("statement-cache-capacity=32", "32"),
            ("statement-cache-capacity=512", "128"),
            (
                "statement-cache-capacity=512&statement-cache-capacity=0",
                "0",
            ),
        ] {
            let options = connection_options(&format!("postgres://localhost/?{query}")).unwrap();
            assert!(options
                .to_url_lossy()
                .query_pairs()
                .any(|(name, value)| name == "statement-cache-capacity" && value == expected));
        }
        assert!(connection_options("postgres://localhost/?statement-cache-capacity=bad").is_err());
    }

    #[test]
    fn caps_warm_connections_and_checks_idle_sockets_on_checkout() {
        for (max, min, expected) in [(0, 2, 1), (1, 2, 1), (10, 2, 2), (10, 0, 0)] {
            let options = pool_options(max, min);
            assert_eq!(options.get_max_connections(), max.max(1));
            assert_eq!(options.get_min_connections(), expected);
            assert_eq!(options.get_idle_timeout(), Some(Duration::from_secs(300)));
            assert_eq!(options.get_max_lifetime(), Some(Duration::from_secs(1800)));
            assert!(options.get_test_before_acquire());
        }
    }

    #[test]
    fn direct_deadlines_override_prior_options_and_reject_disabled_or_out_of_range_values() {
        let url = "postgres://localhost/app?options[statement_timeout]=0";
        let options = timeout_options(url, 3000, None).unwrap();
        assert_eq!(options.get_database(), Some("app"));
        assert!(options.get_options().unwrap().ends_with(
            "-c statement_timeout=0 -c statement_timeout=3000 -c client_connection_check_interval=100"
        ));
        for ms in [0, i32::MAX as u32 + 1, u32::MAX] {
            assert!(timeout_options(url, ms, None).is_err());
        }
    }

    #[tokio::test]
    async fn request_pools_reject_zero_capacity_before_connecting() {
        let error = connect_with_statement_timeout("invalid", 0, 0, 3000, None)
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "Invalid database pool size.");
    }

    #[tokio::test]
    async fn checkout_reuses_idle_sessions_and_rejects_untracked_transactions() -> anyhow::Result<()>
    {
        ensure!(std::env::var_os("HMS_TEST_DATABASE_URL").is_none());
        let db = crate::test_support::TestDatabase::create()?;
        let pool = connect_with_statement_timeout(db.database_url(), 1, 0, 3000, None).await?;
        let pid = "SELECT pg_backend_pid()";
        for aborted in [false, true] {
            let previous: i32 = sqlx::query_scalar(pid).fetch_one(&pool).await?;
            let mut conn = pool.acquire().await?;
            assert_eq!(
                sqlx::query_scalar::<_, i32>(pid)
                    .fetch_one(&mut *conn)
                    .await?,
                previous
            );
            // Reproduce the server/client state after cancelling BEGIN before
            // SQLx can increment its transaction depth, with no timing race.
            sqlx::query("BEGIN").execute(&mut *conn).await?;
            assert!(!conn.is_in_transaction());
            if aborted {
                assert!(sqlx::query("SELECT 1/0").execute(&mut *conn).await.is_err());
            }
            drop(conn);
            let replacement: i32 = sqlx::query_scalar(pid).fetch_one(&pool).await?;
            assert_ne!(previous, replacement);
        }
        pool.close().await;
        Ok(())
    }

    #[tokio::test]
    async fn local_deadlines_only_tighten_and_expire_with_the_transaction() -> anyhow::Result<()> {
        ensure!(std::env::var_os("HMS_TEST_DATABASE_URL").is_none());
        let db = crate::test_support::TestDatabase::create()?;
        let pool = connect_with_statement_timeout(db.database_url(), 1, 0, 500, None).await?;
        for (inherited, expected) in [(0, 750), (300, 300), (3000, 750)] {
            let mut tx = pool.begin().await?;
            sqlx::query("SELECT set_config('statement_timeout', $1, true)")
                .bind(inherited.to_string())
                .execute(&mut *tx)
                .await?;
            limit_transaction(&mut tx, 750, Some(100), Some(3000)).await?;
            let values: (i32, String, String) = sqlx::query_as(
                "SELECT setting::integer, current_setting('lock_timeout'),
                        current_setting('idle_in_transaction_session_timeout')
                 FROM pg_catalog.pg_settings WHERE name = 'statement_timeout'",
            )
            .fetch_one(&mut *tx)
            .await?;
            assert_eq!(values, (expected, "100ms".into(), "3s".into()));
            tx.rollback().await?;
        }
        let statement: String = sqlx::query_scalar("SELECT current_setting('statement_timeout')")
            .fetch_one(&pool)
            .await?;
        assert_eq!(statement, "500ms");
        pool.close().await;
        Ok(())
    }

    #[test]
    fn transaction_mode_selects_distinct_aliases_without_per_client_timeout_options() {
        let url = "postgres://localhost:6432/app?statement-cache-capacity=0";
        let original = connection_options(url).unwrap();
        for (alias, database) in [
            (TimeoutPoolAlias::Clinical, "hms_clinical"),
            (TimeoutPoolAlias::Auth, "hms_auth"),
            (TimeoutPoolAlias::Background, "hms_background"),
        ] {
            let options = timeout_options(url, 8000, Some(alias)).unwrap();
            assert_eq!(options.get_database(), Some(database));
            assert_eq!(options.get_port(), original.get_port());
            assert!(options.get_options() == original.get_options());
            for reserved in ["/hms_clinical", "/hms_auth", "/app?dbname=hms_background"] {
                let url = format!("postgres://localhost:6432{reserved}");
                assert!(timeout_options(&url, 8000, Some(alias)).is_err());
            }
        }
    }
}
