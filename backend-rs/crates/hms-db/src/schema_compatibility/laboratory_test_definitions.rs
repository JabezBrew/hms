//! Additive035 requires its exact tables, constraints, bodies, indexes and triggers.
use super::{
    committed_checksum, LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH,
    LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    previous: i64,
) -> anyhow::Result<i64> {
    let (any,complete):(bool,bool)=sqlx::query_as(r#"
WITH relations AS(SELECT to_regclass('public.laboratory_test_definition_commands') commands,to_regclass('public.laboratory_test_definition_revisions') revisions),
columns(relation,name,kind,required) AS(VALUES
('laboratory_test_definition_commands','id','uuid'::regtype,true),
('laboratory_test_definition_commands','facility_id','uuid'::regtype,true),
('laboratory_test_definition_commands','subject_id','uuid'::regtype,true),
('laboratory_test_definition_commands','actor_user_id','uuid'::regtype,true),
('laboratory_test_definition_commands','request_key_hash','bytea'::regtype,true),
('laboratory_test_definition_commands','payload_digest','bytea'::regtype,true),
('laboratory_test_definition_commands','revision_id','uuid'::regtype,true),
('laboratory_test_definition_commands','receipt','jsonb'::regtype,true),
('laboratory_test_definition_commands','recorded_at','timestamptz'::regtype,true),
('laboratory_test_definition_revisions','id','uuid'::regtype,true),
('laboratory_test_definition_revisions','command_id','uuid'::regtype,true),
('laboratory_test_definition_revisions','facility_id','uuid'::regtype,true),
('laboratory_test_definition_revisions','subject_id','uuid'::regtype,true),
('laboratory_test_definition_revisions','actor_user_id','uuid'::regtype,true),
('laboratory_test_definition_revisions','action','text'::regtype,true),
('laboratory_test_definition_revisions','before_version','int8'::regtype,false),
('laboratory_test_definition_revisions','after_version','int8'::regtype,true),
('laboratory_test_definition_revisions','changed','bool'::regtype,true),
('laboratory_test_definition_revisions','revision','jsonb'::regtype,true),
('laboratory_test_definition_revisions','recorded_at','timestamptz'::regtype,true)),
functions(signature,result,volatility,language) AS(VALUES
('laboratory_test_code_key(text)','text'::regtype,'i','sql'),
('laboratory_test_code_claim_guard()','trigger'::regtype,'v','plpgsql'),
('laboratory_definition_keys(jsonb,text[])','bool'::regtype,'i','sql'),
('laboratory_definition_version(jsonb)','bool'::regtype,'i','plpgsql'),
('laboratory_definition_text(jsonb,integer,integer,boolean)','bool'::regtype,'i','sql'),
('laboratory_test_definition_state(uuid,uuid)','jsonb'::regtype,'v','sql'),
('laboratory_test_definition_valid(jsonb)','bool'::regtype,'i','plpgsql'),
('laboratory_test_definition_input_valid(jsonb)','bool'::regtype,'i','plpgsql'),
('laboratory_test_definition_namespace_guard()','trigger'::regtype,'v','plpgsql'),
('laboratory_test_definition_revision_guard()','trigger'::regtype,'v','plpgsql'),
('laboratory_test_definition_command_guard()','trigger'::regtype,'v','plpgsql'),
('laboratory_test_definition_complete_guard()','trigger'::regtype,'v','plpgsql'),
('laboratory_test_definition_truncate_guard()','trigger'::regtype,'v','plpgsql')),
triggers(relation,name,function,kind,deferred) AS(VALUES
('lab_tests','laboratory_test_code_claim','laboratory_test_code_claim_guard()',7,false),
('laboratory_catalog_commands','laboratory_availability_definition_namespace','laboratory_test_definition_namespace_guard()',7,false),
('laboratory_test_definition_commands','laboratory_definition_availability_namespace','laboratory_test_definition_namespace_guard()',7,false),
('laboratory_test_definition_commands','laboratory_definition_command_immutable','laboratory_test_definition_command_guard()',31,false),
('laboratory_test_definition_revisions','laboratory_definition_revision_immutable','laboratory_test_definition_revision_guard()',31,false),
('laboratory_test_definition_commands','laboratory_definition_command_complete','laboratory_test_definition_complete_guard()',5,true),
('laboratory_test_definition_commands','laboratory_definition_command_truncate','laboratory_test_definition_truncate_guard()',34,false),
('laboratory_test_definition_revisions','laboratory_definition_revision_truncate','laboratory_test_definition_truncate_guard()',34,false)),
checks(relation,name,expression) AS(VALUES
('laboratory_test_definition_commands','laboratory_test_definition_commands_request_key_hash_check','(octet_length(request_key_hash) = 32)'),
('laboratory_test_definition_commands','laboratory_test_definition_commands_payload_digest_check','(octet_length(payload_digest) = 32)'),
('laboratory_test_definition_commands','laboratory_test_definition_commands_receipt_check','(jsonb_typeof(receipt) = ''object''::text)'),
('laboratory_test_definition_commands','laboratory_test_definition_commands_recorded_at_check','isfinite(recorded_at)'),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_action_check','(action = ANY (ARRAY[''create''::text, ''correct''::text]))'),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_before_version_check','(before_version > 0)'),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_after_version_check','(after_version > 0)'),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_revision_check','(jsonb_typeof(revision) = ''object''::text)'),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_recorded_at_check','isfinite(recorded_at)')),
fks(relation,column_name,target,deferred) AS(VALUES
('laboratory_test_definition_commands','facility_id','facilities',false),
('laboratory_test_definition_commands','subject_id','lab_tests',false),
('laboratory_test_definition_commands','actor_user_id','users',false),
('laboratory_test_definition_commands','revision_id','laboratory_test_definition_revisions',true),
('laboratory_test_definition_revisions','command_id','laboratory_test_definition_commands',true),
('laboratory_test_definition_revisions','facility_id','facilities',false),
('laboratory_test_definition_revisions','subject_id','lab_tests',false),
('laboratory_test_definition_revisions','actor_user_id','users',false)),
indexes(relation,name,unique_key,primary_key,keys,options) AS(VALUES
('laboratory_test_definition_commands','laboratory_test_definition_commands_pkey',true,true,ARRAY['id'],ARRAY[0]::smallint[]),
('laboratory_test_definition_commands','laboratory_test_definition_commands_revision_id_key',true,false,ARRAY['revision_id'],ARRAY[0]::smallint[]),
('laboratory_test_definition_commands','laboratory_definition_request_key',true,false,ARRAY['facility_id','request_key_hash'],ARRAY[0,0]::smallint[]),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_pkey',true,true,ARRAY['id'],ARRAY[0]::smallint[]),
('laboratory_test_definition_revisions','laboratory_test_definition_revisions_command_id_key',true,false,ARRAY['command_id'],ARRAY[0]::smallint[]),
('laboratory_test_definition_revisions','laboratory_test_definition_history_idx',false,false,ARRAY['facility_id','subject_id','recorded_at','id'],ARRAY[0,0,3,3]::smallint[]))
SELECT commands IS NOT NULL OR revisions IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname::text IN(SELECT split_part(signature,'(',1) FROM functions))
 OR to_regclass('public.laboratory_test_code_claim_idx') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relname::text IN(SELECT name FROM indexes))
 OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgname IN(SELECT name FROM triggers) AND NOT tgisinternal),
