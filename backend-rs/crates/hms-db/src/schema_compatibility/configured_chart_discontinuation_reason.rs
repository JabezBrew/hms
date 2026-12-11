use anyhow::Context;
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100073_configured_chart_discontinuation_reason.sql");

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let guard = MIGRATION
        .split_once("CREATE FUNCTION configured_chart_assignment_change_immutable()")
        .and_then(|(_, definition)| definition.split("$$").nth(1))
        .context("Missing configured chart change guard definition")?;
    Ok(sqlx::query_as(LAYOUT)
        .bind(guard)
        .fetch_one(&mut **tx)
        .await?)
}

const LAYOUT: &str = r#"
WITH targets AS (
    SELECT to_regclass('public.configured_chart_assignment_changes') AS changes,
           to_regclass('public.configured_chart_assignments') AS assignments,
           to_regclass('public.configured_chart_assignment_discontinuation_idx') AS lookup,
           to_regprocedure('public.configured_chart_assignment_change_immutable()') AS guard
),
triggers(name, events) AS (VALUES
    ('configured_chart_assignment_change_immutable', 27),
    ('configured_chart_assignment_change_no_truncate', 34)
),
reason_column AS (
    SELECT a.* FROM pg_attribute a, targets
    WHERE a.attrelid=changes AND a.attname='discontinuation_reason' AND NOT a.attisdropped
),
reason_constraint AS (
    SELECT c.* FROM pg_constraint c, targets
    WHERE c.conrelid=changes AND c.conname='configured_chart_change_discontinuation_reason_check'
),
guard_functions AS (
    SELECT p.*, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.pronamespace='public'::regnamespace AND p.proname='configured_chart_assignment_change_immutable'
)
SELECT lookup IS NOT NULL OR EXISTS (SELECT 1 FROM reason_column)
    OR EXISTS (SELECT 1 FROM reason_constraint) OR EXISTS (SELECT 1 FROM guard_functions)
    OR EXISTS (SELECT 1 FROM triggers e JOIN pg_trigger g ON g.tgname=e.name
        JOIN pg_class c ON c.oid=g.tgrelid WHERE c.relnamespace='public'::regnamespace),
    EXISTS (SELECT 1 FROM reason_column a WHERE a.atttypid='text'::regtype AND a.atttypmod=-1
        AND NOT a.attnotnull AND NOT a.atthasdef AND a.attgenerated='' AND a.attidentity='')
    AND EXISTS (SELECT 1 FROM reason_constraint c WHERE c.contype='c' AND c.convalidated
        AND c.conislocal AND NOT c.connoinherit
        AND regexp_replace(pg_get_expr(c.conbin,c.conrelid),'[[:space:]()]','','g') =
            $check$discontinuation_reasonISNULLORstatus='discontinued'::textANDchar_lengthdiscontinuation_reason>=1ANDchar_lengthdiscontinuation_reason<=1000ANDdiscontinuation_reason~'[^[:space:]]'::text$check$)
    AND EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=changes AND c.contype='f'
        AND c.confrelid=assignments AND c.convalidated AND c.conislocal
        AND NOT c.condeferrable AND NOT c.condeferred
        AND c.confdeltype='a' AND c.confupdtype='a' AND c.confmatchtype='s'
        AND ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,ord)
            JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord)
            =ARRAY['facility_id','assignment_id','patient_id']
        AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,ord)
            JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord)
            =ARRAY['facility_id','id','patient_id']
        AND (SELECT count(*) FROM pg_trigger g WHERE g.tgconstraint=c.oid
             AND g.tgisinternal AND g.tgenabled IN ('O','A'))=4)
    AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        JOIN pg_am m ON m.oid=c.relam
        WHERE i.indexrelid=lookup AND i.indrelid=changes AND c.relkind='i' AND m.amname='btree'
          AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready AND i.indislive
          AND NOT i.indisprimary AND NOT i.indnullsnotdistinct AND i.indexprs IS NULL
          AND i.indnkeyatts=4 AND i.indnatts=4 AND 0=ALL(i.indoption::smallint[])
          AND ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,4) k)
              =ARRAY['facility_id','patient_id','assignment_id','expected_version']
          AND pg_get_expr(i.indpred,i.indrelid)=$pred$(status = 'discontinued'::text)$pred$)
    AND (SELECT count(*) FROM guard_functions)=1
    AND EXISTS (SELECT 1 FROM guard_functions p WHERE p.oid=guard AND p.prorettype='trigger'::regtype
        AND p.lanname='plpgsql' AND p.prokind='f' AND p.provolatile='v' AND p.proparallel='u'
        AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.proconfig IS NULL
        AND p.prosrc=$1)
    AND NOT EXISTS (SELECT 1 FROM triggers e WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger g WHERE g.tgrelid=changes AND g.tgname=e.name
          AND g.tgfoid=guard AND g.tgtype=e.events AND g.tgenabled IN ('O','A')
          AND NOT g.tgisinternal AND NOT g.tgdeferrable AND NOT g.tginitdeferred
          AND g.tgconstraint=0 AND g.tgparentid=0 AND g.tgnargs=0 AND g.tgqual IS NULL
          AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL AND cardinality(g.tgattr::smallint[])=0
    ))
FROM targets
"#;
