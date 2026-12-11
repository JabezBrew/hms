use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100069_billing_catalog_metadata.sql");
const GUARDS: [&str; 3] = [
    "billing_catalog_changes_immutable",
    "protect_billing_service_category",
    "retain_billing_service_category",
];

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let guards = GUARDS
        .iter()
        .map(|name| {
            MIGRATION
                .split_once(&format!("CREATE FUNCTION {name}()"))
                .and_then(|(_, definition)| definition.split("$$").nth(1))
                .ok_or_else(|| anyhow::anyhow!("Missing billing catalog guard definition"))
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    Ok(sqlx::query_as(
        r#"
WITH targets AS (
    SELECT to_regclass('public.service_catalog') AS service,
           to_regclass('public.billing_service_categories') AS category,
           to_regclass('public.billing_catalog_changes') AS receipt
),
required_functions(name, body) AS (SELECT * FROM unnest($1::text[], $2::text[])),
required_columns(relation, name, data_type, required, default_value) AS (
    SELECT service, 'category_id', 'uuid'::regtype, false, NULL::text FROM targets
    UNION ALL SELECT service, 'description', 'text'::regtype, false, NULL FROM targets
    UNION ALL SELECT service, 'catalog_version', 'int4'::regtype, true, '1' FROM targets
    UNION ALL SELECT service, 'catalog_updated_at', 'timestamptz'::regtype, false, NULL FROM targets
    UNION ALL SELECT category, f.* FROM targets CROSS JOIN (VALUES
        ('id','uuid'::regtype,true,NULL::text), ('facility_id','uuid'::regtype,true,NULL),
        ('name','text'::regtype,true,NULL), ('description','text'::regtype,false,NULL),
        ('active','bool'::regtype,true,NULL), ('version','int4'::regtype,true,'1'),
        ('created_at','timestamptz'::regtype,true,'clock_timestamp()'),
        ('updated_at','timestamptz'::regtype,true,'clock_timestamp()')
    ) f
    UNION ALL SELECT receipt, f.* FROM targets CROSS JOIN (VALUES
        ('facility_id','uuid'::regtype,true,NULL::text), ('actor_user_id','uuid'::regtype,true,NULL),
        ('client_request_id','uuid'::regtype,true,NULL), ('result','jsonb'::regtype,true,NULL)
    ) f
),
required_triggers(relation, name, handler, events, columns) AS (
    SELECT receipt,'billing_catalog_changes_immutable','billing_catalog_changes_immutable',27,ARRAY[]::text[] FROM targets
    UNION ALL SELECT receipt,'billing_catalog_changes_no_truncate','billing_catalog_changes_immutable',34,ARRAY[]::text[] FROM targets
    UNION ALL SELECT category,'protect_billing_service_category','protect_billing_service_category',27,ARRAY[]::text[] FROM targets
    UNION ALL SELECT category,'protect_billing_service_category_truncate','protect_billing_service_category',34,ARRAY[]::text[] FROM targets
    UNION ALL SELECT service,'retain_billing_service_category','retain_billing_service_category',23,
                     ARRAY['facility_id','category_id','active'] FROM targets
),
required_keys(relation, kind, columns, reference, ref_columns) AS (
    SELECT category, 'p', ARRAY['id'], NULL::regclass, NULL::text[] FROM targets
    UNION ALL SELECT category, 'u', ARRAY['facility_id','id'], NULL, NULL FROM targets
    UNION ALL SELECT category, 'f', ARRAY['facility_id'], to_regclass('public.facilities'), ARRAY['id'] FROM targets
    UNION ALL SELECT service, 'f', ARRAY['facility_id','category_id'], category, ARRAY['facility_id','id'] FROM targets
    UNION ALL SELECT receipt, 'p', ARRAY['facility_id','actor_user_id','client_request_id'], NULL, NULL FROM targets
    UNION ALL SELECT receipt, 'f', ARRAY['facility_id','actor_user_id'], to_regclass('public.users'), ARRAY['facility_id','id'] FROM targets
),
required_indexes(relation,name,columns,options,predicate) AS (
    SELECT category, 'billing_service_categories_page_idx', ARRAY['facility_id','created_at','id'],
        ARRAY[0,3,3]::smallint[], NULL::text FROM targets
    UNION ALL SELECT category, 'billing_service_categories_active_page_idx',
        ARRAY['facility_id','active','created_at','id'], ARRAY[0,0,3,3]::smallint[], NULL FROM targets
    UNION ALL SELECT service, 'billing_service_catalog_category_members_idx',
        ARRAY['facility_id','category_id','active'], ARRAY[0,0,0]::smallint[], '(category_id IS NOT NULL)' FROM targets
),
required_checks(relation, expression) AS (
    SELECT service, '(catalog_version > 0)' FROM targets
    UNION ALL SELECT service, '((length(description) >= 1) AND (length(description) <= 1000))' FROM targets
    UNION ALL SELECT category, '((length(name) >= 1) AND (length(name) <= 100))' FROM targets
    UNION ALL SELECT category, '((length(description) >= 1) AND (length(description) <= 1000))' FROM targets
    UNION ALL SELECT category, '(version > 0)' FROM targets
    UNION ALL SELECT receipt, $check$(client_request_id <> '00000000-0000-0000-0000-000000000000'::uuid)$check$ FROM targets
    UNION ALL SELECT receipt, $check$(jsonb_typeof(result) = 'object'::text)$check$ FROM targets
)
SELECT category IS NOT NULL OR receipt IS NOT NULL
    OR EXISTS (SELECT 1 FROM required_columns e JOIN pg_attribute a
              ON a.attrelid=e.relation AND a.attname=e.name WHERE e.relation=service AND NOT a.attisdropped)
    OR EXISTS (SELECT 1 FROM pg_proc p JOIN required_functions e ON e.name=p.proname
               WHERE p.pronamespace='public'::regnamespace)
    OR EXISTS (SELECT 1 FROM pg_trigger g JOIN required_triggers e ON e.name=g.tgname
               JOIN pg_class c ON c.oid=g.tgrelid WHERE c.relnamespace='public'::regnamespace)
    OR EXISTS (SELECT 1 FROM required_indexes e WHERE to_regclass('public.'||e.name) IS NOT NULL),
    (SELECT count(*) FROM pg_class c WHERE c.oid IN (category,receipt)
        AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
        AND NOT c.relforcerowsecurity AND NOT c.relispartition)=2
    AND NOT EXISTS (SELECT 1 FROM pg_inherits h
        WHERE h.inhrelid IN (category,receipt) OR h.inhparent IN (category,receipt))
    AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid IN (category,receipt)
         AND a.attnum>0 AND NOT a.attisdropped)=12
    AND NOT EXISTS (SELECT 1 FROM required_columns e WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=e.relation AND a.attname=e.name AND a.atttypid=e.data_type AND a.atttypmod=-1
          AND a.attnotnull=e.required AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
          AND pg_get_expr(d.adbin,d.adrelid) IS NOT DISTINCT FROM e.default_value
    ))
    AND NOT EXISTS (SELECT 1 FROM required_checks e WHERE NOT EXISTS (
        SELECT 1 FROM pg_constraint c WHERE c.conrelid=e.relation AND c.contype='c'
          AND c.convalidated AND NOT c.connoinherit AND pg_get_expr(c.conbin,c.conrelid)=e.expression
    ))
    AND NOT EXISTS (SELECT 1 FROM required_keys e WHERE NOT EXISTS (
        SELECT 1 FROM pg_constraint c WHERE c.conrelid=e.relation AND c.contype::text=e.kind
          AND c.convalidated AND c.conislocal AND NOT c.condeferrable AND NOT c.condeferred
          AND ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
              JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord)=e.columns
          AND ((e.kind='f' AND c.confrelid=e.reference
                AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s'
                AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num, ord)
                    JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num
                    ORDER BY k.ord)=e.ref_columns
                AND (SELECT count(*) FROM pg_trigger g WHERE g.tgconstraint=c.oid
                    AND g.tgisinternal AND g.tgenabled IN ('O','A'))=4)
            OR (e.kind<>'f' AND EXISTS (
                SELECT 1 FROM pg_index i WHERE i.indexrelid=c.conindid AND i.indisunique
                  AND i.indisprimary=(e.kind='p') AND i.indisvalid AND i.indisready AND i.indislive
                  AND i.indimmediate AND i.indpred IS NULL AND i.indexprs IS NULL
            )))
    ))
    AND NOT EXISTS (SELECT 1 FROM required_indexes e WHERE NOT EXISTS (
        SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am m ON m.oid=c.relam
        WHERE i.indexrelid=to_regclass('public.'||e.name) AND i.indrelid=e.relation
          AND m.amname='btree' AND NOT i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
          AND i.indnkeyatts=cardinality(e.columns) AND i.indnatts=i.indnkeyatts AND i.indexprs IS NULL
          AND ARRAY(SELECT unnest(i.indoption))=e.options
          AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num, ord)
              JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.ord)=e.columns
          AND pg_get_expr(i.indpred,i.indrelid) IS NOT DISTINCT FROM e.predicate
    ))
    AND NOT EXISTS (SELECT 1 FROM required_functions e WHERE NOT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
        WHERE p.oid=to_regprocedure('public.'||e.name||'()') AND p.prorettype='trigger'::regtype
          AND l.lanname='plpgsql' AND p.prokind='f' AND p.provolatile='v' AND p.proparallel='u'
          AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.proconfig IS NULL
          AND p.prosrc=e.body
    ))
    AND NOT EXISTS (SELECT 1 FROM required_triggers e WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger g WHERE g.tgrelid=e.relation AND g.tgname=e.name
          AND g.tgfoid=to_regprocedure('public.'||e.handler||'()') AND g.tgtype=e.events
          AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal AND NOT g.tgdeferrable
          AND NOT g.tginitdeferred AND g.tgconstraint=0 AND g.tgparentid=0 AND g.tgnargs=0
          AND g.tgqual IS NULL AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
          AND ARRAY(SELECT a.attname::text FROM unnest(g.tgattr) WITH ORDINALITY k(num, ord)
              JOIN pg_attribute a ON a.attrelid=g.tgrelid AND a.attnum=k.num ORDER BY k.ord)=e.columns
    ))
FROM targets
"#,
    )
    .bind(GUARDS.as_slice())
    .bind(&guards)
    .fetch_one(&mut **tx)
    .await?)
}
