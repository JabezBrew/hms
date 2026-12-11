//! The custody epoch must admit only complete tables and enabled physical evidence guards.
use super::{
    committed_checksum, LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH,
    STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    previous: i64,
) -> anyhow::Result<i64> {
    let (any, complete): (bool, bool) = sqlx::query_as(
        r#"
WITH tables(name, columns) AS (VALUES
   ('stock_transfer_commands',8),('stock_transfer_dispatch_allocations',9),('stock_transfer_receipt_allocations',5)),
columns(relation,name,type,required,generated) AS (VALUES
   ('stock_transfer_commands','facility_id','uuid'::regtype,true,''),
   ('stock_transfer_commands','client_request_id','uuid'::regtype,true,''),
   ('stock_transfer_commands','transfer_id','uuid'::regtype,true,''),
   ('stock_transfer_commands','actor_user_id','uuid'::regtype,true,''),
   ('stock_transfer_commands','action','text'::regtype,true,''),
   ('stock_transfer_commands','expected_status','text'::regtype,true,''),
   ('stock_transfer_commands','status','text'::regtype,true,''),
   ('stock_transfer_commands','recorded_at','timestamptz'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','transfer_id','uuid'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','allocation_no','int2'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','source_batch_id','uuid'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','out_movement_id','uuid'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','quantity','int8'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','batch_number','text'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','expires_on','date'::regtype,false,''),
   ('stock_transfer_dispatch_allocations','source_balance_after','int8'::regtype,true,''),
   ('stock_transfer_dispatch_allocations','command_status','text'::regtype,true,'''in_transit''::text'),
   ('stock_transfer_receipt_allocations','transfer_id','uuid'::regtype,true,''),
   ('stock_transfer_receipt_allocations','allocation_no','int2'::regtype,true,''),
   ('stock_transfer_receipt_allocations','destination_batch_id','uuid'::regtype,true,''),
   ('stock_transfer_receipt_allocations','in_movement_id','uuid'::regtype,true,''),
   ('stock_transfer_receipt_allocations','command_status','text'::regtype,true,'''completed''::text')),
functions(signature,result,volatility,language) AS (VALUES
   ('stock_transfer_transition_valid(text,text,text)','bool'::regtype,'i','sql'),
   ('stock_transfer_allocation_no_valid(smallint)','bool'::regtype,'i','sql'),
   ('stock_transfer_evidence_immutable()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_guard_linked_movement()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_guard_linked_batch()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_validate_dispatch()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_validate_receipt()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_validate_command()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_assert_command_applied()','trigger'::regtype,'v','plpgsql'),
   ('stock_transfer_guard_status()','trigger'::regtype,'v','plpgsql')),
triggers(relation,name,function,kind,deferred,new_table,updated_columns) AS (VALUES
   ('stock_transfer_commands','stock_transfer_commands_immutable','stock_transfer_evidence_immutable()',27,false,NULL,ARRAY[]::text[]),
   ('stock_transfer_commands','stock_transfer_commands_no_truncate','stock_transfer_evidence_immutable()',34,false,NULL,ARRAY[]::text[]),
   ('stock_transfer_dispatch_allocations','stock_transfer_dispatch_immutable','stock_transfer_evidence_immutable()',27,false,NULL,ARRAY[]::text[]),
   ('stock_transfer_dispatch_allocations','stock_transfer_dispatch_no_truncate','stock_transfer_evidence_immutable()',34,false,NULL,ARRAY[]::text[]),
   ('stock_transfer_receipt_allocations','stock_transfer_receipt_immutable','stock_transfer_evidence_immutable()',27,false,NULL,ARRAY[]::text[]),
   ('stock_transfer_receipt_allocations','stock_transfer_receipt_no_truncate','stock_transfer_evidence_immutable()',34,false,NULL,ARRAY[]::text[]),
   ('stock_movements','stock_transfer_linked_movement_immutable','stock_transfer_guard_linked_movement()',27,false,NULL,ARRAY[]::text[]),
   ('stock_batches','stock_transfer_linked_batch_identity','stock_transfer_guard_linked_batch()',19,false,NULL,ARRAY['id','facility_id','item_id','location_id','batch_number','expires_on','received_unit']),
   ('stock_transfer_dispatch_allocations','stock_transfer_dispatch_validate','stock_transfer_validate_dispatch()',4,false,'new_lots',ARRAY[]::text[]),
   ('stock_transfer_receipt_allocations','stock_transfer_receipt_validate','stock_transfer_validate_receipt()',4,false,'new_lots',ARRAY[]::text[]),
   ('stock_transfer_commands','stock_transfer_command_validate','stock_transfer_validate_command()',7,false,NULL,ARRAY[]::text[]),
   ('stock_transfer_commands','stock_transfer_command_applied','stock_transfer_assert_command_applied()',5,true,NULL,ARRAY[]::text[]),
   ('stock_transfers','stock_transfer_status_governed','stock_transfer_guard_status()',23,false,NULL,ARRAY[]::text[])),
keys(relation,kind,source,target,target_columns,deferred) AS (VALUES
   ('stock_transfer_commands','p',ARRAY['facility_id','client_request_id'],NULL,NULL,false),
   ('stock_transfer_commands','u',ARRAY['transfer_id','status'],NULL,NULL,false),
   ('stock_transfer_commands','f',ARRAY['facility_id'],'facilities',ARRAY['id'],false),
   ('stock_transfer_commands','f',ARRAY['transfer_id'],'stock_transfers',ARRAY['id'],false),
   ('stock_transfer_commands','f',ARRAY['actor_user_id'],'users',ARRAY['id'],false),
   ('stock_transfer_dispatch_allocations','p',ARRAY['transfer_id','allocation_no'],NULL,NULL,false),
   ('stock_transfer_dispatch_allocations','u',ARRAY['transfer_id','source_batch_id'],NULL,NULL,false),
   ('stock_transfer_dispatch_allocations','u',ARRAY['out_movement_id'],NULL,NULL,false),
   ('stock_transfer_dispatch_allocations','f',ARRAY['source_batch_id'],'stock_batches',ARRAY['id'],false),
   ('stock_transfer_dispatch_allocations','f',ARRAY['out_movement_id'],'stock_movements',ARRAY['id'],false),
   ('stock_transfer_dispatch_allocations','f',ARRAY['transfer_id','command_status'],'stock_transfer_commands',ARRAY['transfer_id','status'],true),
   ('stock_transfer_receipt_allocations','p',ARRAY['transfer_id','allocation_no'],NULL,NULL,false),
   ('stock_transfer_receipt_allocations','u',ARRAY['destination_batch_id'],NULL,NULL,false),
   ('stock_transfer_receipt_allocations','u',ARRAY['in_movement_id'],NULL,NULL,false),
   ('stock_transfer_receipt_allocations','f',ARRAY['destination_batch_id'],'stock_batches',ARRAY['id'],false),
   ('stock_transfer_receipt_allocations','f',ARRAY['in_movement_id'],'stock_movements',ARRAY['id'],false),
   ('stock_transfer_receipt_allocations','f',ARRAY['transfer_id','allocation_no'],'stock_transfer_dispatch_allocations',ARRAY['transfer_id','allocation_no'],false),
   ('stock_transfer_receipt_allocations','f',ARRAY['transfer_id','command_status'],'stock_transfer_commands',ARRAY['transfer_id','status'],true))
SELECT EXISTS(SELECT 1 FROM tables t WHERE to_regclass('public.'||t.name) IS NOT NULL)
    OR EXISTS(SELECT 1 FROM functions f WHERE to_regprocedure('public.'||f.signature) IS NOT NULL)
    OR EXISTS(SELECT 1 FROM pg_trigger g JOIN triggers t ON g.tgname=t.name AND g.tgrelid=to_regclass('public.'||t.relation))
    OR to_regclass('public.stock_transfer_dispatch_source_batch_idx') IS NOT NULL,
NOT EXISTS(SELECT 1 FROM tables t WHERE NOT EXISTS(
    SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.'||t.name) AND c.relkind='r' AND c.relpersistence='p'
    AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=t.columns))
AND NOT EXISTS(SELECT 1 FROM columns c WHERE NOT EXISTS(
    SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid=to_regclass('public.'||c.relation) AND a.attname=c.name AND a.atttypid=c.type
    AND a.atttypmod=-1 AND a.attnotnull=c.required AND NOT a.attisdropped AND a.attidentity=''
    AND ((c.generated='' AND a.attgenerated='' AND d.oid IS NULL)
      OR (c.generated<>'' AND a.attgenerated='s' AND pg_get_expr(d.adbin,d.adrelid)=c.generated))))
AND NOT EXISTS(SELECT 1 FROM functions f WHERE NOT EXISTS(
    SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.'||f.signature) AND p.prorettype=f.result AND l.lanname=f.language
    AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL
    AND p.proparallel='u' AND p.provolatile::text=f.volatility AND p.pronargdefaults=0))
AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger g WHERE g.tgrelid=to_regclass('public.'||t.relation)
    AND g.tgname=t.name AND g.tgtype=t.kind AND g.tgfoid=to_regprocedure('public.'||t.function)
    AND g.tgenabled IN('O','A') AND NOT g.tgisinternal AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
    AND (g.tgconstraint<>0)=t.deferred AND g.tgargs=decode('','hex') AND g.tgqual IS NULL
    AND g.tgoldtable IS NULL AND g.tgnewtable::text IS NOT DISTINCT FROM t.new_table
    AND ARRAY(SELECT a.attname::text FROM unnest(g.tgattr) WITH ORDINALITY k(num,ord)
      JOIN pg_attribute a ON a.attrelid=g.tgrelid AND a.attnum=k.num ORDER BY k.ord)=t.updated_columns))
AND NOT EXISTS(SELECT 1 FROM keys k WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint p WHERE p.conrelid=to_regclass('public.'||k.relation)
    AND p.contype::text=k.kind AND p.convalidated AND p.condeferrable=k.deferred AND p.condeferred=k.deferred
    AND ARRAY(SELECT a.attname::text FROM unnest(p.conkey) WITH ORDINALITY c(num,ord)
      JOIN pg_attribute a ON a.attrelid=p.conrelid AND a.attnum=c.num ORDER BY c.ord)=k.source
    AND (k.target IS NULL OR (
        p.confrelid=to_regclass('public.'||k.target) AND p.confdeltype='r' AND p.confupdtype='a' AND p.confmatchtype='s'
        AND ARRAY(SELECT a.attname::text FROM unnest(p.confkey) WITH ORDINALITY c(num,ord)
           JOIN pg_attribute a ON a.attrelid=p.confrelid AND a.attnum=c.num ORDER BY c.ord)=k.target_columns))))
AND EXISTS(SELECT 1 FROM pg_constraint p WHERE p.conrelid=to_regclass('public.stock_transfer_commands')
    AND p.conname='stock_transfer_command_transition' AND p.contype='c' AND p.convalidated AND NOT p.connoinherit
    AND pg_get_expr(p.conbin,p.conrelid)='stock_transfer_transition_valid(action, expected_status, status)')
AND EXISTS(SELECT 1 FROM pg_constraint p WHERE p.conrelid=to_regclass('public.stock_transfer_dispatch_allocations')
    AND p.conname='stock_transfer_allocation_bound' AND p.contype='c' AND p.convalidated AND NOT p.connoinherit
    AND pg_get_expr(p.conbin,p.conrelid)='stock_transfer_allocation_no_valid(allocation_no)')
AND EXISTS(SELECT 1 FROM pg_index i WHERE i.indexrelid=to_regclass('public.stock_transfer_dispatch_source_batch_idx')
    AND i.indrelid=to_regclass('public.stock_transfer_dispatch_allocations') AND NOT i.indisunique
    AND i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indexprs IS NULL
    AND i.indnkeyatts=1 AND i.indnatts=1 AND i.indkey[0]=(SELECT attnum FROM pg_attribute
      WHERE attrelid=i.indrelid AND attname='source_batch_id'))
"#,
    )
    .fetch_one(&mut **tx)
    .await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    let bodies = if any && complete {
        exact_function_bodies(tx).await?
    } else {
        false
    };
    match (applied, any, complete && bodies) {
        (None, false, false) => Ok(previous),
        (Some((true, checksum)), true, true)
            if previous == LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH
                && committed_checksum(STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH, &checksum) =>
        {
            Ok(STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_function_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let sql = include_str!("../../../../migrations/202612100036_stock_transfer_custody.sql");
    let expected: std::collections::BTreeMap<_, _> = sql
        .split("CREATE FUNCTION ")
        .skip(1)
        .map(|part| {
            (
                part.split('(').next().expect("migration function name"),
                part.split("$$").nth(1).expect("migration function body"),
            )
        })
        .collect();
    let actual: Vec<(String, String)> = sqlx::query_as(
        "SELECT proname::text,prosrc FROM pg_proc
         WHERE pronamespace='public'::regnamespace AND proname::text=ANY($1)",
    )
    .bind(expected.keys().copied().collect::<Vec<_>>())
    .fetch_all(&mut **tx)
    .await?;
    Ok(actual.len() == expected.len()
        && actual.into_iter().all(|(name, body)| {
            expected
                .get(name.as_str())
                .is_some_and(|expected| *expected == body)
        }))
}
