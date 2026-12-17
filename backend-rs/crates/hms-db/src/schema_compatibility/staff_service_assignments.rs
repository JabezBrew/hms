use sqlx::{Postgres, Transaction};

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    Ok(sqlx::query_as(LAYOUT).fetch_one(&mut **tx).await?)
}

const LAYOUT: &str = r#"
WITH fields AS (
    SELECT attname, atttypid, attnotnull, atthasdef FROM pg_attribute
    WHERE attrelid = to_regclass('public.permission_assignments') AND NOT attisdropped
      AND attname IN ('service_features', 'patient_visibility')
), guard AS (
    SELECT pg_get_constraintdef(oid) AS definition, convalidated
    FROM pg_constraint WHERE conrelid = to_regclass('public.permission_assignments')
      AND conname = 'permission_assignment_service_scope' AND contype = 'c'
), projections AS (
    SELECT relname, pg_get_viewdef(oid) AS definition FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'v'
      AND relname IN ('active_staff_service_assignments', 'effective_user_features',
                      'effective_user_patient_visibility')
)
SELECT EXISTS (SELECT FROM fields) OR EXISTS (SELECT FROM guard) OR EXISTS (SELECT FROM projections),
    EXISTS (SELECT FROM fields WHERE attname = 'service_features'
             AND atttypid = 'text[]'::regtype AND attnotnull AND atthasdef)
    AND EXISTS (SELECT FROM fields WHERE attname = 'patient_visibility'
             AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT atthasdef)
    AND EXISTS (SELECT FROM guard WHERE convalidated AND definition LIKE '%granted_by_user_id <> grantee_user_id%'
                AND definition LIKE '%clinical_documentation.view%' AND definition LIKE '%patient_visibility%')
    AND EXISTS (SELECT FROM projections WHERE relname = 'active_staff_service_assignments'
                AND definition LIKE '%permission_assignments%' AND definition LIKE '%staff_profiles%'
                AND definition LIKE '%practitioner_profiles%' AND definition LIKE '%scope_id IS NULL%'
                AND definition LIKE '%revoked_at IS NULL%' AND definition LIKE '%starts_at <= statement_timestamp()%'
                AND definition LIKE '%ends_at > statement_timestamp()%')
    AND EXISTS (SELECT FROM projections WHERE relname = 'effective_user_features'
                AND definition LIKE '%user_features%UNION%active_staff_service_assignments%unnest%')
    AND EXISTS (SELECT FROM projections WHERE relname = 'effective_user_patient_visibility'
                AND definition LIKE '%user_patient_visibility%UNION%active_staff_service_assignments%')
"#;
