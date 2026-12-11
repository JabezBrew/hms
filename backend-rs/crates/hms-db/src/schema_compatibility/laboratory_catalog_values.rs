//! Verify the facility catalogue values storage and immutable command evidence.
use sqlx::{Postgres, Transaction};

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let (any, complete): (bool, bool) = sqlx::query_as(r#"
WITH subjects(relation,constraint_name,kind) AS (VALUES
('lab_tests','laboratory_test_authored_values','test'),
('lab_panels','laboratory_panel_authored_values','panel')),
triggers(relation,name,func,kind,deferred) AS (VALUES
('laboratory_catalog_value_commands','laboratory_catalog_values_namespace','laboratory_catalog_values_namespace()',7,false),
('laboratory_catalog_commands','laboratory_catalog_values_namespace','laboratory_catalog_values_namespace()',7,false),
('laboratory_test_definition_commands','laboratory_catalog_values_namespace','laboratory_catalog_values_namespace()',7,false),
('laboratory_panel_membership_commands','laboratory_catalog_values_namespace','laboratory_catalog_values_namespace()',7,false),
('laboratory_catalog_configuration_commands','laboratory_catalog_values_namespace','laboratory_catalog_values_namespace()',7,false),
('laboratory_catalog_value_commands','laboratory_catalog_values_evidence','laboratory_catalog_values_evidence()',31,false),
('laboratory_catalog_value_commands','laboratory_catalog_values_truncate','laboratory_catalog_values_evidence()',34,false),
('laboratory_catalog_value_commands','laboratory_catalog_values_audit','laboratory_catalog_values_audit()',5,true)),
command_table AS (SELECT to_regclass('public.laboratory_catalog_value_commands') AS oid),
keys(kind,names,target) AS (VALUES
('p',ARRAY['facility_id','request_key_hash']::text[],NULL::text),
('u',ARRAY['id'],NULL),
('f',ARRAY['facility_id'],'facilities'),
('f',ARRAY['actor_user_id'],'users'),
('f',ARRAY['test_id'],'lab_tests'),
('f',ARRAY['panel_id'],'lab_panels'))
SELECT command_table.oid IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_attribute a JOIN subjects s ON a.attrelid=to_regclass('public.'||s.relation)
    WHERE a.attname='authored_catalog_values' AND NOT a.attisdropped)
 OR EXISTS(SELECT 1 FROM pg_constraint c JOIN subjects s ON c.conname=s.constraint_name
    WHERE c.conrelid=to_regclass('public.'||s.relation))
 OR EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND p.proname IN ('laboratory_catalog_values_valid','laboratory_catalog_values_state',
      'laboratory_catalog_values_namespace','laboratory_catalog_values_evidence','laboratory_catalog_values_audit'))
 OR EXISTS(SELECT 1 FROM pg_trigger g JOIN triggers t ON t.name=g.tgname
    WHERE g.tgrelid=to_regclass('public.'||t.relation)),
command_table.oid IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM keys k WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint c WHERE c.conrelid=command_table.oid
      AND c.contype::text=k.kind AND c.convalidated AND NOT c.condeferrable
      AND k.names=ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS cols(attnum,ord)
          JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=cols.attnum ORDER BY cols.ord)
      AND (k.target IS NULL OR (
          c.confrelid=to_regclass('public.'||k.target) AND c.confdeltype='r'
          AND ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.confrelid
              AND a.attnum=ANY(c.confkey))=ARRAY['id']::text[]))))
AND EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=command_table.oid
    AND c.conname='laboratory_catalog_value_exact_subject' AND c.contype='c' AND c.convalidated
    AND pg_get_expr(c.conbin,c.conrelid)='(num_nonnulls(test_id, panel_id) = 1)')
AND NOT EXISTS(SELECT 1 FROM subjects s WHERE NOT EXISTS(
    SELECT 1 FROM pg_attribute a JOIN pg_constraint c ON c.conrelid=a.attrelid
    WHERE a.attrelid=to_regclass('public.'||s.relation) AND a.attname='authored_catalog_values'
      AND a.atttypid='jsonb'::regtype AND NOT a.attnotnull AND NOT a.atthasdef
      AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
      AND c.conname=s.constraint_name AND c.contype='c' AND c.convalidated
      AND pg_get_expr(c.conbin,c.conrelid)=format(
         '((authored_catalog_values IS NULL) OR laboratory_catalog_values_valid(authored_catalog_values, %L::text))',s.kind)))
AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger g JOIN pg_proc p ON p.oid=g.tgfoid JOIN pg_language l ON l.oid=p.prolang
    WHERE g.tgrelid=to_regclass('public.'||t.relation) AND g.tgname=t.name
      AND p.oid=to_regprocedure('public.'||t.func) AND p.prorettype='trigger'::regtype
      AND p.prokind='f' AND p.provolatile='v' AND NOT p.prosecdef AND p.proconfig IS NULL
      AND l.lanname='plpgsql' AND g.tgtype=t.kind AND g.tgenabled IN('O','A')
      AND NOT g.tgisinternal AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
      AND g.tgargs=decode('','hex') AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0
      AND (g.tgconstraint<>0)=t.deferred))
AND EXISTS(SELECT 1 FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.laboratory_catalog_values_valid(jsonb,text)')
      AND p.prorettype='bool'::regtype AND p.provolatile='i' AND NOT p.prosecdef AND p.proconfig IS NULL)
AND EXISTS(SELECT 1 FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.laboratory_catalog_values_state(uuid,uuid,text)')
      AND p.prorettype='jsonb'::regtype AND p.provolatile='s' AND NOT p.prosecdef AND p.proconfig IS NULL)
FROM command_table
    "#).fetch_one(&mut **tx).await?;
    if !complete {
        return Ok((any, false));
    }
    let source = include_str!("../../../../migrations/202612100063_laboratory_catalog_values.sql");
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
    ).bind(expected.keys().copied().collect::<Vec<_>>()).fetch_all(&mut **tx).await?;
    let exact_functions = actual.len() == expected.len()
        && actual.iter().all(|(name, body)| {
            expected
                .get(name.as_str())
                .is_some_and(|expected| *expected == body.as_str())
        });
    Ok((any, exact_functions))
}
