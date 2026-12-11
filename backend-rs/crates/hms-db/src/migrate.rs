//! Shared migration entrypoint. The configured route must retain a server session.
use std::{fmt, future::Future, pin::Pin, time::Duration};

use sqlx::migrate::{AppliedMigration, Migrate, MigrateError, Migration, Migrator};
use sqlx::{Connection, PgConnection};

use crate::PgPool;

pub static MIGRATOR: Migrator = sqlx::migrate!("../../migrations");

/// Static failure before SQLx may create history or execute a migration body.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MigrationAdmissionRejected {
    OwnershipUnavailable,
    LayoutUnavailable,
}

impl fmt::Display for MigrationAdmissionRejected {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Database migration admission could not be confirmed.")
    }
}
impl std::error::Error for MigrationAdmissionRejected {}

/// A dedicated direct/session-affine migration pool is required. A generic pool
/// type does not prove backend affinity through a transaction-pooling proxy.
pub async fn run(pool: &PgPool) -> anyhow::Result<()> {
    let mut connection = pool.acquire().await?;
    // SQLx's successful path unlocks. Every other path, including cancellation,
    // must close this session instead of returning its advisory lock to a pool.
    connection.close_on_drop();
    // SQLx closes the client socket on cancellation. A blocked non-SELECT may
    // otherwise keep running until PostgreSQL next uses the socket. Enable
    // kernel-reported disconnect checks on ONLY this disposable session, before
    // admission/ownership, and retain them across commits and migration apply.
    let session_ready = tokio::time::timeout(Duration::from_secs(3), async {
        let refused = MigrationAdmissionRejected::OwnershipUnavailable;
        sqlx::query("SET SESSION client_connection_check_interval = '1000ms'")
            .execute(&mut *connection).await.map_err(|_| refused)?;
        let effective: Option<bool> = sqlx::query_scalar("SELECT setting::bigint=1000 AND unit='ms' FROM pg_catalog.pg_settings WHERE name='client_connection_check_interval'")
            .fetch_optional(&mut *connection).await.map_err(|_| refused)?;
        if effective != Some(true) { return Err(refused); }
        Ok(())
    }).await.unwrap_or(Err(MigrationAdmissionRejected::OwnershipUnavailable));
    session_ready?;
    let (result, rejected) = {
        let mut checked = AdmittedMigrationConnection {
            connection: &mut *connection,
            admission_rejected: None,
        };
        let result = MIGRATOR.run_direct(&mut checked).await;
        (result, checked.admission_rejected)
    };
    if let Some(reason) = rejected {
        return Err(reason.into());
    }
    result?;
    Ok(())
}

type MigrationFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, MigrateError>> + Send + 'a>>;

/// SQLx calls lock before ensure_migrations_table. Only that seam is extended;
/// its history rules, per-migration transactions and success unlock stay intact.
struct AdmittedMigrationConnection<'a> {
    connection: &'a mut PgConnection,
    admission_rejected: Option<MigrationAdmissionRejected>,
}

impl AdmittedMigrationConnection<'_> {
    async fn admit(&mut self) -> Result<(), MigrationAdmissionRejected> {
        use MigrationAdmissionRejected::{LayoutUnavailable, OwnershipUnavailable};
        let mut tx = self
            .connection
            .begin()
            .await
            .map_err(|_| OwnershipUnavailable)?;
        // A session may inherit REPEATABLE READ/SERIALIZABLE. SQLx first reads
        // current_database() before waiting for ownership, so a fixed snapshot
        // there could miss a predecessor change committed by the prior owner.
        sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY")
            .execute(&mut *tx)
            .await
            .map_err(|_| OwnershipUnavailable)?;
        sqlx::query("SET LOCAL statement_timeout='3000ms'")
            .execute(&mut *tx)
            .await
            .map_err(|_| OwnershipUnavailable)?;
        sqlx::query("SET LOCAL lock_timeout='1000ms'")
            .execute(&mut *tx)
            .await
            .map_err(|_| OwnershipUnavailable)?;
        sqlx::query("SET LOCAL idle_in_transaction_session_timeout='5000ms'")
            .execute(&mut *tx)
            .await
            .map_err(|_| OwnershipUnavailable)?;
        Migrate::lock(&mut *tx)
            .await
            .map_err(|_| OwnershipUnavailable)?;
        // Coherent fresh/older schemas are valid migration inputs. Do not demand
        // the final runtime epoch before its pending migrations can execute.
        crate::schema_compatibility::committed_breaking_epoch_in_transaction(&mut tx)
            .await
            .map_err(|_| LayoutUnavailable)?;
        // Deliberately retain the session advisory lock across this commit and
        // all SQLx migration transactions on the SAME direct server session.
        tx.commit().await.map_err(|_| OwnershipUnavailable)?;
        Ok(())
    }
}

impl Migrate for AdmittedMigrationConnection<'_> {
    fn ensure_migrations_table(&mut self) -> MigrationFuture<'_, ()> {
        Migrate::ensure_migrations_table(&mut *self.connection)
    }
    fn dirty_version(&mut self) -> MigrationFuture<'_, Option<i64>> {
        Migrate::dirty_version(&mut *self.connection)
    }
    fn list_applied_migrations(&mut self) -> MigrationFuture<'_, Vec<AppliedMigration>> {
        Migrate::list_applied_migrations(&mut *self.connection)
    }
    fn lock(&mut self) -> MigrationFuture<'_, ()> {
        Box::pin(async move {
            let result = tokio::time::timeout(Duration::from_secs(8), self.admit())
                .await
                .unwrap_or(Err(MigrationAdmissionRejected::OwnershipUnavailable));
            if let Err(reason) = result {
                self.admission_rejected = Some(reason);
                return Err(MigrateError::Source(Box::new(reason)));
            }
            Ok(())
        })
    }
    fn unlock(&mut self) -> MigrationFuture<'_, ()> {
        Migrate::unlock(&mut *self.connection)
    }
    fn apply<'e: 'm, 'm>(&'e mut self, migration: &'m Migration) -> MigrationFuture<'m, Duration> {
        Migrate::apply(&mut *self.connection, migration)
    }
    fn revert<'e: 'm, 'm>(&'e mut self, migration: &'m Migration) -> MigrationFuture<'m, Duration> {
        Migrate::revert(&mut *self.connection, migration)
    }
}
