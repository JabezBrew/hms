//! Check the versioned insurance records and reviewed command receipts.
use sqlx::{Postgres, Transaction};

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    Ok(sqlx::query_as(LAYOUT).fetch_one(&mut **tx).await?)
}

const LAYOUT: &str = r#"
WITH versioned(name, oid) AS (VALUES
    ('insurance_providers', to_regclass('public.insurance_providers')),
    ('insurance_plans', to_regclass('public.insurance_plans')),
    ('patient_insurances', to_regclass('public.patient_insurances'))
),
receipt AS (SELECT to_regclass('public.insurance_record_changes') AS oid),
receipt_columns(name, kind, required, default_value) AS (VALUES
    ('facility_id', 'uuid'::regtype, true, NULL::text),
    ('recorded_by_user_id', 'uuid'::regtype, true, NULL),
    ('client_request_id', 'uuid'::regtype, true, NULL),
    ('record_kind', 'text'::regtype, true, NULL),
    ('record_id', 'uuid'::regtype, true, NULL),
    ('patient_id', 'uuid'::regtype, false, NULL),
    ('reviewed_input', 'jsonb'::regtype, true, NULL),
    ('prior_record', 'jsonb'::regtype, false, NULL),
    ('result', 'jsonb'::regtype, true, NULL),
    ('recorded_at', 'timestamptz'::regtype, true, 'clock_timestamp()')
),
receipt_checks(expression) AS (VALUES
    ($expr$(record_kind = ANY (ARRAY['provider'::text, 'plan'::text, 'patient_policy'::text]))$expr$),
    ($expr$((record_kind = 'patient_policy'::text) = (patient_id IS NOT NULL))$expr$),
    ($expr$(jsonb_typeof(reviewed_input) = 'object'::text)$expr$),
    ($expr$((prior_record IS NULL) OR (jsonb_typeof(prior_record) = 'object'::text))$expr$),
    ($expr$(jsonb_typeof(result) = 'object'::text)$expr$)
),
receipt_references(fields, target, target_fields) AS (VALUES
    (ARRAY['facility_id'], to_regclass('public.facilities'), ARRAY['id']),
    (ARRAY['recorded_by_user_id'], to_regclass('public.users'), ARRAY['id']),
    (ARRAY['patient_id'], to_regclass('public.patients'), ARRAY['id'])
),
receipt_constraints AS MATERIALIZED (
    SELECT c.*,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY n(num, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = n.num
              ORDER BY n.ord) AS fields,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY n(num, ord)
              JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = n.num
              ORDER BY n.ord) AS target_fields
    FROM pg_constraint c JOIN receipt r ON r.oid = c.conrelid
    WHERE c.convalidated AND COALESCE((to_jsonb(c)->>'conenforced')::boolean, true)
      AND NOT c.condeferrable AND NOT c.condeferred
)
SELECT r.oid IS NOT NULL OR EXISTS (
    SELECT 1 FROM versioned v JOIN pg_attribute a ON a.attrelid = v.oid
    WHERE a.attname = 'version' AND a.attnum > 0 AND NOT a.attisdropped
),
EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = r.oid AND c.relkind = 'r' AND c.relpersistence = 'p')
AND NOT EXISTS (
    SELECT 1 FROM versioned v
    WHERE NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        JOIN pg_attrdef d ON (d.adrelid, d.adnum) = (a.attrelid, a.attnum)
        WHERE c.oid = v.oid AND c.relkind = 'r' AND c.relpersistence = 'p'
          AND a.attname = 'version' AND a.attnum > 0 AND NOT a.attisdropped
          AND a.atttypid = 'integer'::regtype AND a.atttypmod = -1 AND a.attnotnull
          AND a.attgenerated = '' AND a.attidentity = '' AND pg_get_expr(d.adbin, d.adrelid) = '1'
    ) OR NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        WHERE c.conrelid = v.oid AND c.conname = v.name || '_version_check'
          AND c.contype = 'c' AND c.convalidated AND NOT c.connoinherit
          AND COALESCE((to_jsonb(c)->>'conenforced')::boolean, true)
          AND pg_get_expr(c.conbin, c.conrelid) = '(version > 0)'
    )
)
AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped)
    = (SELECT count(*) FROM receipt_columns)
AND NOT EXISTS (
    SELECT 1 FROM receipt_columns e WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON (d.adrelid, d.adnum) = (a.attrelid, a.attnum)
        WHERE a.attrelid = r.oid AND a.attname = e.name AND a.attnum > 0 AND NOT a.attisdropped
          AND a.atttypid = e.kind AND a.atttypmod = -1 AND a.attnotnull = e.required
          AND a.attgenerated = '' AND a.attidentity = ''
          AND pg_get_expr(d.adbin, d.adrelid) IS NOT DISTINCT FROM e.default_value
    )
)
AND EXISTS (
    SELECT 1 FROM receipt_constraints c JOIN pg_index i ON i.indexrelid = c.conindid
    JOIN pg_class idx ON idx.oid = i.indexrelid JOIN pg_am am ON am.oid = idx.relam
    WHERE c.contype = 'p' AND c.fields = ARRAY['facility_id', 'recorded_by_user_id', 'client_request_id']
      AND i.indrelid = r.oid AND i.indisunique AND i.indisprimary AND i.indimmediate
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indnkeyatts = 3 AND i.indnatts = 3
      AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname = 'btree'
)
AND NOT EXISTS (
    SELECT 1 FROM receipt_references e WHERE NOT EXISTS (
        SELECT 1 FROM receipt_constraints c WHERE c.contype = 'f' AND c.fields = e.fields
          AND c.confrelid = e.target AND c.target_fields = e.target_fields
          AND c.confdeltype = 'r' AND c.confupdtype = 'a' AND c.confmatchtype = 's'
    )
)
AND NOT EXISTS (
    SELECT 1 FROM receipt_checks e WHERE NOT EXISTS (
        SELECT 1 FROM receipt_constraints c WHERE c.contype = 'c' AND NOT c.connoinherit
          AND pg_get_expr(c.conbin, c.conrelid) = e.expression
    )
)
FROM receipt r
"#;
