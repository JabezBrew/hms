//! Verify the effective coverage projection and immutable amendment evidence.
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100061_published_team_roster_amendments.sql");
const BASE_ROSTER: &str =
    include_str!("../../../../migrations/202612100037_department_rosters.sql");

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let mut functions: Vec<_> = MIGRATION
        .split("CREATE FUNCTION ")
        .skip(1)
        .map(|definition| {
            definition
                .split_once('(')
                .and_then(|(name, rest)| Some((name, rest.split("$$").nth(1)?)))
                .expect("roster amendment trigger definition")
        })
        .collect();
    functions.push((
        "department_roster_keep_history",
        BASE_ROSTER
            .split_once("CREATE FUNCTION department_roster_keep_history(")
            .and_then(|(_, definition)| definition.split("$$").nth(1))
            .expect("base roster history trigger definition"),
    ));
    let (names, bodies): (Vec<_>, Vec<_>) = functions.into_iter().unzip();
    Ok(sqlx::query_as(LAYOUT)
        .bind(names)
        .bind(bodies)
        .bind(PROJECTED_VIEW)
        .bind(HISTORICAL_VIEW)
        .fetch_one(&mut **tx)
        .await?)
}

// Canonical pg_get_viewdef output. Ignoring whitespace and public qualifiers
// keeps this independent of formatting and search_path. Check dependencies
// separately so a different schema's similarly named relation cannot match.
const PROJECTED_VIEW: &str = r#"
SELECT e.id, e.facility_id, e.department_id, e.duty_type_id, e.practitioner_id,
       e.starts_at, e.ends_at, e.status, e.version, e.published_at, e.source, e.team_shift_id,
       NULL::uuid AS amendment_team_id
FROM department_roster_entries e WHERE (e.status = 'draft'::text)
UNION ALL
SELECT w.id, w.facility_id, w.department_id, w.duty_type_id, w.practitioner_id,
       w.starts_at, w.ends_at, 'published'::text AS status,
       COALESCE(e.version, a.revision) AS version,
       COALESCE(e.published_at, a.recorded_at) AS published_at,
       COALESCE(e.source, 'amendment'::text) AS source,
       w.team_shift_id, a.replacement_team_id AS amendment_team_id
FROM (((department_roster_practitioner_windows w
    LEFT JOIN department_roster_entries e ON (((e.facility_id = w.facility_id) AND (e.department_id = w.department_id) AND (e.id = w.base_entry_id))))
    LEFT JOIN department_roster_team_amendment_members m ON (((m.facility_id = w.facility_id) AND (m.department_id = w.department_id) AND (m.id = w.amendment_member_id))))
    LEFT JOIN department_roster_team_amendments a ON (((a.facility_id = m.facility_id) AND (a.department_id = m.department_id) AND (a.id = m.amendment_id))));
"#;

const HISTORICAL_VIEW: &str = r#"
SELECT e.id, e.facility_id, e.department_id, e.duty_type_id, e.practitioner_id,
       e.starts_at, e.ends_at, e.status, e.version, e.published_at, e.source, e.team_shift_id,
       NULL::uuid AS amendment_team_id
FROM department_roster_entries e WHERE ((e.status = 'published'::text) AND (e.team_shift_id IS NOT NULL))
UNION ALL
SELECT m.id, a.facility_id, a.department_id, g.duty_type_id, m.practitioner_id,
       a.effective_at AS starts_at, g.ends_at, 'published'::text AS status,
       a.revision AS version, a.recorded_at AS published_at, 'amendment'::text AS source,
       g.id AS team_shift_id, a.replacement_team_id AS amendment_team_id
FROM ((department_roster_team_amendment_members m
    JOIN department_roster_team_amendments a ON (((a.facility_id = m.facility_id) AND (a.department_id = m.department_id) AND (a.id = m.amendment_id))))
    JOIN department_roster_team_shifts g ON (((g.facility_id = a.facility_id) AND (g.department_id = a.department_id) AND (g.id = a.team_shift_id))));
