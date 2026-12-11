//! Match the exact 055 custody layout before admitting a runtime that can use it.
use super::{committed_checksum, STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH};
use sqlx::{Postgres, Transaction};

// 054 is the immediate predecessor, even when no service-price data exists.
const PREDECESSOR: i64 = 202612100054;

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let (present, complete): (bool, bool) = sqlx::query_as(
        r#"
WITH tables(name,num_columns) AS (VALUES
    ('stock_transfer_exceptions',8),
    ('stock_transfer_exception_lots',5),
    ('stock_transfer_return_releases',7),
    ('stock_transfer_return_lots',6)),
columns(relation,name,kind) AS (VALUES
    ('stock_transfer_exceptions','transfer_id','uuid'::regtype),
    ('stock_transfer_exceptions','facility_id','uuid'::regtype),
    ('stock_transfer_exceptions','client_request_id','uuid'::regtype),
    ('stock_transfer_exceptions','actor_user_id','uuid'::regtype),
    ('stock_transfer_exceptions','reason','text'::regtype),
    ('stock_transfer_exceptions','command','jsonb'::regtype),
    ('stock_transfer_exceptions','receipt','jsonb'::regtype),
    ('stock_transfer_exceptions','recorded_at','timestamptz'::regtype),
    ('stock_transfer_exception_lots','transfer_id','uuid'::regtype),
    ('stock_transfer_exception_lots','allocation_no','int2'::regtype),
    ('stock_transfer_exception_lots','isolated_at_source','int8'::regtype),
    ('stock_transfer_exception_lots','isolated_at_destination','int8'::regtype),
    ('stock_transfer_exception_lots','unlocated','int8'::regtype),
    ('stock_transfer_return_releases','facility_id','uuid'::regtype),
    ('stock_transfer_return_releases','client_request_id','uuid'::regtype),
    ('stock_transfer_return_releases','transfer_id','uuid'::regtype),
    ('stock_transfer_return_releases','actor_user_id','uuid'::regtype),
    ('stock_transfer_return_releases','command','jsonb'::regtype),
    ('stock_transfer_return_releases','receipt','jsonb'::regtype),
    ('stock_transfer_return_releases','recorded_at','timestamptz'::regtype),
    ('stock_transfer_return_lots','transfer_id','uuid'::regtype),
    ('stock_transfer_return_lots','allocation_no','int2'::regtype),
    ('stock_transfer_return_lots','facility_id','uuid'::regtype),
    ('stock_transfer_return_lots','client_request_id','uuid'::regtype),
    ('stock_transfer_return_lots','batch_id','uuid'::regtype),
    ('stock_transfer_return_lots','movement_id','uuid'::regtype)),
functions(signature,result,volatility,language) AS (VALUES
    ('stock_transfer_exception_reason_valid(text)','bool'::regtype,'i','sql'),
    ('stock_transfer_exception_quantity_valid(bigint)','bool'::regtype,'i','sql'),
    ('stock_transfer_exception_close_guard()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_exception_complete_guard()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_exception_block_normal_receipt()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_return_header_guard()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_return_lots_guard()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_return_complete_guard()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_return_movement_immutable()','trigger'::regtype,'v','plpgsql'),
    ('stock_transfer_return_batch_immutable()','trigger'::regtype,'v','plpgsql')),
specified_triggers(relation,name,function,kind,deferred,new_table,updated_columns) AS (VALUES
    ('stock_transfer_exceptions','stock_transfer_exception_close','stock_transfer_exception_close_guard()',7,false,NULL,ARRAY[]::text[]),
    ('stock_transfer_exceptions','stock_transfer_exception_complete','stock_transfer_exception_complete_guard()',5,true,NULL,ARRAY[]::text[]),
    ('stock_transfers','stock_transfer_exception_block_normal_receipt','stock_transfer_exception_block_normal_receipt()',19,false,NULL,ARRAY['status']),
    ('stock_transfer_return_releases','stock_transfer_return_header_guard','stock_transfer_return_header_guard()',7,false,NULL,ARRAY[]::text[]),
    ('stock_transfer_return_lots','stock_transfer_return_lots_guard','stock_transfer_return_lots_guard()',4,false,'new_lots',ARRAY[]::text[]),
    ('stock_transfer_return_releases','stock_transfer_return_complete','stock_transfer_return_complete_guard()',5,true,NULL,ARRAY[]::text[]),
    ('stock_movements','stock_transfer_return_movement_immutable','stock_transfer_return_movement_immutable()',27,false,NULL,ARRAY[]::text[]),
    ('stock_batches','stock_transfer_return_batch_immutable','stock_transfer_return_batch_immutable()',19,false,NULL,
        ARRAY['id','facility_id','item_id','location_id','batch_number','expires_on','received_unit'])),
triggers AS (
    SELECT * FROM specified_triggers
    UNION ALL
    SELECT t.name, x.name, 'stock_transfer_evidence_immutable()', x.kind, false, NULL, ARRAY[]::text[]
    FROM tables t CROSS JOIN (VALUES ('transfer_exception_immutable',27),('transfer_exception_no_truncate',34)) x(name,kind)
),
keys(relation,kind,source,target,target_columns) AS (VALUES
    ('stock_transfer_exceptions','p',ARRAY['transfer_id'],NULL,NULL),
    ('stock_transfer_exceptions','u',ARRAY['facility_id','client_request_id'],NULL,NULL),
    ('stock_transfer_exceptions','f',ARRAY['transfer_id'],'stock_transfers',ARRAY['id']),
    ('stock_transfer_exceptions','f',ARRAY['facility_id'],'facilities',ARRAY['id']),
    ('stock_transfer_exceptions','f',ARRAY['actor_user_id'],'users',ARRAY['id']),
    ('stock_transfer_exception_lots','p',ARRAY['transfer_id','allocation_no'],NULL,NULL),
    ('stock_transfer_exception_lots','f',ARRAY['transfer_id'],'stock_transfer_exceptions',ARRAY['transfer_id']),
    ('stock_transfer_exception_lots','f',ARRAY['transfer_id','allocation_no'],'stock_transfer_dispatch_allocations',ARRAY['transfer_id','allocation_no']),
    ('stock_transfer_return_releases','p',ARRAY['facility_id','client_request_id'],NULL,NULL),
    ('stock_transfer_return_releases','u',ARRAY['transfer_id','facility_id','client_request_id'],NULL,NULL),
    ('stock_transfer_return_releases','f',ARRAY['facility_id'],'facilities',ARRAY['id']),
    ('stock_transfer_return_releases','f',ARRAY['transfer_id'],'stock_transfer_exceptions',ARRAY['transfer_id']),
    ('stock_transfer_return_releases','f',ARRAY['actor_user_id'],'users',ARRAY['id']),
    ('stock_transfer_return_lots','p',ARRAY['transfer_id','allocation_no'],NULL,NULL),
    ('stock_transfer_return_lots','u',ARRAY['batch_id'],NULL,NULL),
    ('stock_transfer_return_lots','u',ARRAY['movement_id'],NULL,NULL),
    ('stock_transfer_return_lots','f',ARRAY['batch_id'],'stock_batches',ARRAY['id']),
    ('stock_transfer_return_lots','f',ARRAY['movement_id'],'stock_movements',ARRAY['id']),
    ('stock_transfer_return_lots','f',ARRAY['transfer_id','allocation_no'],'stock_transfer_exception_lots',ARRAY['transfer_id','allocation_no']),
    ('stock_transfer_return_lots','f',ARRAY['transfer_id','facility_id','client_request_id'],'stock_transfer_return_releases',ARRAY['transfer_id','facility_id','client_request_id'])),
checks(relation,name,expression) AS (VALUES
    ('stock_transfer_exceptions','stock_transfer_exception_reason','stock_transfer_exception_reason_valid(reason)'),
    ('stock_transfer_exception_lots','stock_transfer_exception_quantity_source','stock_transfer_exception_quantity_valid(isolated_at_source)'),
    ('stock_transfer_exception_lots','stock_transfer_exception_quantity_destination','stock_transfer_exception_quantity_valid(isolated_at_destination)'),
    ('stock_transfer_exception_lots','stock_transfer_exception_quantity_unlocated','stock_transfer_exception_quantity_valid(unlocated)'))
SELECT EXISTS(SELECT 1 FROM tables t WHERE to_regclass('public.'||t.name) IS NOT NULL)
    OR EXISTS(SELECT 1 FROM pg_proc p JOIN functions f ON p.proname::text=split_part(f.signature,'(',1)
              WHERE p.pronamespace='public'::regnamespace)
    OR EXISTS(SELECT 1 FROM pg_trigger g JOIN triggers t ON g.tgname=t.name
              JOIN pg_class c ON c.oid=g.tgrelid WHERE c.relnamespace='public'::regnamespace),
NOT EXISTS(SELECT 1 FROM tables t WHERE NOT EXISTS(
    SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.'||t.name)
    AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
    AND NOT c.relispartition AND NOT EXISTS(SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid)
    AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=t.num_columns
    AND NOT EXISTS(SELECT 1 FROM pg_trigger g WHERE g.tgrelid=c.oid AND NOT g.tgisinternal
        AND NOT EXISTS(SELECT 1 FROM triggers x WHERE x.relation=t.name AND x.name=g.tgname))))
AND NOT EXISTS(SELECT 1 FROM columns c WHERE NOT EXISTS(
    SELECT 1 FROM pg_attribute a JOIN pg_type k ON k.oid=a.atttypid
    WHERE a.attrelid=to_regclass('public.'||c.relation) AND a.attname=c.name AND a.atttypid=c.kind
    AND a.atttypmod=-1 AND a.attnotnull AND NOT a.attisdropped
    AND a.attgenerated='' AND a.attidentity='' AND a.attcollation=k.typcollation AND NOT a.atthasdef))
AND NOT EXISTS(SELECT 1 FROM functions f WHERE NOT EXISTS(
    SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.'||f.signature) AND p.prorettype=f.result AND l.lanname=f.language
    AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset
    AND p.proconfig IS NULL AND p.proparallel='u' AND p.provolatile::text=f.volatility AND p.pronargdefaults=0))
AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger g WHERE g.tgrelid=to_regclass('public.'||t.relation)
    AND g.tgname=t.name AND g.tgtype=t.kind AND g.tgfoid=to_regprocedure('public.'||t.function)
    AND g.tgenabled IN('O','A') AND NOT g.tgisinternal AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
    AND (g.tgconstraint<>0)=t.deferred AND g.tgargs=decode('','hex') AND g.tgqual IS NULL
    AND g.tgoldtable IS NULL AND g.tgnewtable::text IS NOT DISTINCT FROM t.new_table
    AND ARRAY(SELECT a.attname::text FROM unnest(g.tgattr) WITH ORDINALITY n(num,ord)
        JOIN pg_attribute a ON a.attrelid=g.tgrelid AND a.attnum=n.num ORDER BY n.ord)=t.updated_columns))
