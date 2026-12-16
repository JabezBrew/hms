use anyhow::Context;
use sqlx::PgConnection;

use super::{committed_checksum, REALTIME_NOTIFICATIONS_BREAKING_EPOCH};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612160078_realtime_projection_notifications.sql");

/// A listener can use a different connection route from the application pool.
/// Recheck its producers on this connection before suspending fallback sampling.
pub(crate) async fn require_realtime_layout(connection: &mut PgConnection) -> anyhow::Result<()> {
    let checksum: Vec<u8> = sqlx::query_scalar(
        "SELECT checksum FROM public._sqlx_migrations WHERE version = $1 AND success",
    )
    .bind(REALTIME_NOTIFICATIONS_BREAKING_EPOCH)
    .fetch_one(&mut *connection)
    .await?;
    anyhow::ensure!(
        committed_checksum(REALTIME_NOTIFICATIONS_BREAKING_EPOCH, &checksum)
            && layout(connection).await? == (true, true),
        "Realtime producers could not be confirmed."
    );
    Ok(())
}

pub(super) async fn layout(connection: &mut PgConnection) -> anyhow::Result<(bool, bool)> {
    let body = MIGRATION
        .split_once("CREATE FUNCTION public.hms_realtime_notify_v2()")
        .and_then(|(_, definition)| definition.split("$$").nth(1))
        .context("Missing realtime notification function")?;
    Ok(sqlx::query_as(LAYOUT)
        .bind(body)
        .fetch_one(connection)
        .await?)
}

// A partial layout is evidence of drift even when the migration row is absent.
// Count both named triggers and alternate bindings to the same function.
const LAYOUT: &str = r#"
WITH sources(name) AS (VALUES
    ('wards'), ('admission_cases'), ('nursing_tasks'),
    ('dashboard_snapshots'), ('notifications'), ('lab_orders')
),
producers AS (
    SELECT p.*, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'hms_realtime_notify_v2'
),
bindings AS (
    SELECT g.* FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
    WHERE (c.relnamespace = 'public'::regnamespace AND g.tgname = 'hms_realtime_notify_v2')
       OR g.tgfoid IN (SELECT oid FROM producers)
)
SELECT EXISTS (SELECT 1 FROM producers) OR EXISTS (SELECT 1 FROM bindings),
    (SELECT count(*) FROM producers) = 1
    AND EXISTS (
        SELECT 1 FROM producers p
        WHERE p.oid = to_regprocedure('public.hms_realtime_notify_v2()')
          AND p.prorettype = 'trigger'::regtype AND p.lanname = 'plpgsql'
          AND p.prokind = 'f' AND p.provolatile = 'v' AND p.proparallel = 'u'
          AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset
          AND p.proconfig = ARRAY['search_path=pg_catalog'] AND p.prosrc = $1
    )
    AND (SELECT count(*) FROM bindings) = (SELECT count(*) FROM sources)
    AND NOT EXISTS (SELECT 1 FROM sources s WHERE NOT EXISTS (
        SELECT 1 FROM bindings g
        WHERE g.tgrelid = to_regclass('public.' || s.name) AND g.tgname = 'hms_realtime_notify_v2'
          AND g.tgfoid = to_regprocedure('public.hms_realtime_notify_v2()')
          AND g.tgtype = 29 -- AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW
          AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
          AND NOT g.tgdeferrable AND NOT g.tginitdeferred AND g.tgconstraint = 0 AND g.tgparentid = 0
          AND g.tgnargs = 0 AND g.tgqual IS NULL AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
          AND cardinality(g.tgattr::smallint[]) = 0
    ))
"#;
