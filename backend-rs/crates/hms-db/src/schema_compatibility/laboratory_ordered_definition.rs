//! Exact additive ordered-definition layout. All predecessor guards remain checked.
use super::{
    committed_checksum, LABORATORY_CATALOG_BREAKING_EPOCH,
    LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    previous: i64,
) -> anyhow::Result<i64> {
    let (any, complete): (bool, bool) = sqlx::query_as(r#"
WITH relation AS (SELECT to_regclass('public.lab_order_tests') AS id),
columns(name,kind,required) AS (VALUES
('definition_snapshot_state','text'::regtype,true),
('definition_catalog_version','int8'::regtype,false),
('definition_captured_at','timestamptz'::regtype,false),
('definition_code','text'::regtype,false),('definition_name','text'::regtype,false),
('definition_category','text'::regtype,false),('definition_specimen_type','text'::regtype,false),
('definition_result_unit','text'::regtype,false)),
functions(signature,result,volatility,language) AS (VALUES
('public.laboratory_ordered_definition_valid(text,bigint,timestamp with time zone,text,text,text,text,text)','bool'::regtype,'i','sql'),
('public.laboratory_ordered_definition_guard()','trigger'::regtype,'v','plpgsql')),
triggers(name,kind) AS (VALUES ('laboratory_ordered_definition_guard',31),('laboratory_ordered_definition_truncate_guard',34))
SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=relation.id AND attname LIKE 'definition\_%' ESCAPE '\' AND NOT attisdropped)
    OR EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN('laboratory_ordered_definition_valid','laboratory_ordered_definition_guard'))
    OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=relation.id AND tgname IN('laboratory_ordered_definition_guard','laboratory_ordered_definition_truncate_guard')),
relation.id IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM columns c WHERE NOT EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=relation.id AND a.attname=c.name AND a.atttypid=c.kind AND a.atttypmod=-1 AND a.attnotnull=c.required AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''))
AND (SELECT count(*) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum WHERE d.adrelid=relation.id AND a.attname LIKE 'definition\_%' ESCAPE '\')=1
AND EXISTS(SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum WHERE d.adrelid=relation.id AND a.attname='definition_snapshot_state' AND pg_get_expr(d.adbin,d.adrelid)='''legacy_unknown''::text')
AND NOT EXISTS(SELECT 1 FROM functions f WHERE NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(f.signature) AND p.prorettype=f.result AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL AND p.proparallel='u' AND p.provolatile::text=f.volatility AND p.pronargdefaults=0 AND l.lanname=f.language))
AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(SELECT 1 FROM pg_trigger g WHERE g.tgrelid=relation.id AND g.tgname=t.name AND g.tgtype=t.kind AND g.tgenabled IN('O','A') AND NOT g.tgdeferrable AND NOT g.tginitdeferred AND NOT g.tgisinternal AND g.tgconstraint=0 AND g.tgargs=decode('','hex') AND g.tgfoid=to_regprocedure('public.laboratory_ordered_definition_guard()') AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0))
AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=relation.id AND c.conname='laboratory_ordered_definition_shape' AND c.contype='c' AND c.convalidated AND NOT c.connoinherit AND pg_get_expr(c.conbin,c.conrelid)='laboratory_ordered_definition_valid(definition_snapshot_state, definition_catalog_version, definition_captured_at, definition_code, definition_name, definition_category, definition_specimen_type, definition_result_unit)')
FROM relation
"#).fetch_one(&mut **tx).await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    let bodies = if any {
        exact_function_bodies(tx).await?
    } else {
        true
    };
    match (applied, any, complete && bodies) {
        (None, false, false) => Ok(previous),
        (Some((true, checksum)), true, true)
            if previous == LABORATORY_CATALOG_BREAKING_EPOCH
                && committed_checksum(LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH, &checksum) =>
        {
            Ok(LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_function_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let source = include_str!(
        "../../../../migrations/202611040034_laboratory_ordered_definition_snapshots.sql"
    );
    let expected: std::collections::BTreeMap<String, String> = source
        .split("CREATE FUNCTION ")
        .skip(1)
        .map(|part| {
            (
                part.split('(')
                    .next()
                    .expect("migration function name")
                    .trim()
                    .to_owned(),
                part.split("$$")
                    .nth(1)
                    .expect("migration function body")
                    .to_owned(),
            )
        })
        .collect();
    let actual: Vec<(String, String)> = sqlx::query_as("SELECT proname::text,prosrc FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname::text=ANY($1)")
        .bind(expected.keys().cloned().collect::<Vec<_>>()).fetch_all(&mut **tx).await?;
    Ok(actual.len() == expected.len()
        && actual
            .into_iter()
            .all(|(name, body)| expected.get(&name) == Some(&body)))
}
