use super::{RosterError, Tx};
use crate::auth::assurance::{self, BusinessFactorActor};
use crate::auth::WebAuthnActor;
use hms_domain::deployment::FeatureKey;
use uuid::Uuid;

// The facility and actor identity locks serialize the supported grant and
// entitlement writers. Term limits still use the database clock at publication.
// A scoped grant always means its exact department; descendants are never inferred.
pub(super) const GRANTS: &str = r#"
    WITH point AS MATERIALIZED (SELECT clock_timestamp() AS observed_at),
    roster_grants AS MATERIALIZED (
        SELECT NULL::uuid AS department_id,p.permission_code
        FROM user_permissions p WHERE p.user_id=$2 AND p.permission_code IN ('roster.view','roster.manage')
        UNION ALL
        SELECT CASE WHEN p.scope_type='organization_unit' THEN p.scope_id ELSE NULL END,p.permission_code
        FROM permission_assignments p CROSS JOIN point
        WHERE p.facility_id=$1 AND p.grantee_user_id=$2 AND p.status='active'
          AND p.permission_code IN ('roster.view','roster.manage')
          AND ((p.scope_type='facility' AND p.scope_id IS NULL)
            OR (p.scope_type='organization_unit' AND p.scope_id IS NOT NULL))
          AND p.starts_at<=point.observed_at AND (p.ends_at IS NULL OR p.ends_at>point.observed_at)
        UNION ALL
        SELECT NULL::uuid,d.permission_code FROM delegations d CROSS JOIN point
        WHERE d.facility_id=$1 AND d.delegate_user_id=$2 AND d.status='active'
          AND d.permission_code IN ('roster.view','roster.manage')
          AND d.starts_at<=point.observed_at AND (d.ends_at IS NULL OR d.ends_at>point.observed_at)
        UNION ALL
        SELECT p.org_unit_id,permission_code FROM authority_appointments a
        JOIN positions p ON (p.facility_id,p.id)=(a.facility_id,a.position_id) AND p.status='active'
        JOIN position_templates t ON (t.facility_id,t.id)=(p.facility_id,p.template_id)
        CROSS JOIN LATERAL unnest(t.permission_codes) AS permissions(permission_code)
        CROSS JOIN point
        WHERE a.facility_id=$1 AND a.user_id=$2 AND a.status='active'
          AND permission_code IN ('roster.view','roster.manage')
          AND a.starts_at<=point.observed_at AND (a.ends_at IS NULL OR a.ends_at>point.observed_at)
    )
"#;

async fn granted(
    tx: &mut Tx<'_>,
    actor: &WebAuthnActor,
    department: Option<Uuid>,
    manage: bool,
) -> anyhow::Result<bool> {
    let statement = format!(
        "{GRANTS} SELECT EXISTS (SELECT 1 FROM roster_grants
            WHERE ($3::uuid IS NULL OR department_id IS NULL OR department_id=$3)
              AND (NOT $4 OR permission_code='roster.manage'))"
    );
    Ok(sqlx::query_scalar(&statement)
        .bind(actor.facility_id)
        .bind(actor.user_id)
        .bind(department)
        .bind(manage)
        .fetch_one(&mut **tx)
        .await?)
}

async fn require_grant(
    tx: &mut Tx<'_>,
    actor: &WebAuthnActor,
    department: Option<Uuid>,
    manage: bool,
) -> anyhow::Result<()> {
    if !granted(tx, actor, department, manage).await? {
        return Err(RosterError::Denied.into());
    }
    Ok(())
}

pub(super) async fn begin_read(
    tx: &mut Tx<'_>,
    actor: &mut WebAuthnActor,
    department: Option<Uuid>,
    manage: bool,
) -> anyhow::Result<()> {
    crate::laboratory_catalog::budget(tx).await?;
    begin_authority(tx, actor, department, manage).await?;
    if let Some(department) = department {
        require_department(tx, actor.facility_id, department).await?;
    }
    Ok(())
}

pub(super) async fn begin_authority(
    tx: &mut Tx<'_>,
    actor: &mut WebAuthnActor,
    department: Option<Uuid>,
    manage: bool,
) -> anyhow::Result<()> {
    assurance::require_read_session_tx(tx, actor).await?;
    assurance::require_current_facility_feature_tx(tx, actor, FeatureKey::DepartmentRosters)
        .await?;
    require_grant(tx, actor, department, manage).await
}

pub(super) async fn finish_read(
    tx: &mut Tx<'_>,
    actor: &WebAuthnActor,
    department: Option<Uuid>,
    manage: bool,
) -> anyhow::Result<()> {
    require_grant(tx, actor, department, manage).await?;
    assurance::check_session_deadline_tx(tx, actor.valid_until).await
}

pub(super) async fn finish_units(
    tx: &mut Tx<'_>,
    actor: &WebAuthnActor,
    units: &[(Uuid, String, chrono::DateTime<chrono::Utc>, bool)],
    manage: bool,
) -> anyhow::Result<()> {
    if units.is_empty() {
        return finish_read(tx, actor, None, manage).await;
    }
    let (ids, manages): (Vec<_>, Vec<_>) = units.iter().map(|row| (row.0, row.3)).unzip();
    let statement = format!(
        "{GRANTS} SELECT NOT EXISTS (
            SELECT 1 FROM unnest($3::uuid[],$4::boolean[]) AS expected(department_id,manage)
            WHERE NOT EXISTS (
                SELECT 1 FROM roster_grants g WHERE (g.department_id IS NULL OR g.department_id=expected.department_id)
                  AND (NOT expected.manage OR g.permission_code='roster.manage'))
        )"
    );
    let still_granted: bool = sqlx::query_scalar(&statement)
        .bind(actor.facility_id)
        .bind(actor.user_id)
        .bind(ids)
        .bind(manages)
        .fetch_one(&mut **tx)
        .await?;
    if !still_granted {
        return Err(RosterError::Denied.into());
    }
    assurance::check_session_deadline_tx(tx, actor.valid_until).await
}

pub(super) async fn begin_write(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
    department: Uuid,
) -> anyhow::Result<()> {
    let facility_id = actor.identity.facility_id;
    begin_authority(tx, &mut actor.identity, Some(department), true).await?;
    require_department(tx, facility_id, department).await?;
    crate::network::require_publication_tx(tx, facility_id, actor.resolved_network_policy_version)
        .await
}

pub(super) async fn finish_write(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    department: Uuid,
) -> anyhow::Result<()> {
    finish_read(tx, &actor.identity, Some(department), true).await
}

pub(super) async fn can_manage(
    tx: &mut Tx<'_>,
    actor: &WebAuthnActor,
    department: Uuid,
) -> anyhow::Result<bool> {
    granted(tx, actor, Some(department), true).await
}

async fn require_department(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
) -> anyhow::Result<()> {
    let found = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM organization_units WHERE facility_id=$1 AND id=$2
             AND is_active AND unit_type='department' FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(department)
    .fetch_optional(&mut **tx)
    .await
    .map_err(super::write_error)?;
    if found.is_none() {
        return Err(RosterError::NotFound.into());
    }
    Ok(())
}