"#;

const LAYOUT: &str = r#"
WITH tables(name, names, kinds, nullable) AS (VALUES
    ('department_roster_team_amendments',
     ARRAY['id','facility_id','department_id','team_shift_id','replacement_team_id','revision','effective_at','recorded_at','actor_user_id','client_request_id','reason'],
     ARRAY['uuid'::regtype,'uuid','uuid','uuid','uuid','int8','timestamptz','timestamptz','uuid','uuid','text'], ARRAY[]::text[]),
    ('department_roster_team_amendment_members',
     ARRAY['id','facility_id','department_id','amendment_id','roster_membership_id','practitioner_id'],
     ARRAY['uuid'::regtype,'uuid','uuid','uuid','uuid','uuid'], ARRAY[]::text[]),
    ('department_roster_practitioner_windows',
     ARRAY['id','facility_id','department_id','duty_type_id','practitioner_id','team_shift_id','base_entry_id','amendment_member_id','starts_at','ends_at'],
     ARRAY['uuid'::regtype,'uuid','uuid','uuid','uuid','uuid','uuid','uuid','timestamptz','timestamptz'],
     ARRAY['team_shift_id','base_entry_id','amendment_member_id'])
), relations AS MATERIALIZED (
    SELECT *, to_regclass('public.'||name) AS oid FROM tables
), functions(name,body) AS (
    SELECT * FROM unnest($1::text[],$2::text[])
), keys(relation,kind,names) AS (VALUES
    ('department_roster_team_amendments','p',ARRAY['id']),
    ('department_roster_team_amendments','u',ARRAY['facility_id','department_id','id']),
    ('department_roster_team_amendments','u',ARRAY['facility_id','department_id','team_shift_id','revision']),
    ('department_roster_team_amendments','u',ARRAY['facility_id','client_request_id']),
    ('department_roster_team_amendment_members','p',ARRAY['id']),
    ('department_roster_team_amendment_members','u',ARRAY['facility_id','department_id','id']),
    ('department_roster_team_amendment_members','u',ARRAY['amendment_id','practitioner_id']),
    ('department_roster_practitioner_windows','p',ARRAY['id'])
), foreign_keys(relation, names, target, target_names, deferred) AS (VALUES
    ('department_roster_team_amendments',ARRAY['facility_id','department_id','team_shift_id'], 'department_roster_team_shifts',ARRAY['facility_id','department_id','id'],false),
    ('department_roster_team_amendments',ARRAY['facility_id','department_id','replacement_team_id'], 'department_roster_teams',ARRAY['facility_id','department_id','id'],false),
    ('department_roster_team_amendments',ARRAY['facility_id','actor_user_id'], 'users',ARRAY['facility_id','id'],false),
    ('department_roster_team_amendments',ARRAY['facility_id','client_request_id'], 'department_roster_commands',ARRAY['facility_id','client_request_id'],true),
    ('department_roster_team_amendment_members',ARRAY['facility_id','department_id','amendment_id'], 'department_roster_team_amendments',ARRAY['facility_id','department_id','id'],false),
    ('department_roster_team_amendment_members',ARRAY['facility_id','department_id','practitioner_id','roster_membership_id'], 'department_roster_memberships',ARRAY['facility_id','department_id','practitioner_id','id'],false),
    ('department_roster_practitioner_windows',ARRAY['facility_id','department_id','duty_type_id'], 'department_roster_duty_types',ARRAY['facility_id','department_id','id'],false),
    ('department_roster_practitioner_windows',ARRAY['facility_id','practitioner_id'], 'practitioner_profiles',ARRAY['facility_id','id'],false),
    ('department_roster_practitioner_windows',ARRAY['facility_id','department_id','team_shift_id'], 'department_roster_team_shifts',ARRAY['facility_id','department_id','id'],false),
    ('department_roster_practitioner_windows',ARRAY['facility_id','department_id','base_entry_id'], 'department_roster_entries',ARRAY['facility_id','department_id','id'],false),
    ('department_roster_practitioner_windows',ARRAY['facility_id','department_id','amendment_member_id'], 'department_roster_team_amendment_members',ARRAY['facility_id','department_id','id'],false)
), checks(relation, expression) AS (VALUES
    ('department_roster_team_amendments','(effective_at >= recorded_at)'),
    ('department_roster_team_amendments','((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 255))'),
    ('department_roster_team_amendments','((revision >= 1) AND (revision <= ''9007199254740991''::bigint))'),
    ('department_roster_practitioner_windows','(((base_entry_id IS NOT NULL) AND (base_entry_id = id) AND (amendment_member_id IS NULL)) OR ((base_entry_id IS NULL) AND (amendment_member_id IS NOT NULL) AND (amendment_member_id = id) AND (team_shift_id IS NOT NULL)))'),
    ('department_roster_practitioner_windows','((ends_at > starts_at) AND (ends_at <= (starts_at + ''26:00:00''::interval)))')
), indexes(name, relation, names, unique_key, predicate) AS (VALUES
    ('department_roster_team_amendment_shift_scope_idx','department_roster_team_shifts',ARRAY['facility_id','department_id','id'],true,NULL::text),
    ('department_roster_practitioner_windows_page_idx','department_roster_practitioner_windows',ARRAY['facility_id','department_id','starts_at','id'],false,NULL),
    ('department_roster_team_coverage_windows_idx','department_roster_practitioner_windows',ARRAY['facility_id','department_id','team_shift_id','ends_at','id'],false,'(team_shift_id IS NOT NULL)')
), triggers(relation,name,proc,kind,deferred,update_columns) AS (VALUES
    ('department_roster_entries','department_roster_project_publication','department_roster_project_publication',21,false,ARRAY['status','practitioner_id','duty_type_id','starts_at','ends_at']),
    ('department_roster_team_amendment_members','department_roster_validate_amendment_member','department_roster_validate_amendment_member',7,false,ARRAY[]::text[]),
    ('department_roster_team_amendments','department_roster_validate_amendment_commit','department_roster_validate_amendment_commit',5,true,ARRAY[]::text[]),
    ('department_roster_team_amendments','department_roster_validate_amendment_revision','department_roster_validate_amendment_revision',7,false,ARRAY[]::text[]),
    ('department_roster_practitioner_windows','department_roster_guard_practitioner_window','department_roster_guard_practitioner_window',31,false,ARRAY[]::text[]),
    ('department_roster_practitioner_windows','department_roster_practitioner_windows_no_truncate','department_roster_keep_history',34,false,ARRAY[]::text[]),
    ('department_roster_team_amendments','department_roster_team_amendments_keep_history','department_roster_keep_history',58,false,ARRAY[]::text[]),
    ('department_roster_team_amendment_members','department_roster_amendment_members_keep_history','department_roster_keep_history',58,false,ARRAY[]::text[])
), views(name,definition,dependencies) AS (VALUES
    ('department_roster_projected_entries',$3::text,ARRAY['public.department_roster_entries','public.department_roster_practitioner_windows','public.department_roster_team_amendment_members','public.department_roster_team_amendments']),
    ('department_roster_historical_entries',$4::text,ARRAY['public.department_roster_entries','public.department_roster_team_amendment_members','public.department_roster_team_amendments','public.department_roster_team_shifts'])
), actual_constraints AS MATERIALIZED (
    SELECT r.name AS relation,c.*,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n,i)
            JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.n ORDER BY k.i) AS names,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n,i)
            JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.n ORDER BY k.i) AS target_names
    FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid
    WHERE c.convalidated AND COALESCE((to_jsonb(c)->>'conenforced')::boolean,true)
), live_indexes AS MATERIALIZED (
    SELECT i.*, c.relname AS name, am.amname AS method,
        ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,i.indnkeyatts) k) AS names,
        pg_get_expr(i.indpred,i.indrelid) AS predicate
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam
    WHERE (i.indrelid IN (SELECT oid FROM relations) OR c.relname IN (SELECT name FROM indexes))
      AND c.relnamespace='public'::regnamespace AND c.relkind='i'
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate AND i.indnatts=i.indnkeyatts
      AND NOT EXISTS(SELECT 1 FROM unnest(i.indoption) AS option(bits) WHERE option.bits<>0)
)
SELECT
    EXISTS(SELECT 1 FROM relations WHERE oid IS NOT NULL)
    OR EXISTS(SELECT 1 FROM views WHERE to_regclass('public.'||name) IS NOT NULL)
    OR EXISTS(SELECT 1 FROM indexes WHERE to_regclass('public.'||name) IS NOT NULL)
    OR to_regclass('public.department_roster_effective_practitioner_excl') IS NOT NULL
    OR EXISTS(SELECT 1 FROM pg_trigger t JOIN triggers e ON t.tgname=e.name WHERE NOT t.tgisinternal)
    OR EXISTS(SELECT 1 FROM pg_proc p JOIN functions f ON p.proname=f.name
        WHERE p.pronamespace='public'::regnamespace AND f.name<>'department_roster_keep_history'),
    NOT EXISTS(SELECT 1 FROM relations r WHERE NOT EXISTS(
        SELECT 1 FROM pg_class c WHERE c.oid=r.oid AND c.relkind='r' AND c.relpersistence='p'
          AND NOT c.relrowsecurity AND NOT c.relispartition
          AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=cardinality(r.names)
          AND NOT EXISTS(SELECT 1 FROM unnest(r.names,r.kinds) WITH ORDINALITY e(name,kind,pos) WHERE NOT EXISTS(
              SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname=e.name AND a.attnum=e.pos AND a.atttypid=e.kind
                AND a.attnotnull=(e.name<>ALL(r.nullable)) AND a.atttypmod=-1 AND NOT a.attisdropped
                AND NOT a.atthasdef AND a.attgenerated='' AND a.attidentity=''))))
    AND NOT EXISTS(SELECT 1 FROM keys e WHERE NOT EXISTS(
        SELECT 1 FROM actual_constraints c JOIN live_indexes i ON i.indexrelid=c.conindid
        WHERE c.relation=e.relation AND c.contype::text=e.kind AND c.names=e.names
          AND NOT c.condeferrable AND NOT c.condeferred AND i.indisunique AND i.indisprimary=(e.kind='p')
          AND i.method='btree' AND i.indexprs IS NULL AND i.predicate IS NULL))
    AND NOT EXISTS(SELECT 1 FROM foreign_keys e WHERE NOT EXISTS(
        SELECT 1 FROM actual_constraints c WHERE c.relation=e.relation AND c.contype='f' AND c.names=e.names
          AND c.confrelid=to_regclass('public.'||e.target) AND c.target_names=e.target_names
          AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s'
          AND c.condeferrable=e.deferred AND c.condeferred=e.deferred))
    AND NOT EXISTS(SELECT 1 FROM checks e WHERE NOT EXISTS(
        SELECT 1 FROM actual_constraints c WHERE c.relation=e.relation AND c.contype='c' AND NOT c.connoinherit
          AND pg_get_expr(c.conbin,c.conrelid)=e.expression))
    AND NOT EXISTS(SELECT 1 FROM indexes e WHERE NOT EXISTS(
        SELECT 1 FROM live_indexes i WHERE i.name=e.name AND i.indrelid=to_regclass('public.'||e.relation)
          AND i.method='btree' AND i.names=e.names AND i.indisunique=e.unique_key
          AND NOT i.indisprimary AND NOT i.indisexclusion AND i.indexprs IS NULL AND i.predicate IS NOT DISTINCT FROM e.predicate))
    AND EXISTS(SELECT 1 FROM actual_constraints c JOIN live_indexes i ON i.indexrelid=c.conindid
        WHERE c.relation='department_roster_practitioner_windows' AND c.contype='x'
          AND c.conname='department_roster_effective_practitioner_excl' AND i.name=c.conname
          AND c.names=ARRAY['facility_id','practitioner_id'] AND NOT c.condeferrable AND NOT c.condeferred
          AND i.method='gist' AND i.indisexclusion AND i.predicate IS NULL
          AND i.names=ARRAY['facility_id','practitioner_id','tstzrange(starts_at, ends_at, ''[)''::text)']
          AND c.conexclop=ARRAY['=(uuid,uuid)'::regoperator::oid,'=(uuid,uuid)'::regoperator::oid,
                                '&&(anyrange,anyrange)'::regoperator::oid]
          AND ARRAY(SELECT cl.opcname::text FROM unnest(i.indclass) WITH ORDINALITY k(oid,pos)
              JOIN pg_opclass cl ON cl.oid=k.oid WHERE cl.opcmethod=(SELECT oid FROM pg_am WHERE amname='gist')
               AND ((cl.opcname='range_ops' AND cl.opcnamespace='pg_catalog'::regnamespace)
                OR EXISTS(SELECT 1 FROM pg_depend d JOIN pg_extension ext ON ext.oid=d.refobjid
                   WHERE d.classid='pg_opclass'::regclass AND d.objid=cl.oid AND d.refclassid='pg_extension'::regclass
                     AND d.deptype='e' AND ext.extname='btree_gist')) ORDER BY k.pos)
               =ARRAY['gist_uuid_ops','gist_uuid_ops','range_ops'])
    AND NOT EXISTS(SELECT 1 FROM triggers e WHERE NOT EXISTS(
        SELECT 1 FROM pg_trigger t WHERE t.tgname=e.name AND t.tgrelid=to_regclass('public.'||e.relation)
          AND t.tgfoid=to_regprocedure('public.'||e.proc||'()') AND t.tgtype=e.kind AND NOT t.tgisinternal
          AND t.tgenabled IN ('O','A') AND t.tgdeferrable=e.deferred AND t.tginitdeferred=e.deferred
          AND (t.tgconstraint<>0)=e.deferred AND t.tgqual IS NULL AND t.tgnargs=0
          AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
          AND ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY k(n,i)
              JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.n AND NOT a.attisdropped ORDER BY k.i)=e.update_columns))
    AND NOT EXISTS(SELECT 1 FROM functions e WHERE NOT EXISTS(
        SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
        WHERE p.pronamespace='public'::regnamespace AND p.proname=e.name AND p.pronargs=0
          AND p.prorettype='trigger'::regtype AND l.lanname='plpgsql' AND p.prokind='f'
          AND p.provolatile='v' AND p.proparallel='u' AND p.proconfig IS NULL
          AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset AND p.prosrc=e.body))
    AND NOT EXISTS(SELECT 1 FROM views e WHERE NOT EXISTS(
        SELECT 1 FROM pg_class v JOIN pg_rewrite r ON r.ev_class=v.oid
        WHERE v.oid=to_regclass('public.'||e.name) AND v.relkind='v' AND v.relpersistence='p' AND v.reloptions IS NULL
          AND r.rulename='_RETURN' AND r.ev_type='1' AND r.is_instead AND r.ev_enabled IN ('O','A')
          AND regexp_replace(replace(pg_get_viewdef(v.oid,false),'public.',''),'[[:space:]]','','g')
              =regexp_replace(e.definition,'[[:space:]]','','g')
          AND ARRAY(SELECT DISTINCT n.nspname||'.'||c.relname FROM pg_depend d
              JOIN pg_class c ON c.oid=d.refobjid JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE d.classid='pg_rewrite'::regclass AND d.objid=r.oid AND d.refclassid='pg_class'::regclass
                AND c.oid<>v.oid ORDER BY 1)=e.dependencies))
"#;
