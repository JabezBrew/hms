//! Require the live append-only evidence and shared namespace before serving.
use sqlx::{Postgres, Transaction};

pub(super) async fn require_layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<()> {
    let complete: bool = sqlx::query_scalar(r#"
WITH layout AS (SELECT to_regclass('public.laboratory_panel_membership_commands') commands),
columns(name,kind) AS (VALUES
('id','uuid'::regtype),('facility_id','uuid'::regtype),('panel_id','uuid'::regtype),
('actor_user_id','uuid'::regtype),('request_key_hash','bytea'::regtype),
('payload_digest','bytea'::regtype),('before_version','int8'::regtype),
('after_version','int8'::regtype),('added_count','int4'::regtype),('removed_count','int4'::regtype),
('recorded_at','timestamptz'::regtype),('receipt','jsonb'::regtype)),
triggers(relation,name,func,kind,deferred) AS (VALUES
('laboratory_panel_membership_commands','laboratory_panel_membership_request_family','laboratory_panel_membership_request_family()',7,false),
('laboratory_catalog_commands','laboratory_panel_membership_request_family','laboratory_panel_membership_request_family()',7,false),
('laboratory_test_definition_commands','laboratory_panel_membership_request_family','laboratory_panel_membership_request_family()',7,false),
('laboratory_panel_membership_commands','laboratory_panel_membership_evidence_guard','laboratory_panel_membership_evidence_guard()',31,false),
('laboratory_panel_membership_commands','laboratory_panel_membership_truncate_guard','laboratory_panel_membership_evidence_guard()',34,false),
('laboratory_panel_membership_commands','laboratory_panel_membership_require_audit','laboratory_panel_membership_require_audit()',5,true)),
foreign_keys(column_name,target) AS (VALUES ('facility_id','facilities'), ('panel_id','lab_panels'), ('actor_user_id','users')),
indexes(name,unique_key,primary_key,keys,options) AS (VALUES
('laboratory_panel_membership_commands_pkey',true,true,ARRAY['facility_id','request_key_hash'],ARRAY[0,0]::smallint[]),
('laboratory_panel_membership_commands_id_key',true,false,ARRAY['id'],ARRAY[0]::smallint[]),
('laboratory_panel_membership_history_idx',false,false,ARRAY['facility_id','panel_id','recorded_at','id'],ARRAY[0,0,3,3]::smallint[]))
SELECT commands IS NOT NULL
AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=commands AND a.attnum>0 AND NOT a.attisdropped)=12
AND NOT EXISTS (SELECT 1 FROM columns c WHERE NOT EXISTS(
    SELECT 1 FROM pg_attribute a WHERE a.attrelid=commands AND a.attname=c.name
      AND a.atttypid=c.kind AND a.attnotnull AND NOT a.attisdropped
      AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1))
AND NOT EXISTS (SELECT 1 FROM triggers t WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger g JOIN pg_proc p ON p.oid=g.tgfoid JOIN pg_language l ON l.oid=p.prolang
    WHERE g.tgrelid=to_regclass('public.'||t.relation) AND g.tgname=t.name
      AND p.oid=to_regprocedure('public.'||t.func) AND p.prorettype='trigger'::regtype
      AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL
      AND p.provolatile='v' AND p.proparallel='u' AND l.lanname='plpgsql'
      AND g.tgtype=t.kind AND g.tgenabled IN('O','A') AND NOT g.tgisinternal
      AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
      AND g.tgargs=decode('','hex') AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0
      AND (g.tgconstraint<>0)=t.deferred))
AND NOT EXISTS (SELECT 1 FROM foreign_keys f WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=c.confkey[1]
    WHERE c.conrelid=commands AND c.confrelid=to_regclass('public.'||f.target)
      AND c.contype='f' AND c.convalidated AND c.confdeltype='r' AND c.confupdtype='a'
      AND NOT c.condeferrable AND cardinality(c.conkey)=1 AND cardinality(c.confkey)=1
      AND a.attname=f.column_name AND b.attname='id'))
AND NOT EXISTS (SELECT 1 FROM indexes x WHERE NOT EXISTS(
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam
    WHERE i.indexrelid=to_regclass('public.'||x.name) AND i.indrelid=commands
      AND i.indisunique=x.unique_key AND i.indisprimary=x.primary_key AND i.indimmediate
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnkeyatts=cardinality(x.keys) AND i.indnatts=cardinality(x.keys) AND am.amname='btree'
      AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num,ord)
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.ord)=x.keys
      AND ARRAY(SELECT v FROM unnest(i.indoption)v)=x.options))
AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=commands AND c.contype='c'
    AND c.conname='laboratory_panel_membership_version_effect' AND c.convalidated)
FROM layout
    "#).fetch_one(&mut **tx).await?;
    let source =
        include_str!("../../../../migrations/202612100049_laboratory_panel_membership.sql");
    let expected: std::collections::BTreeMap<_, _> = source
        .split("CREATE FUNCTION ")
        .skip(1)
        .map(|definition| {
            (
                definition
                    .split('(')
                    .next()
                    .expect("migration function name"),
                definition
                    .split("$$")
                    .nth(1)
                    .expect("migration function body"),
            )
        })
        .collect();
    let actual: Vec<(String, String)> = sqlx::query_as(
        "SELECT proname::text,prosrc FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname::text=ANY($1)",
    )
    .bind(expected.keys().copied().collect::<Vec<_>>())
    .fetch_all(&mut **tx)
    .await?;
    anyhow::ensure!(
        complete
            && actual.len() == expected.len()
            && actual.iter().all(|(name, body)| expected
                .get(name.as_str())
                .is_some_and(|expected| *expected == body.as_str())),
        "Database schema compatibility could not be confirmed."
    );
    Ok(())
}