commands IS NOT NULL AND revisions IS NOT NULL
AND (SELECT count(*) FROM pg_attribute WHERE attrelid=commands AND attnum>0 AND NOT attisdropped)=9
AND (SELECT count(*) FROM pg_attribute WHERE attrelid=revisions AND attnum>0 AND NOT attisdropped)=11
AND NOT EXISTS(SELECT 1 FROM columns c WHERE NOT EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass('public.'||c.relation) AND a.attname=c.name AND a.atttypid=c.kind AND a.atttypmod=-1 AND a.attnotnull=c.required AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''))
AND NOT EXISTS(SELECT 1 FROM pg_attrdef WHERE adrelid IN(commands,revisions))
AND NOT EXISTS(SELECT 1 FROM functions f WHERE NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('public.'||f.signature) AND p.prorettype=f.result AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL AND p.proparallel='u' AND p.provolatile::text=f.volatility AND p.pronargdefaults=0 AND l.lanname=f.language))
AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(SELECT 1 FROM pg_trigger g WHERE g.tgrelid=to_regclass('public.'||t.relation) AND g.tgname=t.name AND g.tgfoid=to_regprocedure('public.'||t.function) AND g.tgtype=t.kind AND g.tgenabled IN('O','A') AND NOT g.tgisinternal AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred AND g.tgargs=decode('','hex') AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0 AND ((t.deferred AND g.tgconstraint<>0) OR(NOT t.deferred AND g.tgconstraint=0))))
AND NOT EXISTS(SELECT 1 FROM checks c WHERE NOT EXISTS(SELECT 1 FROM pg_constraint p WHERE p.conrelid=to_regclass('public.'||c.relation) AND p.conname=c.name AND p.contype='c' AND p.convalidated AND NOT p.connoinherit AND pg_get_expr(p.conbin,p.conrelid)=c.expression))
AND NOT EXISTS(SELECT 1 FROM fks f WHERE NOT EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=c.confkey[1] WHERE c.conrelid=to_regclass('public.'||f.relation) AND c.confrelid=to_regclass('public.'||f.target) AND c.contype='f' AND c.convalidated AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s' AND c.condeferrable=f.deferred AND c.condeferred=f.deferred AND cardinality(c.conkey)=1 AND cardinality(c.confkey)=1 AND a.attname=f.column_name AND b.attname='id'))
AND NOT EXISTS(SELECT 1 FROM indexes x WHERE NOT EXISTS(SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam WHERE i.indexrelid=to_regclass('public.'||x.name) AND i.indrelid=to_regclass('public.'||x.relation) AND i.indisunique=x.unique_key AND i.indisprimary=x.primary_key AND i.indimmediate AND i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname='btree' AND i.indnkeyatts=cardinality(x.keys) AND i.indnatts=cardinality(x.keys) AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.ord)=x.keys AND ARRAY(SELECT v FROM unnest(i.indoption)v)=x.options))
AND EXISTS(SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam WHERE i.indexrelid=to_regclass('public.laboratory_test_code_claim_idx') AND i.indrelid=to_regclass('public.lab_tests') AND NOT i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indnkeyatts=2 AND i.indnatts=2 AND i.indkey[0]=(SELECT attnum FROM pg_attribute WHERE attrelid=i.indrelid AND attname='facility_id') AND i.indkey[1]=0 AND i.indoption[0]=0 AND i.indoption[1]=0 AND i.indcollation[1]='"C"'::regcollation AND pg_get_expr(i.indexprs,i.indrelid)='laboratory_test_code_key(code)' AND am.amname='btree')
FROM relations
"#).fetch_one(&mut **tx).await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    let bodies = if any { exact_bodies(tx).await? } else { true };
    match (applied, any, complete && bodies) {
        (None, false, false) => Ok(previous),
        (Some((true, checksum)), true, true)
            if previous == LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH
                && committed_checksum(LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH, &checksum) =>
        {
            Ok(LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}
async fn exact_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let source =
        include_str!("../../../../migrations/202611050035_laboratory_test_definitions.sql");
    let expected: std::collections::BTreeMap<String, String> = source
        .split("CREATE FUNCTION ")
        .skip(1)
        .map(|p| {
            (
                p.split('(')
                    .next()
                    .expect("function name")
                    .trim()
                    .to_owned(),
                p.split("$$").nth(1).expect("function body").to_owned(),
            )
        })
        .collect();
    let actual:Vec<(String,String)>=sqlx::query_as("SELECT proname::text,prosrc FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname::text=ANY($1)")
        .bind(expected.keys().cloned().collect::<Vec<_>>()).fetch_all(&mut **tx).await?;
    Ok(actual.len() == expected.len()
        && actual
            .into_iter()
            .all(|(name, body)| expected.get(&name) == Some(&body)))
}
