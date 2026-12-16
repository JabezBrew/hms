//! Database notifications may only wake an authorized projection read. Their
//! contents never supply a socket payload, authority, or an ordering cursor.

use std::time::Duration;

use anyhow::{anyhow, ensure, Result};
use chrono::DateTime;
use serde::Deserialize;
use sqlx::postgres::{PgConnectOptions, PgListener, PgPoolOptions};
use sqlx::{Acquire, ConnectOptions, PgPool};
use url::Url;
use uuid::Uuid;

const CHANNEL: &str = "hms_realtime_v2";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Wakeup {
    Dashboard,
    Notifications,
    Ward,
    Laboratory,
}

// Narrower than the public RealtimeDeltaEnvelope. Accept only the exact
// facility-wide hints produced by hms_realtime_notify_v2, even if another
// database client publishes arbitrary JSON on this channel.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hint<'a> {
    event_type: &'a str,
    facility_id: Uuid,
    entity_type: &'a str,
    entity_id: Uuid,
    version: i64,
    changed_fields: [&'a str; 1],
    occurred_at: &'a str,
}

fn wakeup(payload: &str, facility: Uuid) -> Option<Wakeup> {
    // Serde also accepts positional arrays for structs. Only objects with
    // the contract's named fields are valid on the notification channel.
    if payload.len() >= 512 || !payload.trim_start().starts_with('{') {
        return None;
    }
    let hint: Hint<'_> = serde_json::from_str(payload).ok()?;
    if hint.facility_id != facility || hint.entity_id != facility || hint.version <= 0 {
        return None;
    }
    let timestamp = DateTime::parse_from_rfc3339(hint.occurred_at).ok()?;
    if timestamp.offset().local_minus_utc() != 0 {
        return None;
    }
    // Transaction start order can differ from commit order. Never suppress
    // a wakeup by comparing the supplied version or timestamp.
    match (hint.event_type, hint.entity_type, hint.changed_fields[0]) {
        ("dashboard.projection_freshness", "dashboard_projection", "generated_at") => {
            Some(Wakeup::Dashboard)
        }
        ("notifications.summary_updated", "notification_summary", "unread") => {
            Some(Wakeup::Notifications)
        }
        ("ward_board.projection_freshness", "ward_board_projection", "placement_revision")
        | ("ward_board.task_state_changed", "ward_board_task", "status") => Some(Wakeup::Ward),
        ("laboratory.order_status_summary_updated", "laboratory_order_summary", "status") => {
            Some(Wakeup::Laboratory)
        }
        _ => None,
    }
}

/// Reject known pooler routes and implicit or overridable destinations.
/// Operators must still supply a direct PostgreSQL route. Hostnames alone
/// cannot establish session affinity behind arbitrary infrastructure.
pub fn is_direct_database_url(url: &str) -> bool {
    direct_options(url).is_some()
}

fn direct_options(value: &str) -> Option<PgConnectOptions> {
    let url = Url::parse(value).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if !matches!(url.scheme(), "postgres" | "postgresql")
        || url.fragment().is_some()
        || url.path().trim_matches('/').is_empty()
        || value.chars().any(char::is_whitespace)
        || host.contains('%')
        || ["pgbouncer", "pg-bouncer", "pgpool", "pooler", "proxy"]
            .iter()
            .any(|marker| host.contains(marker))
    {
        return None;
    }
    // In particular, SQLx accepts host, hostaddr and port in the query and
    // logs unrecognized query parameters verbatim. Reject them before parsing.
    if url.query_pairs().any(|(key, _)| {
        !matches!(
            key.as_ref(),
            "sslmode"
                | "ssl-mode"
                | "sslrootcert"
                | "ssl-root-cert"
                | "ssl-ca"
                | "sslcert"
                | "ssl-cert"
                | "sslkey"
                | "ssl-key"
                | "application_name"
                | "statement-cache-capacity"
        )
    }) {
        return None;
    }
    let options = PgConnectOptions::from_url(&url).ok()?;
    if matches!(options.get_port(), 0 | 6432) || options.get_socket().is_some() {
        return None;
    }
    Some(options.application_name("hms-realtime-v2"))
}