AND NOT EXISTS(SELECT 1 FROM keys k WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint p WHERE p.conrelid=to_regclass('public.'||k.relation)
    AND p.contype::text=k.kind AND p.convalidated AND p.conislocal AND p.coninhcount=0
    AND NOT p.condeferrable AND NOT p.condeferred
    AND ARRAY(SELECT a.attname::text FROM unnest(p.conkey) WITH ORDINALITY n(num,ord)
        JOIN pg_attribute a ON a.attrelid=p.conrelid AND a.attnum=n.num ORDER BY n.ord)=k.source
    AND (
        (k.target IS NULL AND EXISTS (
            SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am m ON m.oid=c.relam
            WHERE i.indexrelid=p.conindid AND i.indrelid=p.conrelid AND m.amname='btree'
            AND i.indisunique AND i.indisprimary=(k.kind='p') AND i.indimmediate
            AND i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indexprs IS NULL
            AND i.indnkeyatts=cardinality(k.source) AND i.indnatts=cardinality(k.source)
            AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY n(num,ord)
                JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=n.num ORDER BY n.ord)=k.source
            AND NOT EXISTS(SELECT 1 FROM unnest(i.indoption) opt WHERE opt<>0)
            AND NOT EXISTS(SELECT 1 FROM unnest(i.indclass) op LEFT JOIN pg_opclass cl ON cl.oid=op
                           WHERE cl.opcdefault IS DISTINCT FROM true)))
        OR
        (k.target IS NOT NULL AND p.confrelid=to_regclass('public.'||k.target)
         AND p.confdeltype='r' AND p.confupdtype='a' AND p.confmatchtype='s'
         AND ARRAY(SELECT a.attname::text FROM unnest(p.confkey) WITH ORDINALITY n(num,ord)
             JOIN pg_attribute a ON a.attrelid=p.confrelid AND a.attnum=n.num ORDER BY n.ord)=k.target_columns
         AND (SELECT count(*) FROM pg_trigger g WHERE g.tgconstraint=p.oid AND g.tgisinternal
              AND g.tgenabled IN('O','A'))=4))))
AND NOT EXISTS(SELECT 1 FROM checks k WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint p WHERE p.conrelid=to_regclass('public.'||k.relation)
    AND p.conname=k.name AND p.contype='c' AND p.convalidated AND NOT p.connoinherit
    AND pg_get_expr(p.conbin,p.conrelid)=k.expression))
"#,
    )
    .fetch_one(&mut **tx)
    .await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    match (applied, present, complete) {
        (None, false, false) => Ok(predecessor),
        (Some((true, checksum)), true, true)
            if predecessor == PREDECESSOR
                && committed_checksum(STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH, &checksum)
                && exact_function_bodies(tx).await? =>
        {
            Ok(STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_function_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let sql = include_str!("../../../../migrations/202612100055_stock_transfer_exceptions.sql");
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
