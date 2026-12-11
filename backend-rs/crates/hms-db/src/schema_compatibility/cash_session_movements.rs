//! Cash movement history must be included in every current cash close.
use super::{
    committed_checksum, CASH_SESSION_MOVEMENTS_BREAKING_EPOCH,
    DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100058_cash_session_movements.sql");

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let objects: bool = sqlx::query_scalar(
        "SELECT to_regclass('public.cash_session_movements') IS NOT NULL
            OR to_regclass('public.cash_session_movements_ledger_idx') IS NOT NULL
            OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace
                AND proname='guard_cash_session_movement')",
    )
    .fetch_one(&mut **tx)
    .await?;
    let function: Option<(i64, String)> = sqlx::query_as(
        "SELECT p.oid::bigint, p.prosrc FROM pg_proc p
         JOIN pg_language l ON l.oid = p.prolang
         WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'guard_cash_session_movement'
           AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql'
           AND p.provolatile = 'v' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL",
    )
    .fetch_optional(&mut **tx)
    .await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version = $1")
            .bind(CASH_SESSION_MOVEMENTS_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    match (applied, objects, function) {
        (None, false, None) => Ok(predecessor),
        (Some((true, checksum)), true, Some((oid, body)))
            if predecessor == DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH
                && committed_checksum(CASH_SESSION_MOVEMENTS_BREAKING_EPOCH, &checksum)
                && MIGRATION.split("$$").nth(1) == Some(body.as_str())
                && exact_layout(tx, oid).await? =>
        {
            Ok(CASH_SESSION_MOVEMENTS_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_layout(tx: &mut Transaction<'_, Postgres>, oid: i64) -> anyhow::Result<bool> {
    Ok(sqlx::query_scalar(
        r#"
WITH expected_columns(name,kind,required,default_value) AS (VALUES
 ('id','uuid'::regtype,true,NULL::text),('facility_id','uuid'::regtype,true,NULL),
 ('cash_session_id','uuid'::regtype,true,NULL),('recorded_by_user_id','uuid'::regtype,true,NULL),
 ('client_request_id','uuid'::regtype,true,NULL),('direction','text'::regtype,true,NULL),
 ('movement_type','text'::regtype,true,NULL),('amount_minor','bigint'::regtype,true,NULL),
 ('currency','text'::regtype,true,NULL),('reference','text'::regtype,false,NULL),
 ('notes','text'::regtype,false,NULL),('recorded_at','timestamptz'::regtype,true,'clock_timestamp()')),
target AS (SELECT to_regclass('public.cash_session_movements') AS rel),
checks(definition) AS (VALUES
 ($check$CHECK (((amount_minor >= 1) AND (amount_minor <= '9999999999'::bigint)))$check$),
 ($check$CHECK ((((movement_type = 'float_in'::text) AND (direction = 'in'::text)) OR ((movement_type = ANY (ARRAY['float_out'::text, 'cash_drop'::text, 'expense'::text])) AND (direction = 'out'::text)) OR (movement_type = 'adjustment'::text)))$check$),
 ($check$CHECK ((currency ~ '^[A-Z]{3}$'::text))$check$),
 ($check$CHECK ((direction = ANY (ARRAY['in'::text, 'out'::text])))$check$),
 ($check$CHECK (((notes IS NULL) OR ((octet_length(notes) >= 1) AND (octet_length(notes) <= 1000))))$check$),
 ($check$CHECK (((reference IS NULL) OR ((octet_length(reference) >= 1) AND (octet_length(reference) <= 100))))$check$)),

actual_constraints AS (
 SELECT c.*, ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n,s)
     JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.n ORDER BY k.s) AS fields,
 ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n,s)
     JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.n ORDER BY k.s) AS targets
 FROM pg_constraint c,target WHERE c.conrelid=rel AND c.convalidated AND NOT c.condeferrable
)
SELECT NOT EXISTS(SELECT 1 FROM expected_columns e,target WHERE NOT EXISTS (
 SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE a.attrelid=rel AND a.attnum>0 AND NOT a.attisdropped AND a.attname=e.name
   AND a.atttypid=e.kind AND a.attnotnull=e.required
   AND pg_get_expr(d.adbin,d.adrelid) IS NOT DISTINCT FROM e.default_value))
AND (SELECT count(*) FROM actual_constraints) = 10
AND EXISTS(SELECT 1 FROM actual_constraints WHERE contype='p' AND fields=ARRAY['id'])
AND EXISTS(SELECT 1 FROM actual_constraints WHERE contype='u' AND fields=ARRAY['facility_id','recorded_by_user_id','client_request_id'])
AND EXISTS(SELECT 1 FROM actual_constraints WHERE contype='f' AND fields=ARRAY['facility_id','cash_session_id']
    AND confrelid='public.cash_sessions'::regclass AND targets=ARRAY['facility_id','id'])
AND EXISTS(SELECT 1 FROM actual_constraints WHERE contype='f' AND fields=ARRAY['facility_id','recorded_by_user_id']
    AND confrelid='public.users'::regclass AND targets=ARRAY['facility_id','id'])
AND NOT EXISTS(SELECT 1 FROM checks e WHERE NOT EXISTS (
    SELECT 1 FROM actual_constraints c WHERE c.contype='c' AND pg_get_constraintdef(c.oid)=e.definition))
AND EXISTS(SELECT 1 FROM pg_index i,target WHERE i.indrelid=rel
    AND i.indexrelid=to_regclass('public.cash_session_movements_ledger_idx')
    AND i.indisvalid AND i.indisready AND i.indpred IS NULL AND i.indexprs IS NULL
    AND i.indnkeyatts=4 AND i.indnatts=4
    AND ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,4) AS k)
        = ARRAY['facility_id','cash_session_id','recorded_at','id']
    AND ARRAY(SELECT unnest(i.indoption))=ARRAY[0,0,3,3]::smallint[])
AND EXISTS(SELECT 1 FROM pg_trigger t,target WHERE t.tgrelid=rel AND t.tgfoid::bigint=$1
    AND t.tgname='cash_session_movement_guard' AND t.tgenabled='O' AND t.tgtype=31
    AND t.tgqual IS NULL AND t.tgnargs=0)
AND EXISTS(SELECT 1 FROM pg_trigger t,target WHERE t.tgrelid=rel AND t.tgfoid::bigint=$1
    AND t.tgname='cash_session_movement_truncate_guard' AND t.tgenabled='O' AND t.tgtype=34
    AND t.tgqual IS NULL AND t.tgnargs=0)
"#,
    )
    .bind(oid)
    .fetch_one(&mut **tx)
    .await?)
}
