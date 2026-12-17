//! Check the exact guard function and every service write binding. A disabled
//! trigger or a partial deployment is as unsafe as a missing migration.
use anyhow::Context;
use sqlx::PgConnection;

const MIGRATION: &str =
    include_str!("../../../../migrations/202612170082_service_write_guards.sql");

pub(super) async fn layout(connection: &mut PgConnection) -> anyhow::Result<(bool, bool)> {
    let body = MIGRATION
        .split_once("CREATE FUNCTION public.hms_require_service_v1()")
        .and_then(|(_, definition)| definition.split("$$").nth(1))
        .context("Missing service guard function")?;
    let tables = MIGRATION
        .split_once("FOREACH source_name IN ARRAY ARRAY[")
        .and_then(|(_, names)| names.split_once("] LOOP"))
        .context("Missing service guard sources")?
        .0
        .split(',')
        .map(|name| name.trim().trim_matches('\''))
        .collect::<Vec<_>>();
    Ok(sqlx::query_as(LAYOUT)
        .bind(body)
        .bind(tables)
        .fetch_one(connection)
        .await?)
}

const LAYOUT: &str = r#"
WITH guards AS (
    SELECT p.*, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'hms_require_service_v1'
),
bindings AS (
    SELECT g.* FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
    WHERE (c.relnamespace = 'public'::regnamespace AND g.tgname = 'hms_require_service_v1')
       OR g.tgfoid IN (SELECT oid FROM guards)
)
SELECT EXISTS (SELECT 1 FROM guards) OR EXISTS (SELECT 1 FROM bindings),
    (SELECT count(*) FROM guards) = 1
    AND EXISTS (
        SELECT 1 FROM guards p
        WHERE p.oid = to_regprocedure('public.hms_require_service_v1()')
          AND p.prorettype = 'trigger'::regtype AND p.lanname = 'plpgsql'
          AND p.prokind = 'f' AND p.provolatile = 'v' AND p.proparallel = 'u'
          AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset
          AND p.proconfig = ARRAY['search_path=pg_catalog'] AND p.prosrc = $1
    )
    AND (SELECT count(*) FROM bindings) = cardinality($2::text[])
    AND NOT EXISTS (SELECT FROM unnest($2::text[]) AS s(name) WHERE NOT EXISTS (
        SELECT FROM bindings g
        WHERE g.tgrelid = to_regclass('public.' || s.name) AND g.tgname = 'hms_require_service_v1'
          AND g.tgfoid = to_regprocedure('public.hms_require_service_v1()')
          AND g.tgtype = 21 -- AFTER INSERT OR UPDATE FOR EACH ROW
          AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
          AND NOT g.tgdeferrable AND NOT g.tginitdeferred AND g.tgconstraint = 0 AND g.tgparentid = 0
          AND g.tgnargs = 0 AND g.tgqual IS NULL AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
          AND cardinality(g.tgattr::smallint[]) = 0
    ))
"#;
