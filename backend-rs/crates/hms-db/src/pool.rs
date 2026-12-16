use std::time::Duration;

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::ConnectOptions;
pub use sqlx::PgPool;
use url::Url;

// Per client connection. The transaction pool tracks 200 statements per server.
const STATEMENT_CAPACITY: usize = 128;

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
}
