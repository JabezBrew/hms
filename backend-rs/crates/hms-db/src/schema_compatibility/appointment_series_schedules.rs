//! Verify automatic appointment publication storage before enabling its runtime.
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100066_appointment_series_schedules.sql");

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let (present, complete): (bool, bool) = sqlx::query_as(
        r#"
        WITH relations(name, oid) AS (VALUES
            ('automation', to_regclass('public.appointment_series_automation')),
            ('schedules', to_regclass('public.appointment_series_schedules')),
            ('grants', to_regclass('public.appointment_series_schedule_grants'))
        ), columns(relation, name, kind, required) AS (VALUES
            ('automation', 'facility_id', 'uuid'::regtype, true),
            ('automation', 'version', 'int8'::regtype, true),
            ('automation', 'enabled', 'bool'::regtype, true),
            ('automation', 'service_identity_id', 'uuid'::regtype, true),
            ('automation', 'updated_by_user_id', 'uuid'::regtype, true),
            ('automation', 'updated_at', 'timestamptz'::regtype, true),
            ('schedules', 'id', 'uuid'::regtype, true),
            ('schedules', 'facility_id', 'uuid'::regtype, true),
            ('schedules', 'patient_id', 'uuid'::regtype, true),
            ('schedules', 'clinic_id', 'uuid'::regtype, true),
            ('schedules', 'service_id', 'uuid'::regtype, true),
            ('schedules', 'reviewed_by_user_id', 'uuid'::regtype, true),
            ('schedules', 'request_key_hash', 'bytea'::regtype, true),
            ('schedules', 'plan_digest', 'bytea'::regtype, true),
            ('schedules', 'occurrences', 'jsonb'::regtype, true),
            ('schedules', 'reviewed_at', 'timestamptz'::regtype, true),
            ('schedules', 'execute_at', 'timestamptz'::regtype, true),
            ('schedules', 'expires_at', 'timestamptz'::regtype, true),
            ('schedules', 'state', 'text'::regtype, true),
            ('schedules', 'decided_at', 'timestamptz'::regtype, false),
            ('schedules', 'next_attempt_at', 'timestamptz'::regtype, true),
            ('schedules', 'attempts', 'int2'::regtype, true),
            ('schedules', 'failure_code', 'text'::regtype, false),
            ('schedules', 'service_identity_id', 'uuid'::regtype, true),
            ('schedules', 'publication_id', 'uuid'::regtype, true),
            ('schedules', 'booking_series_id', 'uuid'::regtype, false),
            ('grants', 'schedule_id', 'uuid'::regtype, true),
            ('grants', 'facility_id', 'uuid'::regtype, true),
            ('grants', 'plan_digest', 'bytea'::regtype, true),
            ('grants', 'granted_by_user_id', 'uuid'::regtype, true),
            ('grants', 'reviewer_permission_version', 'int8'::regtype, true),
            ('grants', 'automation_version', 'int8'::regtype, true),
            ('grants', 'service_identity_id', 'uuid'::regtype, true),
            ('grants', 'deployment_profile', 'text'::regtype, true),
            ('grants', 'network_policy_version', 'int8'::regtype, true),
            ('grants', 'granted_at', 'timestamptz'::regtype, true),
            ('grants', 'expires_at', 'timestamptz'::regtype, true),
            ('grants', 'revoked_at', 'timestamptz'::regtype, false),
            ('grants', 'revoked_by_user_id', 'uuid'::regtype, false)
        ), keys(relation, kind, source, target, destination) AS (VALUES
            ('automation', 'p', ARRAY['facility_id'], NULL, NULL),
            ('schedules', 'p', ARRAY['id'], NULL, NULL),
            ('grants', 'p', ARRAY['schedule_id'], NULL, NULL),
            ('schedules', 'u', ARRAY['facility_id','reviewed_by_user_id','request_key_hash'], NULL, NULL),
            ('schedules', 'u', ARRAY['id','facility_id','plan_digest','service_identity_id'], NULL, NULL),
            ('schedules', 'u', ARRAY['publication_id'], NULL, NULL),
            ('schedules', 'u', ARRAY['booking_series_id'], NULL, NULL),
            ('automation', 'f', ARRAY['facility_id'], 'facilities', ARRAY['id']),
            ('automation', 'f', ARRAY['updated_by_user_id'], 'users', ARRAY['id']),
            ('schedules', 'f', ARRAY['facility_id'], 'facilities', ARRAY['id']),
            ('schedules', 'f', ARRAY['patient_id'], 'patients', ARRAY['id']),
            ('schedules', 'f', ARRAY['clinic_id'], 'clinics', ARRAY['id']),
            ('schedules', 'f', ARRAY['service_id'], 'appointment_types', ARRAY['id']),
            ('schedules', 'f', ARRAY['reviewed_by_user_id'], 'users', ARRAY['id']),
            ('schedules', 'f', ARRAY['booking_series_id'], 'appointment_series', ARRAY['id']),
            ('grants', 'f', ARRAY['granted_by_user_id'], 'users', ARRAY['id']),
            ('grants', 'f', ARRAY['revoked_by_user_id'], 'users', ARRAY['id']),
            ('grants', 'f', ARRAY['schedule_id','facility_id','plan_digest','service_identity_id'],
                'appointment_series_schedules', ARRAY['id','facility_id','plan_digest','service_identity_id'])
        ), triggers(relation, name, handler) AS (VALUES
            ('schedules', 'appointment_series_schedule_retention', 'appointment_series_schedule_guard()'),
            ('grants', 'appointment_series_schedule_grant_retention', 'appointment_series_schedule_grant_guard()')
        )
        SELECT EXISTS (SELECT 1 FROM relations WHERE oid IS NOT NULL)
            OR to_regclass('public.appointment_series_schedules_due_idx') IS NOT NULL
            OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname::text=ANY($1)),
        NOT EXISTS (SELECT 1 FROM relations r WHERE NOT EXISTS (
            SELECT 1 FROM pg_class c WHERE c.oid=r.oid AND c.relkind='r' AND c.relpersistence='p'
        )) AND NOT EXISTS (SELECT 1 FROM columns c JOIN relations r ON r.name=c.relation WHERE NOT EXISTS (
            SELECT 1 FROM pg_attribute a WHERE a.attrelid=r.oid AND a.attname=c.name
                AND a.atttypid=c.kind AND a.attnotnull=c.required AND NOT a.attisdropped
                AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1
        )) AND NOT EXISTS (SELECT 1 FROM keys k JOIN relations r ON r.name=k.relation WHERE NOT EXISTS (
            SELECT 1 FROM pg_constraint c JOIN pg_index i ON i.indexrelid=c.conindid
            WHERE c.conrelid=r.oid AND c.contype=k.kind::"char" AND c.convalidated
                AND NOT c.condeferrable AND NOT c.condeferred
                AND i.indisunique AND i.indimmediate AND NOT i.indnullsnotdistinct
                AND i.indisvalid AND i.indisready AND i.indislive
                AND ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY key(num,ord)
                    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.num ORDER BY key.ord)=k.source
                AND (k.target IS NULL OR (
                    c.confrelid=to_regclass('public.'||k.target) AND c.confdeltype='r'
                    AND c.confupdtype='a' AND c.confmatchtype='s'
                    AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY key(num,ord)
                        JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=key.num ORDER BY key.ord)=k.destination
                ))
        )) AND NOT EXISTS (SELECT 1 FROM triggers e JOIN relations r ON r.name=e.relation WHERE NOT EXISTS (
            SELECT 1 FROM pg_trigger t WHERE t.tgrelid=r.oid AND t.tgname=e.name
                AND t.tgfoid=to_regprocedure('public.'||e.handler) AND t.tgtype=31
                AND NOT t.tgisinternal AND NOT t.tgdeferrable AND NOT t.tginitdeferred AND t.tgconstraint=0
                AND t.tgenabled IN ('O','A') AND t.tgqual IS NULL AND t.tgnargs=0
                AND cardinality(t.tgattr::smallint[])=0
        )) AND EXISTS (
            SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam
            WHERE i.indexrelid=to_regclass('public.appointment_series_schedules_due_idx')
              AND i.indrelid=(SELECT oid FROM relations WHERE name='schedules')
              AND NOT i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND am.amname='btree'
              AND i.indnkeyatts=3 AND i.indnatts=3 AND ARRAY(SELECT unnest(i.indoption))=ARRAY[0,0,0]::smallint[]
              AND pg_get_expr(i.indpred,i.indrelid)='(state = ''staged''::text)'
              AND pg_get_indexdef(i.indexrelid,1,true)='service_identity_id'
              AND pg_get_indexdef(i.indexrelid,2,true)='GREATEST(execute_at, next_attempt_at)'
              AND pg_get_indexdef(i.indexrelid,3,true)='id'
        )
        "#,
    )
    .bind([
        "appointment_series_schedule_digest",
        "appointment_series_schedule_guard",
        "appointment_series_schedule_grant_guard",
    ])
    .fetch_one(&mut **tx)
    .await?;
    Ok((present, complete && functions_match(tx).await?))
}

async fn functions_match(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let actual: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT p.proname::text,p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
        WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' AND NOT p.prosecdef
            AND p.proconfig IS NULL AND NOT p.proretset AND p.proparallel='u'
            AND ((p.proname='appointment_series_schedule_digest' AND p.pronargs=1
                AND p.proargtypes[0]=to_regtype('public.appointment_series_schedules')
                AND p.prorettype='bytea'::regtype AND p.provolatile='i' AND p.proisstrict AND l.lanname='sql')
            OR (p.proname IN ('appointment_series_schedule_guard','appointment_series_schedule_grant_guard')
                AND p.pronargs=0 AND p.prorettype='trigger'::regtype AND p.provolatile='v'
                AND NOT p.proisstrict AND l.lanname='plpgsql'))
        "#,
    )
    .fetch_all(&mut **tx)
    .await?;
    Ok(actual.len() == 3
        && actual.iter().all(|(name, body)| {
            MIGRATION
                .split_once(&format!("CREATE FUNCTION {name}("))
                .and_then(|(_, definition)| definition.split("$$").nth(1))
                == Some(body.as_str())
        }))
}
