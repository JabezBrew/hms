//! Verify the new configuration evidence helpers and optional estimate column.
use sqlx::{Postgres, Transaction};

pub(super) async fn require_layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<()> {
    let complete: bool = sqlx::query_scalar(r#"
WITH commands AS (SELECT to_regclass('public.laboratory_catalog_configuration_commands') AS oid),
triggers(relation,name,func,kind,deferred) AS (VALUES
('lab_panels','laboratory_panel_code_claim','laboratory_panel_code_claim_guard()',7,false),
('laboratory_catalog_configuration_commands','laboratory_catalog_configuration_namespace','laboratory_catalog_configuration_namespace()',7,false),
('laboratory_catalog_commands','laboratory_catalog_configuration_namespace','laboratory_catalog_configuration_namespace()',7,false),
('laboratory_test_definition_commands','laboratory_catalog_configuration_namespace','laboratory_catalog_configuration_namespace()',7,false),
('laboratory_panel_membership_commands','laboratory_catalog_configuration_namespace','laboratory_catalog_configuration_namespace()',7,false),
('laboratory_catalog_configuration_commands','laboratory_catalog_configuration_evidence','laboratory_catalog_configuration_evidence()',31,false),
('laboratory_catalog_configuration_commands','laboratory_catalog_configuration_truncate','laboratory_catalog_configuration_evidence()',34,false),
('laboratory_catalog_configuration_commands','laboratory_catalog_configuration_audit','laboratory_catalog_configuration_audit()',5,true))
SELECT commands.oid IS NOT NULL
AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid='public.lab_tests'::regclass
    AND a.attname='turnaround_hours' AND a.atttypid='int4'::regtype AND NOT a.attnotnull
    AND NOT a.atthasdef AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity='')
AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.lab_tests'::regclass
    AND c.conname='laboratory_turnaround_hours_positive' AND c.contype='c'
    AND c.convalidated AND pg_get_expr(c.conbin,c.conrelid)='(turnaround_hours > 0)')
AND EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid='public.lab_panels'::regclass
    AND i.indexrelid=to_regclass('public.laboratory_panel_code_claim_idx') AND i.indisvalid AND i.indisready
    AND pg_get_expr(i.indexprs,i.indrelid)='laboratory_test_code_key(code)' AND i.indcollation[1]='"C"'::regcollation)
AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger g JOIN pg_proc p ON p.oid=g.tgfoid JOIN pg_language l ON l.oid=p.prolang
    WHERE g.tgrelid=to_regclass('public.'||t.relation) AND g.tgname=t.name
      AND p.oid=to_regprocedure('public.'||t.func) AND p.prorettype='trigger'::regtype
      AND p.prokind='f' AND p.provolatile='v' AND NOT p.prosecdef AND p.proconfig IS NULL
      AND l.lanname='plpgsql' AND g.tgtype=t.kind AND g.tgenabled IN('O','A')
      AND NOT g.tgisinternal AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
      AND g.tgargs=decode('','hex') AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0
      AND (g.tgconstraint<>0)=t.deferred))
AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.laboratory_catalog_configuration_state(uuid,uuid,text)')
      AND p.prorettype='jsonb'::regtype AND l.lanname='sql' AND p.provolatile='s'
      AND NOT p.prosecdef AND p.proconfig IS NULL)
FROM commands
    "#).fetch_one(&mut **tx).await?;
    let source =
        include_str!("../../../../migrations/202612100052_laboratory_panel_definitions.sql");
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
