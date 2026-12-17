//! Epoch 043 retains exact ownership and immutable evidence in the database.
use super::{
    committed_checksum, CLINICAL_NOTE_TEMPLATE_GOVERNANCE_BREAKING_EPOCH,
    CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let password_witness = if history {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM public._sqlx_migrations WHERE version=$1 AND success)",
        )
        .bind(super::PASSWORD_WITNESS_BREAKING_EPOCH)
        .fetch_one(&mut **tx)
        .await?
    } else {
        false
    };
    let witness_column = if password_witness {
        "witness_verified_at"
    } else {
        "witness_passkey_verified_at"
    };
    let (any, complete): (bool, bool) = sqlx::query_as(
        r#"
WITH relations AS (
    SELECT to_regclass('public.controlled_stock_reconciliation_reviews') reviews,
           to_regclass('public.controlled_stock_reconciliation_receipts') receipts
),
columns(relation,name,kind) AS (VALUES
    ('reviews','facility_id','uuid'::regtype),
    ('reviews','id','uuid'::regtype),
    ('reviews','prepared_by_user_id','uuid'::regtype),
    ('reviews','witness_user_id','uuid'::regtype),
    ('reviews','original_entry_id','uuid'::regtype),
    ('reviews','reviewed_input','jsonb'::regtype),
    ('reviews','intent_digest','bytea'::regtype),
    ('reviews','prepared_authority','jsonb'::regtype),
    ('reviews','prepared_at','timestamptz'::regtype),
    ('reviews','expires_at','timestamptz'::regtype),
    ('receipts','facility_id','uuid'::regtype),
    ('receipts','id','uuid'::regtype),
    ('receipts','entry_id','uuid'::regtype),
    ('receipts','witness_user_id','uuid'::regtype),
    ('receipts',$1::text,'timestamptz'::regtype),
    ('receipts','approved_at','timestamptz'::regtype),
    ('receipts','quantity_delta','bigint'::regtype),
    ('receipts','balance_after','bigint'::regtype)
),
triggers(relation,name,function_name,kind,deferred) AS (VALUES
    ('reviews','controlled_stock_reconciliation_review_immutable','controlled_stock_reconciliation_immutable()',27,false),
    ('receipts','controlled_stock_reconciliation_receipt_immutable','controlled_stock_reconciliation_immutable()',27,false),
    ('reviews','controlled_stock_reconciliation_review_no_truncate','controlled_stock_reconciliation_immutable()',34,false),
    ('receipts','controlled_stock_reconciliation_receipt_no_truncate','controlled_stock_reconciliation_immutable()',34,false),
    ('controlled_substance_register','controlled_stock_reconciliation_preserve_entries','controlled_stock_reconciliation_protect_entries()',27,false),
    ('receipts','controlled_stock_reconciliation_receipt_matches_review','controlled_stock_reconciliation_validate_receipt()',7,false),
    ('controlled_substance_register','controlled_stock_reconciliation_entry_receipt','controlled_stock_reconciliation_require_receipt()',5,true)
),
constraints(relation,kind,keys,target,target_keys) AS (VALUES
    ('reviews','p',ARRAY['facility_id','id'],NULL::text,NULL::text[]),
    ('reviews','f',ARRAY['facility_id'],'facilities',ARRAY['id']),
    ('reviews','f',ARRAY['prepared_by_user_id'],'users',ARRAY['id']),
    ('reviews','f',ARRAY['witness_user_id'],'users',ARRAY['id']),
    ('reviews','f',ARRAY['original_entry_id'],'controlled_substance_register',ARRAY['id']),
    ('receipts','p',ARRAY['facility_id','id'],NULL,NULL),
    ('receipts','u',ARRAY['entry_id'],NULL,NULL),
    ('receipts','f',ARRAY['entry_id'],'controlled_substance_register',ARRAY['id']),
    ('receipts','f',ARRAY['witness_user_id'],'users',ARRAY['id']),
    ('receipts','f',ARRAY['facility_id','id'],'controlled_stock_reconciliation_reviews',ARRAY['facility_id','id'])
),
checks(relation,expression) AS (VALUES
    ('reviews','(jsonb_typeof(reviewed_input) = ''object''::text)'),
    ('reviews','(octet_length(intent_digest) = 32)'),
    ('reviews','(jsonb_typeof(prepared_authority) = ''object''::text)'),
    ('reviews','(prepared_by_user_id <> witness_user_id)'),
    ('reviews','(expires_at > prepared_at)'),
    ('receipts','(quantity_delta <> 0)'),
    ('receipts','(balance_after >= 0)'),
    ('receipts','(' || $1::text || ' <= approved_at)')
),
targets(relation,oid) AS (SELECT 'reviews',reviews FROM relations
    UNION ALL SELECT 'receipts',receipts FROM relations
    UNION ALL SELECT 'controlled_substance_register',to_regclass('public.controlled_substance_register')),
found AS (
    SELECT reviews IS NOT NULL OR receipts IS NOT NULL
           OR to_regclass('public.controlled_stock_reconciliation_reviews_origin_idx') IS NOT NULL
           OR to_regclass('public.controlled_stock_reconciliation_audit_idx') IS NOT NULL
           OR EXISTS (SELECT 1 FROM pg_proc
                      WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'controlled_stock_reconciliation%')
           OR EXISTS (SELECT 1 FROM pg_trigger g JOIN triggers t ON t.name = g.tgname)
           AS has_objects,
           reviews IS NOT NULL AND receipts IS NOT NULL
           AND (SELECT COUNT(*) FROM pg_class WHERE oid IN (reviews, receipts) AND relkind = 'r' AND relpersistence = 'p') = 2
           AND (SELECT COUNT(*) FROM pg_attribute WHERE attrelid IN (reviews, receipts) AND attnum > 0 AND NOT attisdropped) = 18
           AND NOT EXISTS (
               SELECT 1 FROM columns c JOIN targets s USING (relation)
               WHERE NOT EXISTS (
                   SELECT 1 FROM pg_attribute a WHERE a.attrelid = s.oid
                     AND a.attname = c.name AND a.atttypid = c.kind AND a.attnotnull
                     AND a.atttypmod = -1 AND NOT a.attisdropped
                     AND a.attgenerated = '' AND a.attidentity = ''
               )
           )
           AND NOT EXISTS (
               SELECT 1 FROM triggers t JOIN targets s USING (relation)
               WHERE NOT EXISTS (
                   SELECT 1 FROM pg_trigger g WHERE g.tgrelid = s.oid AND g.tgname = t.name
                     AND g.tgfoid = to_regprocedure('public.' || t.function_name)
                     AND g.tgtype = t.kind AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
                     AND g.tgdeferrable = t.deferred AND g.tginitdeferred = t.deferred
                     AND g.tgargs = decode('','hex') AND cardinality(g.tgattr::smallint[]) = 0
                     AND (CASE WHEN t.deferred THEN g.tgconstraint <> 0 AND
                         position('WHEN ((new.movement_type = ''reconciliation''::text))'
                             IN pg_get_triggerdef(g.oid)) > 0
                         ELSE g.tgconstraint = 0 AND g.tgqual IS NULL END)
               )
           )
           AND NOT EXISTS (
               SELECT 1 FROM constraints c JOIN targets s USING (relation)
               WHERE NOT EXISTS (
                   SELECT 1 FROM pg_constraint k WHERE k.conrelid = s.oid
                     AND k.contype::text = c.kind AND k.convalidated AND NOT k.condeferrable
                     AND ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY n(num,ord)
                         JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = n.num ORDER BY n.ord) = c.keys
                     AND (c.target IS NULL OR (k.confrelid = to_regclass('public.' || c.target)
                         AND k.confdeltype = 'r' AND k.confupdtype = 'a' AND k.confmatchtype = 's'
                         AND ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY n(num,ord)
                             JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = n.num ORDER BY n.ord) = c.target_keys))
               )
           )
           AND NOT EXISTS (
               SELECT 1 FROM checks c JOIN targets s USING (relation)
               WHERE NOT EXISTS (
                   SELECT 1 FROM pg_constraint k WHERE k.conrelid = s.oid AND k.contype = 'c'
                     AND k.convalidated AND NOT k.connoinherit
                     AND pg_get_expr(k.conbin,k.conrelid) = c.expression
               )
           )
           AND EXISTS (
               SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
               WHERE i.indexrelid = to_regclass('public.controlled_stock_reconciliation_reviews_origin_idx')
                 AND i.indrelid = reviews AND a.attname = 'original_entry_id'
                 AND i.indnatts = 1 AND i.indnkeyatts = 1 AND i.indisvalid AND i.indisready
                 AND i.indislive AND NOT i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
           )
           AND EXISTS (
               SELECT 1 FROM pg_index i
               WHERE i.indexrelid = to_regclass('public.controlled_stock_reconciliation_audit_idx')
                  AND i.indrelid = to_regclass('public.audit_events')
                 AND i.indnatts = 2 AND i.indnkeyatts = 2 AND i.indisvalid AND i.indisready
                 AND i.indislive AND NOT i.indisunique AND i.indexprs IS NULL
                 AND pg_get_expr(i.indpred,i.indrelid) = '(resource_type = ''controlled_stock_reconciliation''::text)'
                 AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY n(num,ord)
                     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = n.num ORDER BY n.ord) = ARRAY['facility_id','resource_id']
           ) AS complete
    FROM relations
)
SELECT has_objects, complete FROM found
"#,
    )
    .bind(witness_column)
    .fetch_one(&mut **tx)
    .await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success, checksum FROM public._sqlx_migrations WHERE version = $1")
            .bind(CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    match (applied, any, complete) {
        (None, false, false) => Ok(predecessor),
        (Some((true, checksum)), true, true)
            if predecessor == CLINICAL_NOTE_TEMPLATE_GOVERNANCE_BREAKING_EPOCH
                && committed_checksum(
                    CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH,
                    &checksum,
                )
                && exact_bodies(tx, password_witness).await? =>
        {
            Ok(CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_bodies(
    tx: &mut Transaction<'_, Postgres>,
    password_witness: bool,
) -> anyhow::Result<bool> {
    let mut expected: std::collections::BTreeMap<_, _> =
        include_str!("../../../../migrations/202612100043_controlled_stock_reconciliation.sql")
            .split("CREATE FUNCTION ")
            .skip(1)
            .map(|definition| {
                let name = definition.split('(').next().unwrap();
                let body = definition.split("$$").nth(1).unwrap();
                (name, body)
            })
            .collect();
    if password_witness {
        let migration =
            include_str!("../../../../migrations/202612170081_reconciliation_witness.sql");
        expected.insert(
            "controlled_stock_reconciliation_validate_receipt",
            migration.split("$$").nth(1).unwrap(),
        );
    }
    let actual: Vec<(String, String)> = sqlx::query_as(
        "SELECT p.proname::text, p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
         WHERE p.pronamespace = 'public'::regnamespace AND p.proname::text = ANY($1)
           AND p.prorettype = 'trigger'::regtype AND p.pronargs = 0 AND l.lanname = 'plpgsql'
           AND p.prokind = 'f' AND p.provolatile = 'v' AND p.proparallel = 'u'
           AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL",
    )
    .bind(expected.keys().copied().collect::<Vec<_>>())
    .fetch_all(&mut **tx)
    .await?;
    Ok(actual.len() == expected.len()
        && actual
            .into_iter()
            .all(|(name, body)| expected.get(name.as_str()) == Some(&body.as_str())))
}
