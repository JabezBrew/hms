//! Epoch 057 separates immutable reviewed team shifts from live duty/date claims.
use super::{
    committed_checksum, DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH,
    STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

const LABORATORY_ORDER_CLINICAL_NOTES_MIGRATION: i64 = 202612100056;

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let (any, complete): (bool, bool) = sqlx::query_as(LAYOUT).fetch_one(&mut **tx).await?;
    let epoch = DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH;
    let mut applied = Vec::new();
    if history {
        applied = sqlx::query_as::<_, (i64, bool, Vec<u8>)>(
            "SELECT version,success,checksum FROM public._sqlx_migrations WHERE version IN ($1,$2) ORDER BY version",
        )
        .bind(LABORATORY_ORDER_CLINICAL_NOTES_MIGRATION)
        .bind(epoch)
        .fetch_all(&mut **tx)
        .await?;
    }
    let supersession = applied.iter().find(|(version, _, _)| *version == epoch);
    match (supersession, any, complete) {
        (None, false, false) => Ok(predecessor),
        (Some((_, true, checksum)), true, true)
            if predecessor == STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH
                && committed_checksum(epoch, checksum)
                && applied.iter().any(|(version, success, checksum)| {
                    *version == LABORATORY_ORDER_CLINICAL_NOTES_MIGRATION
                        && *success
                        && committed_checksum(*version, checksum)
                })
                && exact_trigger_bodies(tx).await? =>
        {
            Ok(epoch)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_trigger_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let source = include_str!(
        "../../../../migrations/202612100057_department_roster_draft_supersession.sql"
    );
    let mut expected = std::collections::BTreeMap::new();
    for definition in source.split("CREATE FUNCTION ").skip(1) {
        let Some((name, rest)) = definition.split_once('(') else {
            return Ok(false);
        };
        let Some(body) = rest.split("$$").nth(1) else {
            return Ok(false);
        };
        expected.insert(name, body);
    }
    if expected.len() != 5 {
        return Ok(false);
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
WITH objects(label,oid) AS (VALUES
    ('claims',to_regclass('public.department_roster_team_shift_claims')),
    ('cancellations',to_regclass('public.department_roster_team_draft_cancellations')),
    ('shifts',to_regclass('public.department_roster_team_shifts')),
    ('entries',to_regclass('public.department_roster_entries'))
),
columns(label,name,kind,expected_default) AS (VALUES
    ('claims','facility_id','uuid'::regtype,NULL::text),('claims','department_id','uuid'::regtype,NULL),
    ('claims','duty_type_id','uuid'::regtype,NULL),('claims','roster_date','date'::regtype,NULL),
    ('claims','team_shift_id','uuid'::regtype,NULL),
    ('cancellations','team_shift_id','uuid'::regtype,NULL),('cancellations','facility_id','uuid'::regtype,NULL),
    ('cancellations','department_id','uuid'::regtype,NULL),('cancellations','duty_type_id','uuid'::regtype,NULL),
    ('cancellations','roster_date','date'::regtype,NULL),('cancellations','client_request_id','uuid'::regtype,NULL),
    ('cancellations','actor_user_id','uuid'::regtype,NULL),('cancellations','reviewed_entries','jsonb'::regtype,NULL),
    ('cancellations','reason','text'::regtype,NULL),
    ('cancellations','cancelled_at','timestamptz'::regtype,'clock_timestamp()')
),
keys(label,kind,names) AS (VALUES
    ('claims','p',ARRAY['facility_id','department_id','duty_type_id','roster_date']),
    ('claims','u',ARRAY['team_shift_id']),
    ('cancellations','p',ARRAY['team_shift_id']),
    ('cancellations','u',ARRAY['facility_id','client_request_id'])
),
fks(label,name,names,target,target_names,deferred) AS (VALUES
    ('claims','department_roster_live_claim_source_fk',ARRAY['facility_id','department_id','duty_type_id','roster_date','team_shift_id'],
        'department_roster_team_shifts',ARRAY['facility_id','department_id','duty_type_id','roster_date','id'],false),
    ('cancellations','department_roster_draft_cancel_source_fk',ARRAY['facility_id','department_id','duty_type_id','roster_date','team_shift_id'],
        'department_roster_team_shifts',ARRAY['facility_id','department_id','duty_type_id','roster_date','id'],false),
    ('cancellations','department_roster_draft_cancel_actor_fk',ARRAY['facility_id','actor_user_id'],
        'users',ARRAY['facility_id','id'],false),
    ('cancellations','department_roster_draft_cancel_receipt_fk',ARRAY['facility_id','client_request_id'],
        'department_roster_commands',ARRAY['facility_id','client_request_id'],true)
),
checks(name,expression) AS (VALUES
    ('department_roster_draft_cancel_review_check',
        '((jsonb_typeof(reviewed_entries) = ''array''::text) AND ((jsonb_array_length(reviewed_entries) >= 1) AND (jsonb_array_length(reviewed_entries) <= 25)))'),
    ('department_roster_draft_cancel_reason_check',
        '((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 255))')
),
triggers(label,name,fn,kind,deferred) AS (VALUES
    ('shifts','department_roster_team_claim_insert','department_roster_claim_team_shift()',5,false),
    ('claims','department_roster_live_claim_guard','department_roster_guard_live_claim()',31,false),
    ('claims','department_roster_live_claim_no_truncate','department_roster_keep_history()',34,false),
    ('entries','department_roster_team_entry_guard','department_roster_guard_team_draft_entries()',31,false),
    ('entries','department_roster_team_entry_no_truncate','department_roster_keep_history()',34,false),
    ('cancellations','department_roster_draft_cancellation_review','department_roster_verify_draft_cancellation()',7,false),
    ('cancellations','department_roster_draft_cancellation_keep_history','department_roster_keep_history()',58,false),
    ('cancellations','department_roster_draft_cancellation_receipt','department_roster_require_draft_cancellation_receipt()',5,true)
),
actual_constraints AS MATERIALIZED (
    SELECT o.label,c.*,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY n(num,ord)
              JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=n.num ORDER BY n.ord) AS names,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY n(num,ord)
              JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=n.num ORDER BY n.ord) AS target_names
    FROM objects o JOIN pg_constraint c ON c.conrelid=o.oid
    WHERE c.convalidated AND COALESCE((to_jsonb(c)->>'conenforced')::boolean,true)
)
SELECT
    EXISTS (SELECT 1 FROM objects WHERE label IN ('claims','cancellations') AND oid IS NOT NULL)
    OR to_regclass('public.department_roster_team_shift_claim_scope_idx') IS NOT NULL
    OR EXISTS (SELECT 1 FROM pg_trigger g JOIN triggers t ON g.tgname=t.name
               WHERE NOT g.tgisinternal)
    OR EXISTS (SELECT 1 FROM triggers t WHERE t.fn<>'department_roster_keep_history()'
               AND to_regprocedure('public.'||t.fn) IS NOT NULL),
    NOT EXISTS (SELECT 1 FROM objects o WHERE o.label IN ('claims','cancellations')
                AND NOT EXISTS(SELECT 1 FROM pg_class r WHERE r.oid=o.oid AND r.relkind='r' AND r.relpersistence='p'))
    AND NOT EXISTS (
        SELECT 1 FROM objects o WHERE o.label IN ('claims','cancellations')
          AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=o.oid AND a.attnum>0 AND NOT a.attisdropped)
              <> CASE o.label WHEN 'claims' THEN 5 ELSE 10 END
    )
    AND NOT EXISTS (
        SELECT 1 FROM columns e JOIN objects o USING(label)
        WHERE NOT EXISTS (
            SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d ON (d.adrelid,d.adnum)=(a.attrelid,a.attnum)
            WHERE a.attrelid=o.oid AND a.attname=e.name AND a.atttypid=e.kind AND a.attnotnull
              AND a.atttypmod=-1 AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
              AND a.atthasdef=(e.expected_default IS NOT NULL)
              AND pg_get_expr(d.adbin,d.adrelid) IS NOT DISTINCT FROM e.expected_default
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM keys e WHERE NOT EXISTS(
            SELECT 1 FROM actual_constraints c JOIN pg_index i ON i.indexrelid=c.conindid
            JOIN pg_class r ON r.oid=i.indexrelid JOIN pg_am am ON am.oid=r.relam
            WHERE c.label=e.label AND c.contype::text=e.kind AND c.names=e.names
              AND NOT c.condeferrable AND NOT c.condeferred
              AND i.indisunique AND i.indisprimary=(e.kind='p') AND i.indimmediate
              AND i.indisvalid AND i.indisready AND i.indislive AND i.indnatts=i.indnkeyatts
              AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname='btree'
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM fks e WHERE NOT EXISTS(
            SELECT 1 FROM actual_constraints c WHERE c.label=e.label AND c.conname=e.name
              AND c.contype='f' AND c.names=e.names AND c.target_names=e.target_names
              AND c.confrelid=to_regclass('public.'||e.target)
              AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s'
              AND c.condeferrable=e.deferred AND c.condeferred=e.deferred
        )
    )
    AND NOT EXISTS (
        SELECT 1 FROM checks e WHERE NOT EXISTS(
            SELECT 1 FROM actual_constraints c WHERE c.label='cancellations' AND c.conname=e.name
              AND c.contype='c' AND NOT c.connoinherit AND pg_get_expr(c.conbin,c.conrelid)=e.expression
        )
    )
    AND EXISTS (
        SELECT 1 FROM objects o JOIN pg_index i ON i.indrelid=o.oid
        JOIN pg_class r ON r.oid=i.indexrelid JOIN pg_am am ON am.oid=r.relam
        WHERE o.label='shifts' AND i.indexrelid=to_regclass('public.department_roster_team_shift_claim_scope_idx')
          AND i.indisunique AND NOT i.indisprimary AND i.indimmediate AND i.indisvalid AND i.indisready
          AND i.indislive AND i.indnatts=5 AND i.indnkeyatts=5 AND i.indpred IS NULL
          AND i.indexprs IS NULL AND am.amname='btree'
          AND ARRAY(SELECT pg_get_indexdef(r.oid,pos,true) FROM generate_series(1,i.indnkeyatts) pos)
            = ARRAY['facility_id','department_id','duty_type_id','roster_date','id']
    )
    AND NOT EXISTS (
        SELECT 1 FROM actual_constraints c WHERE c.label='shifts' AND c.contype='u'
          AND c.names=ARRAY['facility_id','department_id','duty_type_id','roster_date']
    )
    AND NOT EXISTS (
        SELECT 1 FROM triggers t JOIN objects o USING(label)
        WHERE NOT EXISTS(
            SELECT 1 FROM pg_trigger g WHERE g.tgrelid=o.oid AND g.tgname=t.name
              AND g.tgfoid=to_regprocedure('public.'||t.fn) AND g.tgtype=t.kind
              AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal AND g.tgqual IS NULL AND g.tgnargs=0
              AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
              AND (g.tgconstraint<>0)=t.deferred AND cardinality(g.tgattr::smallint[])=0
        )
    )
"#;
