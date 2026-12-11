//! Presence and exact layout of the 062 admission primary-team workflow.
use sqlx::{Postgres, Transaction};

const PRIMARY_TEAMS: &str =
    include_str!("../../../../migrations/202612100062_admission_primary_teams.sql");
const ADMISSION_MOVES: &str =
    include_str!("../../../../migrations/202610170025_admission_moves.sql");
const RECEIPT_GUARD: &str = "admission_move_command_complete_fn";

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let names = [
        "ward_clinical_team_allocation_guard",
        "ward_clinical_team_allocation_command_immutable",
        "admission_primary_team_change_guard",
        "admission_primary_team_complete",
        RECEIPT_GUARD,
    ];
    let function_body = |migration: &'static str, declaration: &str| {
        migration
            .split_once(declaration)
            .and_then(|(_, definition)| definition.split("$$").nth(1))
            .ok_or_else(|| anyhow::anyhow!("Database schema compatibility could not be confirmed."))
    };
    let bodies = names
        .iter()
        .map(|name| function_body(PRIMARY_TEAMS, &format!("FUNCTION {name}()")))
        .collect::<anyhow::Result<Vec<_>>>()?;
    let previous_receipt_body =
        function_body(ADMISSION_MOVES, &format!("FUNCTION {RECEIPT_GUARD}()"))?;

    Ok(sqlx::query_as(LAYOUT)
        .bind(names.as_slice())
        .bind(bodies)
        .bind(RECEIPT_GUARD)
        .bind(previous_receipt_body)
        .fetch_one(&mut **tx)
        .await?)
}

