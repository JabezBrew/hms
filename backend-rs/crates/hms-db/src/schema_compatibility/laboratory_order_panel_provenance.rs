//! Prove immutable selected-panel provenance exists before admitting the runtime.
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100067_laboratory_order_panel_provenance.sql");

const GUARD: &str = "laboratory_order_selected_panels_guard";
const BINDINGS: &str = "laboratory_order_selected_panels_require_bindings";

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let (present, complete): (bool, bool) = sqlx::query_as(
        r#"
        WITH source AS (SELECT to_regclass('public.lab_orders') AS orders),
        column_shape AS (
            SELECT a.* FROM pg_attribute a, source s
            WHERE a.attrelid=s.orders AND a.attname='selected_panels' AND NOT a.attisdropped
        ), expected(name, kind, deferred, update_columns) AS (VALUES
            ($1::text,31,false,ARRAY['facility_id','id','patient_id','selected_panels']::text[]),
            ($2::text,5,true,ARRAY[]::text[])
        ),
        installed AS (
            SELECT t.* FROM pg_trigger t, source s WHERE t.tgrelid=s.orders
        )
        SELECT EXISTS(SELECT 1 FROM column_shape)
            OR EXISTS(SELECT 1 FROM installed t JOIN expected e ON e.name=t.tgname)
            OR EXISTS(SELECT 1 FROM pg_proc p JOIN expected e ON e.name=p.proname
                WHERE p.pronamespace='public'::regnamespace),
        EXISTS(SELECT 1 FROM column_shape
            WHERE atttypid='jsonb'::regtype AND NOT attnotnull AND NOT atthasdef
                  AND attgenerated='' AND attidentity='' AND atttypmod=-1)
            AND NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(
                SELECT 1 FROM installed t WHERE t.tgname=e.name
                    AND t.tgfoid=to_regprocedure('public.'||e.name||'()')
                    AND t.tgtype=e.kind AND t.tgenabled IN ('O','A')
                    AND t.tgdeferrable=e.deferred AND t.tginitdeferred=e.deferred
                    AND (t.tgconstraint<>0)=e.deferred
                    AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0
                    AND ARRAY(
                        SELECT a.attname::text FROM pg_attribute a
                        WHERE a.attrelid=t.tgrelid AND a.attnum=ANY(t.tgattr::smallint[])
                        ORDER BY a.attname
                    )=e.update_columns
            ))
        "#,
    )
    .bind(GUARD)
    .bind(BINDINGS)
    .fetch_one(&mut **tx)
    .await?;
    Ok((present, complete && functions_match(tx).await?))
}

async fn functions_match(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT p.proname::text, p.prosrc
        FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
        WHERE p.pronamespace='public'::regnamespace AND p.proname::text=ANY($1)
            AND p.prokind='f' AND p.pronargs=0 AND p.prorettype='trigger'::regtype
            AND p.provolatile='v' AND p.proparallel='u' AND l.lanname='plpgsql'
            AND NOT p.proisstrict AND NOT p.prosecdef AND NOT p.proretset AND p.proconfig IS NULL
        "#,
    )
    .bind([GUARD, BINDINGS])
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows.len() == 2
        && rows.iter().all(|(name, body)| {
            MIGRATION
                .split_once(&format!("CREATE FUNCTION {name}("))
                .and_then(|(_, definition)| definition.split("$$").nth(1))
                == Some(body.as_str())
        }))
}