pub struct Listener {
    source: PgListener,
    facility: Uuid,
}

impl Listener {
    /// Subscribe before sampling the initial state. The application pool may
    /// use transaction pooling and is used only to send a one-shot probe.
    pub async fn connect(url: &str, facility: Uuid, app_pool: &PgPool) -> Result<Self> {
        let options = direct_options(url).ok_or_else(unavailable)?;
        // Never expose a connection string or driver diagnostics to callers.
        let source = Self::subscribe(options, app_pool)
            .await
            .map_err(|_| unavailable())?;
        Ok(Self { source, facility })
    }

    async fn subscribe(options: PgConnectOptions, app_pool: &PgPool) -> Result<PgListener> {
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .max_lifetime(None)
            .idle_timeout(None)
            .connect_with(options)
            .await?;
        let mut source = PgListener::connect_with(&pool).await?;
        source.eager_reconnect(false);
        let connection = (&mut source).acquire().await?;
        crate::schema_compatibility::require_realtime_layout(connection).await?;

        // A healthy listener on another database would silently miss every
        // change. Check delivery without disclosing either database identity.
        let probe = format!("hms_probe_{}", Uuid::new_v4().simple());
        source.listen(&probe).await?;
        sqlx::query("SELECT pg_catalog.pg_notify($1, '')")
            .bind(&probe)
            .execute(app_pool)
            .await?;
        let confirmation = tokio::time::timeout(Duration::from_secs(2), source.try_recv())
            .await??
            .ok_or_else(unavailable)?;
        ensure!(
            confirmation.channel() == probe && confirmation.payload().is_empty(),
            unavailable()
        );
        source.unlisten(&probe).await?;
        source.listen(CHANNEL).await?;
        Ok(source)
    }

    /// Drop this listener on any error. SQLx's regular recv hides connection
    /// loss, leaving a gap in which the sampler would stay disabled.
    pub async fn recv(&mut self) -> Result<Wakeup> {
        loop {
            let notification = self
                .source
                .try_recv()
                .await
                .map_err(|_| unavailable())?
                .ok_or_else(unavailable)?;
            if notification.channel() == CHANNEL {
                if let Some(kind) = wakeup(notification.payload(), self.facility) {
                    return Ok(kind);
                }
            }
            tokio::task::yield_now().await;
        }
    }
}