const LAYOUT: &str = r#"
WITH relations(name, width) AS (VALUES
    ('ward_clinical_team_allocations',7), ('ward_clinical_team_allocation_commands',8),
    ('admission_primary_team_changes',8)
), tables AS MATERIALIZED (
    SELECT name,width,to_regclass('public.'||name) AS oid FROM relations
), columns(relation,name,kind,default_expr) AS (VALUES
    ('ward_clinical_team_allocations','facility_id','uuid'::regtype,NULL::text),
    ('ward_clinical_team_allocations','ward_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocations','organization_unit_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocations','configured_by_user_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocations','is_active','bool'::regtype,'true'),
    ('ward_clinical_team_allocations','version','int8'::regtype,'1'),
    ('ward_clinical_team_allocations','configured_at','timestamptz'::regtype,'clock_timestamp()'),
    ('ward_clinical_team_allocation_commands','facility_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','request_key_hash','bytea'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','ward_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','actor_user_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','organization_unit_id','uuid'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','payload_digest','bytea'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','receipt','jsonb'::regtype,NULL),
    ('ward_clinical_team_allocation_commands','recorded_at','timestamptz'::regtype,NULL),
    ('admission_primary_team_changes','move_id','uuid'::regtype,NULL),
    ('admission_primary_team_changes','facility_id','uuid'::regtype,NULL),
    ('admission_primary_team_changes','admission_case_id','uuid'::regtype,NULL),
    ('admission_primary_team_changes','patient_id','uuid'::regtype,NULL),
    ('admission_primary_team_changes','ward_id','uuid'::regtype,NULL),
    ('admission_primary_team_changes','organization_unit_id','uuid'::regtype,NULL),
    ('admission_primary_team_changes','placement_revision','int8'::regtype,NULL),
    ('admission_primary_team_changes','snapshot','jsonb'::regtype,NULL)
), keys(relation,kind,fields) AS (VALUES
    ('ward_clinical_team_allocations','p',ARRAY['facility_id','ward_id','organization_unit_id']),
    ('ward_clinical_team_allocation_commands','p',ARRAY['facility_id','request_key_hash']),
    ('admission_primary_team_changes','p',ARRAY['move_id']),
    ('admission_primary_team_changes','u',ARRAY['facility_id','admission_case_id','placement_revision'])
), fks(relation,fields,target,target_fields) AS (VALUES
    ('ward_clinical_team_allocations',ARRAY['facility_id','ward_id'],'wards',ARRAY['facility_id','id']),
    ('ward_clinical_team_allocations',ARRAY['facility_id','organization_unit_id'],'organization_units',ARRAY['facility_id','id']),
    ('ward_clinical_team_allocations',ARRAY['facility_id','configured_by_user_id'],'users',ARRAY['facility_id','id']),
    ('ward_clinical_team_allocation_commands',ARRAY['facility_id','actor_user_id'],'users',ARRAY['facility_id','id']),
    ('ward_clinical_team_allocation_commands',ARRAY['facility_id','ward_id','organization_unit_id'],'ward_clinical_team_allocations',ARRAY['facility_id','ward_id','organization_unit_id']),
    ('admission_primary_team_changes',ARRAY['facility_id','move_id'],'admission_moves',ARRAY['facility_id','id']),
    ('admission_primary_team_changes',ARRAY['facility_id','admission_case_id','patient_id'],'admission_cases',ARRAY['facility_id','id','patient_id']),
    ('admission_primary_team_changes',ARRAY['facility_id','ward_id','organization_unit_id'],'ward_clinical_team_allocations',ARRAY['facility_id','ward_id','organization_unit_id'])
), checks(relation,expr) AS (VALUES
    ('ward_clinical_team_allocations','(version > 0)'),
    ('ward_clinical_team_allocation_commands','(octet_length(request_key_hash) = 32)'),
    ('ward_clinical_team_allocation_commands','(octet_length(payload_digest) = 32)'),
    ('ward_clinical_team_allocation_commands','(jsonb_typeof(receipt) = ''object''::text)'),
    ('admission_primary_team_changes','(placement_revision > 0)'),
    ('admission_primary_team_changes','(jsonb_typeof(snapshot) = ''object''::text)')
), triggers(relation,name,handler,events,deferred,is_new) AS (VALUES
    ('ward_clinical_team_allocations','ward_clinical_team_allocation_guard','ward_clinical_team_allocation_guard()',31,false,true),
    ('ward_clinical_team_allocations','ward_clinical_team_allocation_no_truncate','ward_clinical_team_allocation_guard()',34,false,true),
    ('ward_clinical_team_allocation_commands','ward_clinical_team_allocation_command_immutable','ward_clinical_team_allocation_command_immutable()',27,false,true),
    ('ward_clinical_team_allocation_commands','ward_clinical_team_allocation_command_no_truncate','ward_clinical_team_allocation_command_immutable()',34,false,true),
    ('admission_primary_team_changes','admission_primary_team_change_guard','admission_primary_team_change_guard()',31,false,true),
    ('admission_primary_team_changes','admission_primary_team_change_no_truncate','admission_primary_team_change_guard()',34,false,true),
    ('admission_moves','admission_primary_team_complete','admission_primary_team_complete()',5,true,true),
    ('admission_move_commands','admission_move_command_complete','admission_move_command_complete_fn()',5,true,false)
), sources(name,body) AS (
    SELECT * FROM unnest($1::text[],$2::text[])
), functions AS MATERIALIZED (
    SELECT p.proname::text AS name,p.prosrc,
        p.pronargs=0 AND p.prokind='f' AND p.prorettype='trigger'::regtype
        AND p.provolatile='v' AND p.proparallel='u' AND l.lanname='plpgsql'
        AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.proconfig IS NULL AS exact_shape
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.pronamespace='public'::regnamespace AND p.proname::text IN (SELECT name FROM sources)
), actual_constraints AS MATERIALIZED (
    SELECT t.name AS relation,c.*,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,ord)
            JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord) AS fields,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,ord)
            JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord) AS target_fields
    FROM tables t JOIN pg_constraint c ON c.conrelid=t.oid
    WHERE c.convalidated AND COALESCE((to_jsonb(c)->>'conenforced')::boolean,true)
)
SELECT
    EXISTS (SELECT 1 FROM tables WHERE oid IS NOT NULL)
    OR EXISTS (SELECT 1 FROM pg_trigger g JOIN triggers t ON t.name=g.tgname
        WHERE t.is_new AND NOT g.tgisinternal)
    OR EXISTS (SELECT 1 FROM functions WHERE name<>$3 OR NOT exact_shape OR prosrc IS DISTINCT FROM $4),
    NOT EXISTS (SELECT 1 FROM tables t WHERE NOT EXISTS (
        SELECT 1 FROM pg_class r WHERE r.oid=t.oid AND r.relkind='r' AND r.relpersistence='p'
          AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped)=t.width
    ))
    AND NOT EXISTS (SELECT 1 FROM columns e JOIN tables t ON t.name=e.relation WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON (d.adrelid,d.adnum)=(a.attrelid,a.attnum)
        WHERE a.attrelid=t.oid AND a.attname=e.name AND a.atttypid=e.kind AND a.attnotnull
          AND a.attnum>0 AND a.atttypmod=-1 AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
          AND a.atthasdef=(e.default_expr IS NOT NULL)
          AND pg_get_expr(d.adbin,d.adrelid) IS NOT DISTINCT FROM e.default_expr
    ))
    AND NOT EXISTS (SELECT 1 FROM keys e WHERE NOT EXISTS (
        SELECT 1 FROM actual_constraints c JOIN pg_index i ON i.indexrelid=c.conindid
        JOIN pg_class index_relation ON index_relation.oid=i.indexrelid
        JOIN pg_am am ON am.oid=index_relation.relam
        WHERE c.relation=e.relation AND c.contype::text=e.kind AND c.fields=e.fields
          AND NOT c.condeferrable AND NOT c.condeferred AND am.amname='btree'
          AND i.indisunique AND i.indisprimary=(e.kind='p') AND i.indimmediate
          AND i.indisvalid AND i.indisready AND i.indislive AND i.indnatts=i.indnkeyatts
          AND i.indpred IS NULL AND i.indexprs IS NULL
    ))
    AND NOT EXISTS (SELECT 1 FROM fks e WHERE NOT EXISTS (
        SELECT 1 FROM actual_constraints c WHERE c.relation=e.relation AND c.contype='f'
          AND c.fields=e.fields AND c.target_fields=e.target_fields
          AND c.confrelid=to_regclass('public.'||e.target)
          AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s'
          AND NOT c.condeferrable AND NOT c.condeferred
    ))
    AND NOT EXISTS (SELECT 1 FROM checks e WHERE NOT EXISTS (
        SELECT 1 FROM actual_constraints c WHERE c.relation=e.relation AND c.contype='c'
          AND NOT c.connoinherit AND pg_get_expr(c.conbin,c.conrelid)=e.expr
    ))
    AND NOT EXISTS (SELECT 1 FROM triggers e WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger g WHERE g.tgrelid=to_regclass('public.'||e.relation)
          AND g.tgname=e.name AND g.tgfoid=to_regprocedure('public.'||e.handler) AND g.tgtype=e.events
          AND NOT g.tgisinternal AND g.tgenabled IN ('O','A')
          AND g.tgdeferrable=e.deferred AND g.tginitdeferred=e.deferred AND (g.tgconstraint<>0)=e.deferred
          AND g.tgnargs=0 AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0
    ))
    AND NOT EXISTS (SELECT 1 FROM sources s WHERE NOT EXISTS (
        SELECT 1 FROM functions f WHERE f.name=s.name AND f.exact_shape AND f.prosrc=s.body
    ))
"#;
