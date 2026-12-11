use anyhow::Context;
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100074_payment_command_identity.sql");

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let guard = MIGRATION
        .split_once("CREATE FUNCTION protect_payment_command_identity()")
        .and_then(|(_, definition)| definition.split("$$").nth(1))
        .context("Missing payment command identity guard definition")?;
    Ok(sqlx::query_as(LAYOUT)
        .bind(guard)
        .fetch_one(&mut **tx)
        .await?)
}

const LAYOUT: &str = r#"
WITH targets AS (
    SELECT to_regclass('public.payments') AS payments,
           to_regclass('public.payments_facility_client_request_idx') AS lookup,
           to_regprocedure('public.protect_payment_command_identity()') AS guard
),
command_columns AS (
    SELECT a.* FROM pg_attribute a, targets
    WHERE a.attrelid=payments AND NOT a.attisdropped
      AND a.attname IN ('client_request_id','command_actor_user_id')
),
command_constraint AS (
    SELECT c.* FROM pg_constraint c, targets
    WHERE c.conrelid=payments AND c.conname='payments_command_identity_check'
),
guard_functions AS (
    SELECT p.*, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.pronamespace='public'::regnamespace AND p.proname='protect_payment_command_identity'
)
SELECT lookup IS NOT NULL OR EXISTS (SELECT 1 FROM command_columns)
    OR EXISTS (SELECT 1 FROM command_constraint) OR EXISTS (SELECT 1 FROM guard_functions)
    OR EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid=g.tgrelid
        WHERE g.tgname='payment_command_identity_guard' AND c.relnamespace='public'::regnamespace),
    (SELECT count(*) FROM command_columns a WHERE a.atttypid='uuid'::regtype AND a.atttypmod=-1
        AND NOT a.attnotnull AND NOT a.atthasdef AND a.attgenerated='' AND a.attidentity='')=2
    AND EXISTS (SELECT 1 FROM command_constraint c WHERE c.contype='c' AND c.convalidated
        AND c.conislocal AND NOT c.connoinherit
        AND regexp_replace(pg_get_expr(c.conbin,c.conrelid),'[[:space:]()]','','g') =
            $check$client_request_idISNULLANDcommand_actor_user_idISNULLORclient_request_idISNOTNULLANDcommand_actor_user_idISNOTNULLANDclient_request_id<>'00000000-0000-0000-0000-000000000000'::uuidANDcommand_actor_user_id<>'00000000-0000-0000-0000-000000000000'::uuid$check$)
    AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        JOIN pg_am m ON m.oid=c.relam
        WHERE i.indexrelid=lookup AND i.indrelid=payments AND c.relkind='i' AND m.amname='btree'
          AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready AND i.indislive
          AND NOT i.indisprimary AND NOT i.indnullsnotdistinct AND i.indexprs IS NULL
          AND i.indnkeyatts=2 AND i.indnatts=2 AND 0=ALL(i.indoption::smallint[])
          AND ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,2) k)
              =ARRAY['facility_id','client_request_id']
          AND pg_get_expr(i.indpred,i.indrelid)='(client_request_id IS NOT NULL)')
    AND (SELECT count(*) FROM guard_functions)=1
    AND EXISTS (SELECT 1 FROM guard_functions p WHERE p.oid=guard AND p.prorettype='trigger'::regtype
        AND p.lanname='plpgsql' AND p.prokind='f' AND p.provolatile='v' AND p.proparallel='u'
        AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.proconfig IS NULL
        AND p.prosrc=$1)
    AND EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid=payments AND g.tgname='payment_command_identity_guard'
        AND g.tgfoid=guard AND g.tgtype=19 AND g.tgenabled IN ('O','A')
        AND NOT g.tgisinternal AND NOT g.tgdeferrable AND NOT g.tginitdeferred
        AND g.tgconstraint=0 AND g.tgparentid=0 AND g.tgnargs=0 AND g.tgqual IS NULL
        AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
        AND ARRAY(SELECT a.attname::text FROM unnest(g.tgattr) WITH ORDINALITY k(num,ord)
            JOIN pg_attribute a ON a.attrelid=g.tgrelid AND a.attnum=k.num ORDER BY k.ord)
            =ARRAY['id','facility_id','invoice_id','cash_session_id','receipt_number','amount_minor',
                   'currency','method','paid_at','client_request_id','command_actor_user_id'])
FROM targets
"#;
