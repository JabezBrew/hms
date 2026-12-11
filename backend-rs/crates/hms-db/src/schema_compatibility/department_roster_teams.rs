//! Epoch 053 changes published roster coverage from distinct shifts to exact teams.
use super::{
    committed_checksum, CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH,
    DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH, DEPARTMENT_ROSTER_TEAMS_BREAKING_EPOCH,
    PUBLISHED_TEAM_ROSTER_AMENDMENTS_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    // Epoch 057 replaces the root's unconditional day uniqueness with a
    // live claim. Never accept the changed 053 layout from objects alone.
    let (supersession, amendments) = if history {
        let rows: Vec<(i64, bool, Vec<u8>)> = sqlx::query_as(
            "SELECT version,success,checksum FROM public._sqlx_migrations WHERE version IN ($1,$2)",
        )
        .bind(DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH)
        .bind(PUBLISHED_TEAM_ROSTER_AMENDMENTS_BREAKING_EPOCH)
        .fetch_all(&mut **tx)
        .await?;
        let committed = |version| {
            rows.iter().any(|(stored, success, checksum)| {
                *stored == version && *success && committed_checksum(version, checksum)
            })
        };
        (
            committed(DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH),
            committed(PUBLISHED_TEAM_ROSTER_AMENDMENTS_BREAKING_EPOCH),
        )
    } else {
        (false, false)
    };
    let (any, complete, legacy): (bool, bool, bool) = sqlx::query_as(LAYOUT)
        .bind(supersession)
        .bind(amendments)
        .fetch_one(&mut **tx)
        .await?;
    let epoch = DEPARTMENT_ROSTER_TEAMS_BREAKING_EPOCH;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(epoch)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    match (applied, any, complete) {
        (None, false, false)
            if predecessor < CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH || legacy =>
        {
            Ok(predecessor)
        }
        (Some((true, checksum)), true, true)
            if predecessor == CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH
                && committed_checksum(epoch, &checksum)
                && exact_trigger_bodies(tx).await? =>
        {
            Ok(epoch)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_trigger_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    const BASE: &str = include_str!("../../../../migrations/202612100037_department_rosters.sql");
    const TEAMS: &str =
        include_str!("../../../../migrations/202612100053_department_roster_teams.sql");
    let sources = [
        ("department_roster_keep_history", BASE),
        ("department_roster_team_publication_guard", TEAMS),
    ];
    let mut expected = std::collections::BTreeMap::new();
    for (name, source) in sources {
        let prefix = format!("CREATE FUNCTION {name}()");
        let Some(body) = source
            .split_once(&prefix)
            .and_then(|(_, tail)| tail.split("$$").nth(1))
        else {
            return Ok(false);
        };
        expected.insert(name, body);
    }
    let actual: Vec<(String, String)> = sqlx::query_as(
        "SELECT p.proname::text,p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
         WHERE p.pronamespace='public'::regnamespace AND p.proname::text=ANY($1)
           AND p.pronargs=0 AND p.prorettype='trigger'::regtype AND l.lanname='plpgsql'
           AND p.prokind='f' AND p.provolatile='v' AND p.proparallel='u'
           AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL",
    )
    .bind(expected.keys().copied().collect::<Vec<_>>())
    .fetch_all(&mut **tx)
    .await?;
    Ok(actual.len() == expected.len()
        && actual
            .into_iter()
            .all(|(name, body)| expected.get(name.as_str()) == Some(&body.as_str())))
}

const LAYOUT: &str = r#"
WITH relations(label,oid) AS (
    VALUES
      ('teams',to_regclass('public.department_roster_teams')),
      ('memberships',to_regclass('public.department_roster_memberships')),
      ('shifts',to_regclass('public.department_roster_team_shifts')),
      ('entries',to_regclass('public.department_roster_entries')),
      ('overrides',to_regclass('public.department_roster_overrides')),
      ('commands',to_regclass('public.department_roster_commands'))
),
new_tables(label,width) AS (VALUES ('teams',7),('memberships',10),('shifts',12)),
cols(label,name,kind,required,expected_default) AS (
    VALUES
      ('teams','id','uuid'::regtype,true,NULL::text),
      ('teams','facility_id','uuid'::regtype,true,NULL),
      ('teams','department_id','uuid'::regtype,true,NULL),
      ('teams','code','text'::regtype,true,NULL),
      ('teams','name','text'::regtype,true,NULL),
      ('teams','created_by_user_id','uuid'::regtype,true,NULL),
      ('teams','created_at','timestamptz'::regtype,true,'clock_timestamp()'),
      ('memberships','id','uuid'::regtype,true,NULL),
      ('memberships','facility_id','uuid'::regtype,true,NULL),
      ('memberships','department_id','uuid'::regtype,true,NULL),
      ('memberships','team_id','uuid'::regtype,false,NULL),
      ('memberships','practitioner_id','uuid'::regtype,true,NULL),
      ('memberships','effective_from','date'::regtype,true,NULL),
      ('memberships','effective_through','date'::regtype,false,NULL),
      ('memberships','version','int8'::regtype,true,'1'),
      ('memberships','created_by_user_id','uuid'::regtype,true,NULL),
      ('memberships','created_at','timestamptz'::regtype,true,'clock_timestamp()'),
      ('shifts','id','uuid'::regtype,true,NULL),
      ('shifts','facility_id','uuid'::regtype,true,NULL),
      ('shifts','department_id','uuid'::regtype,true,NULL),
      ('shifts','team_id','uuid'::regtype,true,NULL),
      ('shifts','duty_type_id','uuid'::regtype,true,NULL),
      ('shifts','roster_date','date'::regtype,true,NULL),
      ('shifts','utc_offset_minutes','int2'::regtype,true,NULL),
      ('shifts','starts_at','timestamptz'::regtype,true,NULL),
      ('shifts','ends_at','timestamptz'::regtype,true,NULL),
      ('shifts','source','text'::regtype,true,NULL),
      ('shifts','created_at','timestamptz'::regtype,true,'clock_timestamp()'),
      ('shifts','created_by_user_id','uuid'::regtype,true,NULL),
      ('entries','team_shift_id','uuid'::regtype,false,NULL),
      ('entries','roster_membership_id','uuid'::regtype,false,NULL),
      ('entries','facility_id','uuid'::regtype,true,NULL),
      ('entries','department_id','uuid'::regtype,true,NULL),
      ('entries','practitioner_id','uuid'::regtype,true,NULL),
      ('entries','duty_type_id','uuid'::regtype,true,NULL),
      ('entries','starts_at','timestamptz'::regtype,true,NULL),
      ('entries','ends_at','timestamptz'::regtype,true,NULL),
      ('entries','status','text'::regtype,true,'''draft''::text'),
      ('entries','source','text'::regtype,true,'''manual''::text'),
      ('entries','version','int8'::regtype,true,'1')
),
expected_keys(label,kind,keys) AS (
    VALUES
      ('teams','p',ARRAY['id']),('teams','u',ARRAY['facility_id','department_id','id']),
      ('teams','u',ARRAY['facility_id','department_id','code']),
      ('memberships','p',ARRAY['id']),('memberships','u',ARRAY['facility_id','department_id','practitioner_id','id']),
      ('shifts','p',ARRAY['id']),
      ('shifts','u',ARRAY['facility_id','department_id','duty_type_id','starts_at','ends_at','source','id']),
      ('entries','p',ARRAY['id']),('entries','u',ARRAY['facility_id','department_id','id']),
      ('commands','p',ARRAY['facility_id','client_request_id'])
),
expected_fks(label,keys,target,target_keys) AS (
    VALUES
      ('teams',ARRAY['facility_id','department_id'],'organization_units',ARRAY['facility_id','id']),
      ('teams',ARRAY['facility_id','created_by_user_id'],'users',ARRAY['facility_id','id']),
      ('memberships',ARRAY['facility_id','department_id'],'organization_units',ARRAY['facility_id','id']),
      ('memberships',ARRAY['facility_id','department_id','team_id'],'department_roster_teams',ARRAY['facility_id','department_id','id']),
      ('memberships',ARRAY['facility_id','practitioner_id'],'practitioner_profiles',ARRAY['facility_id','id']),
      ('memberships',ARRAY['facility_id','created_by_user_id'],'users',ARRAY['facility_id','id']),
      ('shifts',ARRAY['facility_id','department_id','team_id'],'department_roster_teams',ARRAY['facility_id','department_id','id']),
      ('shifts',ARRAY['facility_id','department_id','duty_type_id'],'department_roster_duty_types',ARRAY['facility_id','department_id','id']),
      ('shifts',ARRAY['facility_id','created_by_user_id'],'users',ARRAY['facility_id','id']),
      ('entries',ARRAY['facility_id','practitioner_id'],'practitioner_profiles',ARRAY['facility_id','id']),
      ('entries',ARRAY['facility_id','department_id','practitioner_id','roster_membership_id'],
                 'department_roster_memberships',ARRAY['facility_id','department_id','practitioner_id','id']),
      ('entries',ARRAY['facility_id','department_id','duty_type_id','starts_at','ends_at','source','team_shift_id'],
                 'department_roster_team_shifts',ARRAY['facility_id','department_id','duty_type_id','starts_at','ends_at','source','id'])
),
expected_checks(label,name,expression) AS (
    VALUES
      ('teams','department_roster_teams_code_check',
       '(code ~ ''^[A-Z0-9_-]{1,40}$''::text)'),
      ('teams','department_roster_teams_name_check',
       '((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120))'),
      ('memberships','department_roster_memberships_check',
       '((effective_through IS NULL) OR (effective_through >= effective_from))'),
      ('memberships','department_roster_memberships_version_check',
       '((version >= 1) AND (version <= ''9007199254740991''::bigint))'),
      ('shifts','department_roster_team_shifts_check',
       '((ends_at > starts_at) AND (ends_at <= (starts_at + ''26:00:00''::interval)))'),
      ('shifts','department_roster_team_shifts_check1',
       '((((starts_at AT TIME ZONE ''UTC''::text) + make_interval(mins => (utc_offset_minutes)::integer)))::date = roster_date)'),
      ('shifts','department_roster_team_shifts_source_check',
       '(source = ANY (ARRAY[''generated''::text, ''imported''::text]))'),
      ('shifts','department_roster_team_shifts_utc_offset_minutes_check',
       '((utc_offset_minutes >= ''-840''::integer) AND (utc_offset_minutes <= 840))'),
      ('entries','department_roster_entries_status_check',
       '(status = ANY (ARRAY[''draft''::text, ''published''::text]))'),
      ('entries','department_roster_entries_check1',
       '(((status = ''published''::text) AND (published_by_user_id IS NOT NULL) AND (published_at IS NOT NULL)) OR ((status = ''draft''::text) AND (published_by_user_id IS NULL) AND (published_at IS NULL)))'),
      ('entries','department_roster_entry_team_source_check',
       '(((team_shift_id IS NULL) AND (roster_membership_id IS NULL) AND (source = ANY (ARRAY[''manual''::text, ''override''::text]))) OR ((team_shift_id IS NOT NULL) AND (roster_membership_id IS NOT NULL) AND (source = ANY (ARRAY[''generated''::text, ''imported''::text]))))')
),
expected_indexes(label,name,keys,unique_key,predicate) AS (
    VALUES
      ('teams','department_roster_teams_page_idx',ARRAY['facility_id','department_id','created_at','id'],false,NULL::text),
      ('memberships','department_roster_memberships_page_idx',ARRAY['facility_id','department_id','created_at','id'],false,NULL),
      ('memberships','department_roster_team_memberships_lookup_idx',ARRAY['facility_id','department_id','team_id','effective_from','practitioner_id'],
        false,'(team_id IS NOT NULL)'),
      ('entries','department_roster_team_shift_practitioners_idx',ARRAY['team_shift_id','practitioner_id'],
        true,'(team_shift_id IS NOT NULL)')
),
expected_exclusions(label,name,keys,ops,classes,predicate) AS (
    VALUES
      ('entries','department_roster_distinct_duty_start_excl',
       ARRAY['facility_id','department_id','duty_type_id','starts_at','COALESCE(team_shift_id, id)'],
       ARRAY['=','=','=','=','<>'],ARRAY['gist_uuid_ops','gist_uuid_ops','gist_uuid_ops','gist_timestamptz_ops','gist_uuid_ops'],NULL::text),
      ('entries','department_roster_distinct_published_duty_excl',
       ARRAY['facility_id','department_id','duty_type_id','tstzrange(starts_at, ends_at, ''[)''::text)','COALESCE(team_shift_id, id)'],
       ARRAY['=','=','=','&&','<>'],ARRAY['gist_uuid_ops','gist_uuid_ops','gist_uuid_ops','range_ops','gist_uuid_ops'],
       '(status = ''published''::text)'),
      ('entries',NULL,
       ARRAY['facility_id','practitioner_id','tstzrange(starts_at, ends_at, ''[)''::text)'],
       ARRAY['=','=','&&'],ARRAY['gist_uuid_ops','gist_uuid_ops','range_ops'],'(status = ''published''::text)'),
      ('memberships',NULL,
       ARRAY['facility_id','department_id','practitioner_id','COALESCE(team_id, ''00000000-0000-0000-0000-000000000000''::uuid)',
             'daterange(effective_from, effective_through, ''[]''::text)'],
       ARRAY['=','=','=','=','&&'],ARRAY['gist_uuid_ops','gist_uuid_ops','gist_uuid_ops','gist_uuid_ops','range_ops'],NULL)
),
expected_triggers(label,name,function_name,kind,deferred) AS (
    VALUES
      ('entries','department_roster_team_publication_guard','department_roster_team_publication_guard()',21,true),
      ('shifts','department_roster_team_shifts_keep_history','department_roster_keep_history()',58,false),
      ('commands','department_roster_keep_command_history','department_roster_keep_history()',58,false),
      ('overrides','department_roster_keep_override_history','department_roster_keep_history()',58,false)
),
actual_constraints AS MATERIALIZED (
    SELECT r.label,c.*,
       ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,ord)
               JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord) AS keys,
       ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,ord)
               JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord) AS target_keys
    FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid
    WHERE COALESCE((to_jsonb(c)->>'conenforced')::boolean,true)
),
live_indexes AS MATERIALIZED (
    SELECT r.label,idx.relname,idx.oid,am.amname,i.indrelid,i.indisunique,i.indisprimary,
           i.indimmediate,i.indisexclusion,
           ARRAY(SELECT pg_get_indexdef(idx.oid,pos,true) FROM generate_series(1,i.indnkeyatts) pos) AS keys,
           ARRAY(SELECT cl.opcname::text FROM unnest(i.indclass) WITH ORDINALITY key(oid,ord)
                  JOIN pg_opclass cl ON cl.oid=key.oid
                  WHERE cl.opcmethod=am.oid
                    AND ((cl.opcname='range_ops' AND cl.opcnamespace='pg_catalog'::regnamespace)
                      OR EXISTS (SELECT 1 FROM pg_depend dep JOIN pg_extension ext ON ext.oid=dep.refobjid
                        WHERE dep.classid='pg_opclass'::regclass AND dep.objid=cl.oid AND dep.objsubid=0
                          AND dep.refclassid='pg_extension'::regclass AND dep.deptype='e'
                          AND ext.extname='btree_gist' AND ext.extnamespace=cl.opcnamespace))
                  ORDER BY key.ord) AS classes,
           pg_get_expr(i.indpred,i.indrelid) AS predicate
    FROM relations r JOIN pg_index i ON i.indrelid=r.oid
    JOIN pg_class idx ON idx.oid=i.indexrelid JOIN pg_am am ON am.oid=idx.relam
    WHERE idx.relnamespace='public'::regnamespace AND idx.relkind='i'
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indnatts=i.indnkeyatts
      AND NOT EXISTS(SELECT 1 FROM unnest(i.indoption) AS option(bits) WHERE option.bits<>0)
),
live_exclusions AS MATERIALIZED (
    SELECT c.label,c.conname,i.keys,
           ARRAY(SELECT op.oprname::text FROM unnest(c.conexclop) WITH ORDINALITY key(oid,ord)
                  JOIN pg_operator op ON op.oid=key.oid
                  WHERE op.oprnamespace='pg_catalog'::regnamespace ORDER BY key.ord) AS ops,
           i.classes,i.predicate
    FROM actual_constraints c JOIN live_indexes i ON i.oid=c.conindid AND i.label=c.label
    WHERE c.contype='x' AND c.convalidated AND NOT c.condeferrable AND NOT c.condeferred
      AND i.amname='gist' AND i.indisexclusion AND NOT i.indisunique AND i.indimmediate
),
legacy AS (
    SELECT EXISTS(SELECT 1 FROM actual_constraints
      WHERE label='entries' AND contype='u' AND convalidated AND NOT condeferrable
        AND keys=ARRAY['facility_id','department_id','duty_type_id','starts_at'])
      AND EXISTS(SELECT 1 FROM live_exclusions
      WHERE label='entries' AND keys=ARRAY['facility_id','department_id','duty_type_id','tstzrange(starts_at, ends_at, ''[)''::text)']
        AND ops=ARRAY['=','=','=','&&'] AND predicate='(status = ''published''::text)')
      AND EXISTS(SELECT 1 FROM actual_constraints
      WHERE label='entries' AND contype='c' AND convalidated AND NOT connoinherit
        AND pg_get_expr(conbin,conrelid)='(source = ANY (ARRAY[''manual''::text, ''override''::text]))')
      AND EXISTS(SELECT 1 FROM live_exclusions
      WHERE label='entries' AND keys=ARRAY['facility_id','practitioner_id','tstzrange(starts_at, ends_at, ''[)''::text)']
        AND ops=ARRAY['=','=','&&'] AND predicate='(status = ''published''::text)') AS complete
)
SELECT
    EXISTS(SELECT 1 FROM relations r JOIN new_tables t USING(label) WHERE r.oid IS NOT NULL)
    OR EXISTS(SELECT 1 FROM pg_attribute a JOIN relations r ON a.attrelid=r.oid
                  WHERE r.label='entries' AND a.attname IN('team_shift_id','roster_membership_id') AND NOT a.attisdropped)
    OR EXISTS(SELECT 1 FROM expected_indexes x WHERE to_regclass('public.'||x.name) IS NOT NULL)
    OR EXISTS(SELECT 1 FROM pg_constraint c WHERE c.connamespace='public'::regnamespace
         AND c.conname IN ('department_roster_entry_membership_fk','department_roster_entry_team_shift_fk',
             'department_roster_entry_team_source_check','department_roster_distinct_duty_start_excl','department_roster_distinct_published_duty_excl'))
    OR EXISTS(SELECT 1 FROM pg_trigger g WHERE NOT g.tgisinternal
         AND g.tgrelid IN (SELECT oid FROM relations)
         AND g.tgname IN('department_roster_team_publication_guard','department_roster_team_shifts_keep_history'))
    OR to_regprocedure('public.department_roster_team_publication_guard()') IS NOT NULL
    AS present,
    NOT EXISTS (
        SELECT 1 FROM new_tables t JOIN relations r USING(label)
        WHERE NOT EXISTS(SELECT 1 FROM pg_class p WHERE p.oid=r.oid AND p.relkind='r' AND p.relpersistence='p')
          OR (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped)<>t.width
    )
    AND NOT EXISTS (
        SELECT 1 FROM cols c JOIN relations r USING(label)
        WHERE NOT EXISTS(
            SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
            WHERE a.attrelid=r.oid AND a.attname=c.name AND a.atttypid=c.kind AND a.attnotnull=c.required
              AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
              AND a.atttypmod=-1 AND a.atthasdef=(c.expected_default IS NOT NULL)
              AND pg_get_expr(d.adbin,d.adrelid) IS NOT DISTINCT FROM c.expected_default
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM expected_keys e
        WHERE NOT EXISTS(
            SELECT 1 FROM actual_constraints c JOIN live_indexes i ON i.oid=c.conindid AND i.label=c.label
            WHERE c.label=e.label AND c.contype::text=e.kind AND c.keys=e.keys
              AND c.convalidated AND NOT c.condeferrable AND NOT c.condeferred
              AND i.indisunique AND i.indimmediate AND i.indisprimary=(e.kind='p')
              AND i.amname='btree' AND i.keys=e.keys AND i.predicate IS NULL
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM expected_fks e
        WHERE NOT EXISTS(
            SELECT 1 FROM actual_constraints c
            WHERE c.label=e.label AND c.contype='f' AND c.convalidated
              AND c.confrelid=to_regclass('public.'||e.target)
              AND c.keys=e.keys AND c.target_keys=e.target_keys
              AND NOT c.condeferrable AND NOT c.condeferred
              AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s'
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM expected_checks e
        WHERE NOT EXISTS(
            SELECT 1 FROM actual_constraints c
            WHERE c.label=e.label AND c.conname=e.name AND c.contype='c'
              AND c.convalidated AND NOT c.connoinherit
              AND pg_get_expr(c.conbin,c.conrelid)=e.expression
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM expected_indexes e
        WHERE NOT EXISTS(
            SELECT 1 FROM live_indexes i
            WHERE i.label=e.label AND i.relname=e.name AND i.keys=e.keys
              AND i.indisunique=e.unique_key AND NOT i.indisprimary
              AND i.amname='btree' AND i.indimmediate AND i.predicate IS NOT DISTINCT FROM e.predicate
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM expected_exclusions e
        WHERE (NOT $2::bool OR e.label<>'entries' OR e.name IS NOT NULL)
          AND NOT EXISTS(
            SELECT 1 FROM live_exclusions x
            WHERE x.label=e.label AND (e.name IS NULL OR x.conname=e.name)
              AND x.keys=e.keys AND x.ops=e.ops AND x.classes=e.classes
              AND x.predicate IS NOT DISTINCT FROM e.predicate
        )
    )
    AND (SELECT count(*) FROM actual_constraints WHERE label IN ('entries','memberships') AND contype='x')
        = CASE WHEN $2::bool THEN 3 ELSE 4 END
    AND EXISTS (
        SELECT 1 FROM actual_constraints c JOIN live_indexes i ON i.oid=c.conindid AND i.label=c.label
        WHERE c.label='shifts' AND c.contype='u' AND c.convalidated AND NOT c.condeferrable
          AND i.indisunique AND i.indimmediate AND i.amname='btree' AND i.predicate IS NULL
          AND c.keys=ARRAY['facility_id','department_id','duty_type_id','roster_date']
          AND i.keys=c.keys
    ) = NOT $1::bool
    AND (SELECT count(*) FROM actual_constraints WHERE label='entries' AND contype='u')=1
    AND NOT EXISTS (
        SELECT 1 FROM expected_triggers e JOIN relations r USING(label)
        WHERE NOT EXISTS(
            SELECT 1 FROM pg_trigger g
            WHERE g.tgrelid=r.oid AND g.tgname=e.name AND g.tgtype=e.kind
              AND g.tgfoid=to_regprocedure('public.'||e.function_name)
              AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
              AND g.tgdeferrable=e.deferred AND g.tginitdeferred=e.deferred AND (g.tgconstraint<>0)=e.deferred
              AND g.tgnargs=0 AND g.tgqual IS NULL AND cardinality(g.tgattr::smallint[])=0
        )
    )
    AS complete,
    (SELECT complete FROM legacy) AS legacy
"#;
