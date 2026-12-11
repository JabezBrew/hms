//! Check the partial-delivery layout before admitting a procurement writer.
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100068_inventory_partial_purchase_deliveries.sql");
const ORIGINAL: &str =
    include_str!("../../../../migrations/202612100051_inventory_procurement_receiving.sql");
const FUNCTIONS: [&str; 12] = [
    "inventory_procurement_receipt_transition_guard",
    "inventory_procurement_requisition_transition_guard",
    "inventory_procurement_open_receipt_write_guard",
    "inventory_procurement_balance_write_guard",
    "inventory_procurement_accept_posting",
    "inventory_procurement_check_delivery_state",
    "inventory_procurement_check_posted_command",
    "inventory_procurement_check_posting_accepted",
    "inventory_procurement_posted_movement_guard",
    "inventory_procurement_posted_batch_guard",
    "inventory_procurement_order_line_insert_guard",
    "inventory_procurement_movement_has_posting",
];

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let (present, complete): (bool, bool) = sqlx::query_as(LAYOUT).fetch_one(&mut **tx).await?;
    let functions: Vec<(String, String)> = sqlx::query_as(
        "SELECT p.proname::text,p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
         WHERE p.pronamespace='public'::regnamespace AND p.pronargs=0 AND p.prokind='f'
           AND p.prorettype='trigger'::regtype AND l.lanname='plpgsql' AND p.provolatile='v'
           AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.proparallel='u'
           AND p.proconfig IS NULL AND (p.proname::text=ANY($1) OR p.proname='inventory_procurement_append_only')",
    )
    .bind(FUNCTIONS)
    .fetch_all(&mut **tx)
    .await?;
    let functions_match = functions.len() == FUNCTIONS.len() + 1
        && functions.iter().all(|(name, body)| {
            let source = if name == "inventory_procurement_append_only" {
                ORIGINAL
            } else {
                MIGRATION
            };
            source
                .split_once(&format!("CREATE FUNCTION {name}("))
                .and_then(|(_, definition)| definition.split("$$").nth(1))
                == Some(body.as_str())
        });
    Ok((present, complete && functions_match))
}

