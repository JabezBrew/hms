use sqlx::{Postgres, Transaction};

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    Ok(sqlx::query_as(LAYOUT).fetch_one(&mut **tx).await?)
}

const LAYOUT: &str = r#"
WITH policy AS (
    SELECT to_regclass('public.chronicle_access_policies') AS id
), fields AS (
    SELECT a.attname, a.atttypid, pg_get_expr(d.adbin, d.adrelid) AS default_value
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = (SELECT id FROM policy)
      AND a.attnotnull AND NOT a.attisdropped AND a.attgenerated = ''
), guards AS (
    SELECT contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = (SELECT id FROM policy) AND convalidated
)
SELECT id IS NOT NULL,
    EXISTS (SELECT FROM fields WHERE attname = 'facility_id' AND atttypid = 'uuid'::regtype)
    AND EXISTS (SELECT FROM fields WHERE attname = 'require_care_team'
                AND atttypid = 'boolean'::regtype AND default_value = 'true')
    AND EXISTS (SELECT FROM fields WHERE attname = 'version' AND atttypid = 'bigint'::regtype)
    AND EXISTS (SELECT FROM fields WHERE attname = 'updated_by_user_id' AND atttypid = 'uuid'::regtype)
    AND EXISTS (SELECT FROM fields WHERE attname = 'updated_at'
                AND atttypid = 'timestamptz'::regtype AND default_value = 'clock_timestamp()')
    AND EXISTS (SELECT FROM guards WHERE contype = 'p' AND definition = 'PRIMARY KEY (facility_id)')
    AND EXISTS (SELECT FROM guards WHERE contype = 'c' AND definition = 'CHECK ((version > 0))')
    AND EXISTS (SELECT FROM guards WHERE contype = 'f'
                AND definition = 'FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT')
    AND EXISTS (SELECT FROM guards WHERE contype = 'f'
                AND definition = 'FOREIGN KEY (facility_id, updated_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT')
FROM policy
"#;