fn unavailable() -> anyhow::Error {
    anyhow!("Realtime listener unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn hint(facility: Uuid) -> Value {
        json!({
            "event_type": "notifications.summary_updated",
            "facility_id": facility,
            "entity_type": "notification_summary",
            "entity_id": facility,
            "version": 1,
            "occurred_at": "2026-12-16T12:13:14.000123Z",
            "changed_fields": ["unread"],
        })
    }

    #[test]
    fn only_exact_projection_tuples_can_wake_the_sampler() {
        let facility = Uuid::new_v4();
        let mut data = hint(facility);
        for (event, entity, field, kind) in [
            (
                "dashboard.projection_freshness",
                "dashboard_projection",
                "generated_at",
                Wakeup::Dashboard,
            ),
            (
                "notifications.summary_updated",
                "notification_summary",
                "unread",
                Wakeup::Notifications,
            ),
            (
                "ward_board.projection_freshness",
                "ward_board_projection",
                "placement_revision",
                Wakeup::Ward,
            ),
            (
                "ward_board.task_state_changed",
                "ward_board_task",
                "status",
                Wakeup::Ward,
            ),
            (
                "laboratory.order_status_summary_updated",
                "laboratory_order_summary",
                "status",
                Wakeup::Laboratory,
            ),
        ] {
            data["event_type"] = json!(event);
            data["entity_type"] = json!(entity);
            data["changed_fields"] = json!([field]);
            assert_eq!(wakeup(&data.to_string(), facility), Some(kind));
        }
    }

    #[test]
    fn reject_wrong_scope_extra_fields_and_untrusted_lengths() {
        let facility = Uuid::new_v4();
        let data = hint(facility);
        let text = data.to_string();
        let positional = json!([
            "notifications.summary_updated",
            facility,
            "notification_summary",
            facility,
            1,
            ["unread"],
            "2026-12-16T12:13:14.000123Z"
        ]);
        assert_eq!(wakeup(&positional.to_string(), facility), None);
        assert_eq!(wakeup(&text, Uuid::new_v4()), None);
        assert_eq!(
            wakeup(&format!("{text:511}"), facility),
            Some(Wakeup::Notifications)
        );
        assert_eq!(wakeup(&format!("{text:512}"), facility), None);
        assert_eq!(
            wakeup(&text.replacen('{', "{\"version\":1,", 1), facility),
            None
        );
        for (key, value) in [
            ("entity_id", json!(Uuid::new_v4())),
            ("facility_id", json!(Uuid::new_v4())),
            ("version", json!(0)),
            ("version", json!(-1)),
            ("version", json!("1")),
            ("event_type", json!("dashboard.projection_freshness")),
            ("entity_type", json!("dashboard_projection")),
            ("occurred_at", json!("untrusted")),
            ("occurred_at", json!("2026-12-16T13:14:15+02:00")),
            ("changed_fields", json!([])),
            ("changed_fields", json!(["unread", "unread"])),
            ("changed_fields", json!(["name"])),
            ("patient_id", json!(Uuid::new_v4())),
        ] {
            let mut bad = data.clone();
            bad[key] = value;
            assert_eq!(wakeup(&bad.to_string(), facility), None);
        }
    }

    #[test]
    fn require_explicit_postgres_destination_without_known_poolers_or_redirects() {
        assert!(is_direct_database_url("postgres://db:5432/test"));
        assert!(is_direct_database_url(
            "postgresql://127.0.0.1:5433/test?sslmode=require"
        ));
        for invalid in [
            "",
            "https://db:5432/test",
            "postgres://db:5432",
            "postgres:///test",
            "postgres://db:0/test",
            "postgres://db:6432/test",
            "postgres://PgBouncer.internal:5432/test",
            "postgres://%70gbouncer:5432/test",
            "postgres://db:5432/test?h%6fst=pgbouncer",
            "postgres://db:5432/test?sslmode=require&port=6432",
            "postgres://db:5432/test?hostaddr=127.0.0.1",
            "postgres://db:5432/test?dbname=other",
            "postgres://db:5432/test?unexpected=ignored",
        ] {
            assert!(!is_direct_database_url(invalid));
        }
    }

    #[tokio::test]
    async fn verify_same_database_even_when_two_clones_have_identical_producers() -> Result<()> {
        use crate::test_support::{TestDatabase, TestDb};
        use hms_domain::deployment::DeploymentProfile;
        ensure!(std::env::var_os("HMS_TEST_DATABASE_URL").is_none());
        let (database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital).await?;
        let other = TestDb::hospital().await?;
        let facility = other.facility_id();
        let url = database.database_url();

        let rejected = tokio::time::timeout(
            Duration::from_secs(5),
            Listener::connect(url, facility, other.pool()),
        )
        .await?;
        assert!(rejected.is_err());
        let mut listener = Listener::connect(url, facility, &pool).await?;
        let mut foreign = hint(Uuid::new_v4());
        foreign["event_type"] = json!("ward_board.task_state_changed");
        foreign["entity_type"] = json!("ward_board_task");
        foreign["changed_fields"] = json!(["status"]);
        for message in [foreign, hint(facility)] {
            sqlx::query("SELECT pg_notify($1, $2)")
                .bind(CHANNEL)
                .bind(message.to_string())
                .execute(&pool)
                .await?;
        }
        let kind = tokio::time::timeout(Duration::from_secs(3), listener.recv()).await??;
        assert_eq!(kind, Wakeup::Notifications);
        Ok(())
    }
}