const LAYOUT: &str = r#"
WITH objects AS (
    SELECT to_regclass('public.inventory_procurement_delivery_progress') AS progress,
           to_regclass('public.inventory_procurement_receipts') AS receipt,
           to_regclass('public.inventory_procurement_receipt_lots') AS lot,
           to_regclass('public.inventory_purchase_requisition_lines') AS line,
           to_regclass('public.inventory_procurement_active_receipt_idx') AS old_index,
           to_regclass('public.inventory_procurement_review_receipt_idx') AS review_index,
           to_regclass('public.inventory_procurement_receipt_status_idx') AS status_index,
           to_regclass('public.inventory_procurement_posted_stock') AS posted,
           to_regclass('public.inventory_procurement_commands') AS commands
), expected_columns(name, kind) AS (VALUES
    ('facility_id', 'uuid'::regtype),
    ('requisition_id', 'uuid'::regtype),
    ('item_id', 'uuid'::regtype),
    ('ordered_quantity', 'int8'::regtype),
    ('posted_quantity', 'int8'::regtype),
    ('last_receipt_id', 'uuid'::regtype),
    ('last_receipt_version', 'int4'::regtype)
), constraints AS (
    SELECT c.*,
           ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(num,ord)
             JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord) AS fields,
           ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(num,ord)
             JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord) AS target_fields
    FROM pg_constraint c, objects o
    WHERE c.conrelid IN (o.progress,o.receipt,o.lot,o.posted) AND c.convalidated
), indexes AS (
    SELECT i.*, c.relam, pg_get_expr(i.indpred,i.indrelid) AS predicate,
           ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true)
             FROM generate_series(1,i.indnkeyatts::integer) k) AS fields
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid, objects o
    WHERE i.indexrelid IN (o.review_index,o.status_index)
      AND i.indrelid=o.receipt AND i.indisvalid AND i.indisready AND i.indislive
      AND i.indexprs IS NULL AND i.indnkeyatts=i.indnatts
), expected_triggers(relation,trg,handler,bits,deferred,fields,prior) AS (VALUES
    ('inventory_procurement_receipts','inventory_procurement_receipt_transition','inventory_procurement_receipt_transition_guard',31,false,ARRAY[]::text[],false),
    ('inventory_purchase_requisitions','inventory_procurement_requisition_transition','inventory_procurement_requisition_transition_guard',31,false,ARRAY[]::text[],false),
    ('inventory_procurement_receipt_lots','inventory_procurement_open_lot_write','inventory_procurement_open_receipt_write_guard',7,false,ARRAY[]::text[],false),
    ('inventory_procurement_posted_stock','inventory_procurement_open_posting_write','inventory_procurement_open_receipt_write_guard',7,false,ARRAY[]::text[],false),
    ('inventory_procurement_delivery_progress','inventory_procurement_balance_rows','inventory_procurement_balance_write_guard',31,false,ARRAY[]::text[],false),
    ('inventory_procurement_delivery_progress','inventory_procurement_balance_no_truncate','inventory_procurement_balance_write_guard',34,false,ARRAY[]::text[],false),
    ('inventory_procurement_receipts','inventory_procurement_posting_credit','inventory_procurement_accept_posting',17,false,ARRAY['status'],false),
    ('inventory_purchase_requisitions','inventory_procurement_requisition_deliveries','inventory_procurement_check_delivery_state',21,true,ARRAY[]::text[],false),
    ('inventory_procurement_receipts','inventory_procurement_receipt_deliveries','inventory_procurement_check_delivery_state',21,true,ARRAY[]::text[],false),
    ('inventory_procurement_receipts','inventory_procurement_posting_command','inventory_procurement_check_posted_command',17,true,ARRAY[]::text[],false),
    ('inventory_procurement_posted_stock','inventory_procurement_posting_accepted','inventory_procurement_check_posting_accepted',5,true,ARRAY[]::text[],false),
    ('stock_movements','inventory_procurement_posted_movement','inventory_procurement_posted_movement_guard',27,false,ARRAY[]::text[],false),
    ('stock_batches','inventory_procurement_posted_batch','inventory_procurement_posted_batch_guard',19,false,
        ARRAY['id','facility_id','item_id','location_id','batch_number','expires_on','received_unit','received_at'],false),
    ('inventory_purchase_requisition_lines','inventory_procurement_order_line_insert','inventory_procurement_order_line_insert_guard',7,false,ARRAY[]::text[],false),
    ('stock_movements','inventory_procurement_movement_posting','inventory_procurement_movement_has_posting',5,true,ARRAY[]::text[],false),
    ('inventory_purchase_requisition_lines','inventory_procurement_requisition_lines_append_only','inventory_procurement_append_only',58,false,ARRAY[]::text[],true),
    ('inventory_procurement_orders','inventory_procurement_orders_append_only','inventory_procurement_append_only',58,false,ARRAY[]::text[],true),
    ('inventory_procurement_receipt_lots','inventory_procurement_lots_append_only','inventory_procurement_append_only',58,false,ARRAY[]::text[],true),
    ('inventory_procurement_posted_stock','inventory_procurement_postings_append_only','inventory_procurement_append_only',58,false,ARRAY[]::text[],true),
    ('inventory_procurement_commands','inventory_procurement_commands_append_only','inventory_procurement_append_only',58,false,ARRAY[]::text[],true)
)
SELECT o.progress IS NOT NULL OR o.review_index IS NOT NULL OR o.status_index IS NOT NULL
    OR (o.receipt IS NOT NULL AND o.old_index IS NULL)
    OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=o.receipt AND a.attname IN ('posted_version','posted_command_id')
      AND NOT a.attisdropped)
    OR EXISTS (
        SELECT 1 FROM pg_constraint c
        WHERE c.conrelid IN (o.receipt,o.lot,o.posted) AND c.conname IN (
            'inventory_procurement_receipt_posted_version','inventory_procurement_receipt_posting_order',
            'inventory_procurement_receipt_posting_command','inventory_procurement_receipt_posting_command_fk',
            'inventory_procurement_receipt_ordered_item','inventory_procurement_receipt_positive_quantity',
            'inventory_procurement_exact_posted_lot'
        ))
    OR EXISTS (SELECT 1 FROM expected_triggers e JOIN pg_trigger t ON t.tgname=e.trg WHERE NOT e.prior)
    OR EXISTS (SELECT 1 FROM expected_triggers e JOIN pg_proc p ON p.proname=e.handler
               WHERE NOT e.prior AND p.pronamespace='public'::regnamespace),
    o.old_index IS NULL
    AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=o.progress AND c.relkind='r' AND c.relpersistence='p')
    AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=o.progress AND a.attnum>0 AND NOT a.attisdropped)
        = (SELECT count(*) FROM expected_columns)
    AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=o.receipt AND a.attnum>0 AND NOT a.attisdropped)=9
    AND NOT EXISTS (SELECT 1 FROM expected_columns e WHERE NOT EXISTS (
      SELECT 1 FROM pg_attribute a WHERE a.attrelid=o.progress AND a.attname=e.name
        AND a.atttypid=e.kind AND a.attnotnull AND NOT a.attisdropped AND NOT a.atthasdef
        AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1))
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=o.receipt AND a.attname='posted_version'
      AND a.atttypid='int4'::regtype AND NOT a.attnotnull AND NOT a.attisdropped AND NOT a.atthasdef
      AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1)
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=o.receipt AND a.attname='posted_command_id'
      AND a.atttypid='uuid'::regtype AND NOT a.attnotnull AND NOT a.attisdropped AND NOT a.atthasdef
      AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1)
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.progress AND c.contype='p'
      AND NOT c.condeferrable AND c.fields=ARRAY['facility_id','requisition_id','item_id'])
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.progress AND c.contype='c'
      AND pg_get_expr(c.conbin,c.conrelid)='((posted_quantity >= 1) AND (posted_quantity <= ordered_quantity))')
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.progress AND c.contype='f' AND NOT c.condeferrable
      AND c.fields=ARRAY['facility_id','requisition_id','item_id','ordered_quantity']
      AND c.confrelid=o.line AND c.target_fields=ARRAY['facility_id','requisition_id','item_id','quantity']
      AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s')
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.posted AND c.contype='u'
      AND c.conname='inventory_procurement_exact_posted_lot' AND NOT c.condeferrable
      AND c.fields=ARRAY['facility_id','receipt_id','version','item_id'])
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.progress AND c.contype='f' AND NOT c.condeferrable
      AND c.fields=ARRAY['facility_id','last_receipt_id','last_receipt_version','item_id']
      AND c.confrelid=o.posted AND c.target_fields=ARRAY['facility_id','receipt_id','version','item_id']
      AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s')
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.receipt AND c.contype='u'
      AND NOT c.condeferrable AND c.fields=ARRAY['facility_id','requisition_id','posted_version'])
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.receipt AND c.contype='u'
      AND NOT c.condeferrable AND c.fields=ARRAY['facility_id','posted_command_id'])
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.receipt AND c.contype='f'
      AND c.condeferrable AND c.condeferred AND c.fields=ARRAY['facility_id','posted_command_id']
      AND c.confrelid=o.commands AND c.target_fields=ARRAY['facility_id','client_request_id']
      AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s')
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.receipt AND c.contype='c'
      AND pg_get_expr(c.conbin,c.conrelid)='(((status = ''accepted''::text) AND (posted_version IS NOT NULL) AND (posted_version > 0)) OR ((status <> ''accepted''::text) AND (posted_version IS NULL)))')
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.lot AND c.contype='f' AND NOT c.condeferrable
      AND c.fields=ARRAY['facility_id','requisition_id','item_id']
      AND c.confrelid=o.line AND c.target_fields=ARRAY['facility_id','requisition_id','item_id']
      AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s')
    AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=o.lot
      AND c.contype='f' AND c.confrelid=o.line AND cardinality(c.conkey)=4)
    AND EXISTS (SELECT 1 FROM constraints c WHERE c.conrelid=o.lot AND c.contype='c'
      AND pg_get_expr(c.conbin,c.conrelid)='((quantity_received >= 1) AND (quantity_received <= ''9007199254740991''::bigint))')
    AND EXISTS (SELECT 1 FROM indexes i JOIN pg_am am ON am.oid=i.relam
      WHERE i.indexrelid=o.review_index AND i.indisunique AND i.indimmediate
        AND am.amname='btree' AND i.fields=ARRAY['facility_id','requisition_id']
        AND i.predicate='(status = ''in_review''::text)')
    AND EXISTS (SELECT 1 FROM indexes i JOIN pg_am am ON am.oid=i.relam
      WHERE i.indexrelid=o.status_index AND NOT i.indisunique AND i.predicate IS NULL
        AND ARRAY(SELECT unnest(i.indoption))=ARRAY[0,0,0,3,3]::smallint[]
        AND am.amname='btree'
        AND i.fields=ARRAY['facility_id','requisition_id','status','posted_version','id'])
    AND NOT EXISTS (SELECT 1 FROM expected_triggers e WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.'||e.relation)
          AND t.tgname=e.trg AND t.tgfoid=to_regprocedure('public.'||e.handler||'()')
          AND t.tgtype=e.bits AND t.tgdeferrable=e.deferred AND t.tginitdeferred=e.deferred
          AND (t.tgconstraint<>0)=e.deferred AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
          AND CASE WHEN e.handler='inventory_procurement_movement_has_posting' THEN
              pg_get_triggerdef(t.oid,true) LIKE '%WHEN (new.movement_type = ''receipt''::text AND new.reason = ''procurement_receipt''::text) EXECUTE FUNCTION %'
            ELSE t.tgqual IS NULL END
          AND t.tgnargs=0 AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
          AND ARRAY(SELECT a.attname::text FROM unnest(t.tgattr) WITH ORDINALITY AS k(num,ord)
            JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.num ORDER BY k.ord)=e.fields
    ))
FROM objects o
"#;
