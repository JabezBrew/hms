//! Verify the ownership keys and immutable snapshot guards introduced in epoch 065.
use anyhow::Context;
use sqlx::{Postgres, Transaction};

const MIGRATION: &str = include_str!("../../../../migrations/202612100065_audit_exports.sql");

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let expected_guard_body = MIGRATION
        .split_once("CREATE FUNCTION audit_export_result_immutable()")
        .and_then(|(_, definition)| definition.split("$$").nth(1))
        .context("Audit export migration is missing its immutable guard definition")?;
    Ok(sqlx::query_as(
        r#"
WITH targets AS (
    SELECT to_regclass('public.audit_export_results') AS results,
           to_regclass('public.audit_events') AS audit,
           to_regclass('public.users') AS users,
           to_regprocedure('public.audit_export_result_immutable()') AS guard
),
required_columns(name, kind) AS (VALUES
    ('facility_id','uuid'::regtype), ('actor_user_id','uuid'::regtype),
    ('request_id','uuid'::regtype), ('start_date','date'::regtype), ('end_date','date'::regtype),
    ('prepared_at','timestamptz'::regtype), ('expires_at','timestamptz'::regtype),
    ('events','jsonb'::regtype)
),
required_checks(expression) AS (VALUES
    ($check$(request_id <> '00000000-0000-0000-0000-000000000000'::uuid)$check$),
    ('((end_date >= start_date) AND ((end_date - start_date) <= 6))'),
    (format('(expires_at = (prepared_at + %L::interval))', interval '15 minutes')),
    ($check$((jsonb_typeof(events) = 'array'::text) AND (jsonb_array_length(events) <= 250))$check$)
),
required_triggers(name, kind) AS (VALUES
    ('audit_export_result_immutable', 27),
    ('audit_export_result_no_truncate', 34)
),
required_indexes(relation, name, keys, is_unique, is_primary, predicate) AS (
    SELECT results, 'audit_export_results_pkey', ARRAY['facility_id','actor_user_id','request_id'],
           true, true, NULL::text FROM targets
    UNION ALL
    SELECT results, 'audit_export_results_active_by_actor_idx',
           ARRAY['facility_id','actor_user_id','expires_at'], false, false, NULL FROM targets
    UNION ALL
    SELECT audit, 'audit_export_prepared_request_idx',
           ARRAY['facility_id','actor_user_id','resource_id'], true, false,
           $predicate$(event_type = 'admin.audit_export.prepared'::text)$predicate$ FROM targets
),
result_constraints AS (
    SELECT c.*, ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
        JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord) AS keys
    FROM pg_constraint c, targets
    WHERE c.conrelid=results AND c.convalidated AND c.conislocal AND c.coninhcount=0
      AND NOT c.condeferrable AND NOT c.condeferred
),
guard_functions AS (
    SELECT p.*, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.proname='audit_export_result_immutable' AND p.pronamespace='public'::regnamespace
)
SELECT results IS NOT NULL
    OR EXISTS (SELECT 1 FROM guard_functions)
    OR EXISTS (SELECT 1 FROM required_indexes e WHERE to_regclass('public.'||e.name) IS NOT NULL)
    OR EXISTS (SELECT 1 FROM pg_trigger g JOIN required_triggers e ON e.name=g.tgname
               JOIN pg_class c ON c.oid=g.tgrelid WHERE c.relnamespace='public'::regnamespace),
    EXISTS (
        SELECT 1 FROM pg_class c WHERE c.oid=results AND c.relkind='r' AND c.relpersistence='p'
          AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT c.relispartition
          AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid)
    )
    AND (SELECT count(*) FROM pg_attribute a
         WHERE a.attrelid=results AND a.attnum>0 AND NOT a.attisdropped)=8
    AND NOT EXISTS (SELECT 1 FROM required_columns e WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid=results AND a.attname=e.name
          AND a.atttypid=e.kind AND a.atttypmod=-1 AND a.attnotnull AND NOT a.attisdropped
          AND a.attgenerated='' AND a.attidentity='' AND NOT a.atthasdef
    ))
    AND NOT EXISTS (SELECT 1 FROM required_checks e WHERE NOT EXISTS (
        SELECT 1 FROM result_constraints c WHERE c.contype='c' AND NOT c.connoinherit
          AND pg_get_expr(c.conbin,c.conrelid)=e.expression
    ))
    AND EXISTS (
        SELECT 1 FROM result_constraints c WHERE c.contype='p'
          AND c.keys=ARRAY['facility_id','actor_user_id','request_id']
          AND c.conindid=to_regclass('public.audit_export_results_pkey')
    )
    AND EXISTS (
        SELECT 1 FROM result_constraints c WHERE c.contype='f' AND c.confrelid=users
          AND c.keys=ARRAY['facility_id','actor_user_id']
          AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num, ord)
              JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord)
              =ARRAY['facility_id','id']
          AND c.confdeltype='c' AND c.confupdtype='a' AND c.confmatchtype='s'
          AND (SELECT count(*) FROM pg_trigger g WHERE g.tgconstraint=c.oid
                AND g.tgisinternal AND g.tgenabled IN ('O','A'))=4
    )
    AND NOT EXISTS (SELECT 1 FROM required_indexes e WHERE NOT EXISTS (
        SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am m ON m.oid=c.relam
        WHERE i.indexrelid=to_regclass('public.'||e.name) AND i.indrelid=e.relation AND m.amname='btree'
          AND i.indisunique=e.is_unique AND i.indisprimary=e.is_primary AND i.indimmediate
          AND i.indisvalid AND i.indisready AND i.indislive AND NOT i.indnullsnotdistinct
          AND i.indexprs IS NULL
          AND i.indnkeyatts=cardinality(e.keys) AND i.indnatts=cardinality(e.keys)
          AND pg_get_expr(i.indpred,i.indrelid) IS NOT DISTINCT FROM e.predicate
          AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num, ord)
              JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.ord)=e.keys
          AND NOT EXISTS (SELECT 1 FROM unnest(i.indoption) AS opt WHERE opt<>0)
          AND NOT EXISTS (SELECT 1 FROM unnest(i.indclass) AS op
              LEFT JOIN pg_opclass cl ON cl.oid=op WHERE cl.opcdefault IS DISTINCT FROM true)
    ))
    AND (SELECT count(*) FROM guard_functions)=1
    AND EXISTS (
        SELECT 1 FROM guard_functions p WHERE p.oid=guard AND p.prorettype='trigger'::regtype
          AND p.lanname='plpgsql' AND p.prokind='f' AND p.provolatile='v' AND p.proparallel='u'
          AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.proconfig IS NULL
          AND p.prosrc=$1
    )
    AND NOT EXISTS (SELECT 1 FROM required_triggers e WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger g WHERE g.tgrelid=results AND g.tgname=e.name AND g.tgfoid=guard
          AND g.tgtype=e.kind AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
          AND NOT g.tgdeferrable AND NOT g.tginitdeferred AND g.tgconstraint=0 AND g.tgparentid=0
          AND g.tgnargs=0 AND cardinality(g.tgattr::smallint[])=0 AND g.tgqual IS NULL
          AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
    ))
    AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid=results AND NOT g.tgisinternal
        AND NOT EXISTS (SELECT 1 FROM required_triggers e WHERE e.name=g.tgname))
FROM targets
"#,
    )
    .bind(expected_guard_body)
    .fetch_one(&mut **tx)
    .await?)
}
