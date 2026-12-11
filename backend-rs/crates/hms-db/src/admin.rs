use std::collections::HashMap;

use chrono::{DateTime, Datelike, NaiveDate, Utc};
use hms_domain::admin::{
    AuditEventListItem, AuditEventStatistics, AuthorityAppointmentListItem,
    AuthorityAppointmentStaff, AuthorityAppointmentStatus, CommitteeListItem, CommitteeStatus,
    DelegationListItem, DelegationStatus, FeatureEntitlementListItem, OrgUnitType,
    OrganizationUnitListItem, PermissionAssignmentListItem, PermissionAssignmentStatus,
    PositionListItem, PositionStatus, PositionTemplateListItem, PractitionerListItem,
    PractitionerProfileSummary, StaffDirectoryItem, StaffFilterFacetOption, StaffFilterFacets,
    StaffKind, StaffListItem, UpdateStaffRequest,
};
use hms_domain::auth::{ActiveAuthority, AuthorityScope, AuthoritySource};
use hms_domain::capabilities::{feature_flags_for_profile, ALL_FEATURES};
use hms_domain::deployment::{DeploymentProfile, FeatureKey, PermissionCode};
use hms_events::DomainEventKind;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{FromRow, QueryBuilder};
use uuid::Uuid;

use crate::auth::assurance::BusinessFactorActor;
use crate::{codec, PgPool};

pub mod audit_exports;
pub mod organization_units;
pub(crate) mod privileged;

const EMPLOYEE_IDENTIFIER_TYPE: &str = "employee";
const EMPLOYEE_ID_SEQUENCE_WIDTH: usize = 7;
const EMPLOYEE_ID_MAX_SEQUENCE: i64 = 9_999_999;

/// Definite no-write command rejections. Persistence/commit errors must remain
/// distinguishable from a reviewed reference or scope that is unavailable.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AdminCommandConflict {
    ReferenceUnavailable,
    InvalidScope,
}

impl std::fmt::Display for AdminCommandConflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::ReferenceUnavailable => "the administrative reference is unavailable",
            Self::InvalidScope => "the administrative scope is invalid",
        })
    }
}

impl std::error::Error for AdminCommandConflict {}

pub struct AdminCursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Default)]
pub struct OrganizationUnitFilters {
    pub unit_type: Option<OrgUnitType>,
    pub is_active: Option<bool>,
    pub parent_unit_id: Option<Uuid>,
    pub roots_only: bool,
}

pub struct NewPositionTemplate {
    pub facility_id: Uuid,
    pub actor_user_id: Uuid,
    pub request_id: Option<String>,
    pub code: String,
    pub title: String,
    pub description: String,
    pub permission_codes: Vec<PermissionCode>,
}

pub struct NewPosition {
    pub facility_id: Uuid,
    pub actor_user_id: Uuid,
    pub request_id: Option<String>,
    pub code: String,
    pub title: String,
    pub org_unit_id: Uuid,
    pub template_id: Option<Uuid>,
}

pub struct NewAuthorityAppointment {
    pub facility_id: Uuid,
    pub position_id: Uuid,
    pub user_id: Uuid,
    pub appointed_by_user_id: Uuid,
    pub appointment_type: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
}

pub struct NewPermissionAssignment {
    pub facility_id: Uuid,
    pub grantee_user_id: Uuid,
    pub permission_code: PermissionCode,
    pub scope_type: String,
    pub scope_id: Option<Uuid>,
    pub granted_by_user_id: Uuid,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub reason_code: String,
}

pub struct NewCommittee {
    pub facility_id: Uuid,
    pub code: String,
    pub name: String,
    pub mandate: String,
}

pub struct NewDelegation {
    pub facility_id: Uuid,
    pub actor_user_id: Uuid,
    pub delegator_user_id: Uuid,
    pub delegate_user_id: Uuid,
    pub permission_code: PermissionCode,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub reason: String,
}

pub struct NewAuditEvent {
    pub facility_id: Uuid,
    pub actor_user_id: Option<Uuid>,
    pub request_id: Option<String>,
    pub event_type: String,
    pub resource_type: String,
    pub resource_id: Option<Uuid>,
    pub metadata: Value,
}

#[derive(Clone, Debug)]
pub struct AuditEventFilters {
    pub search: Option<String>,
    pub category: Option<String>,
    pub action: Option<String>,
    pub actor_user_id: Option<Uuid>,
    pub resource_type: Option<String>,
    pub start_date: Option<NaiveDate>,
    pub end_date: Option<NaiveDate>,
    pub timestamp_desc: bool,
}

impl Default for AuditEventFilters {
    fn default() -> Self {
        Self {
            search: None,
            category: None,
            action: None,
            actor_user_id: None,
            resource_type: None,
            start_date: None,
            end_date: None,
            timestamp_desc: true,
        }
    }
}

pub struct NewPractitionerProfile {
    pub license_number: String,
    pub specialization: String,
    pub qualification: String,
    pub fhir_practitioner_id: Option<String>,
}

#[derive(Debug)]
pub struct PractitionerProfileScopeConflict;

impl std::fmt::Display for PractitionerProfileScopeConflict {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("The practitioner profile requires a facility scope review.")
    }
}

impl std::error::Error for PractitionerProfileScopeConflict {}

pub struct NewStaffAccount {
    pub facility_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub initial_password_hash: String,
    pub setup_token_hash: String,
    pub setup_token_expires_at: DateTime<Utc>,
    pub department: String,
    pub position: String,
    pub hire_date: NaiveDate,
    pub created_by_user_id: Uuid,
    pub practitioner_profile: Option<NewPractitionerProfile>,
}

#[derive(FromRow)]
struct OrganizationUnitRow {
    id: Uuid,
    code: String,
    name: String,
    unit_type: String,
    parent_unit_id: Option<Uuid>,
    parent_unit_name: Option<String>,
    is_active: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    version: i64,
}

#[derive(FromRow)]
struct PositionTemplateRow {
    id: Uuid,
    code: String,
    title: String,
    description: String,
    permission_codes: Vec<String>,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct PositionRow {
    id: Uuid,
    code: String,
    title: String,
    org_unit_id: Uuid,
    org_unit_name: String,
    template_id: Option<Uuid>,
    status: String,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct AuthorityAppointmentRow {
    id: Uuid,
    position_id: Uuid,
    position_title: String,
    user_id: Uuid,
    user_display_name: String,
    appointment_type: String,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    status: String,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize, FromRow)]
pub(crate) struct ActiveAuthorityRow {
    source: String,
    source_id: Uuid,
    facility_id: Uuid,
    permission_code: Option<String>,
    scope_type: String,
    scope_id: Option<Uuid>,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
}

#[derive(FromRow)]
struct PermissionAssignmentRow {
    id: Uuid,
    grantee_user_id: Uuid,
    grantee_display_name: String,
    permission_code: String,
    scope_type: String,
    scope_id: Option<Uuid>,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    status: String,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct FacilityProfileRow {
    deployment_profile: String,
}

#[derive(FromRow)]
struct FeatureEntitlementRow {
    feature_key: String,
    enabled: bool,
    updated_at: DateTime<Utc>,
    updated_by_user_id: Option<Uuid>,
}

#[derive(Deserialize, FromRow)]
pub(crate) struct EffectiveFeatureFlagRow {
    deployment_profile: String,
    feature_key: Option<String>,
    enabled: Option<bool>,
}

#[derive(FromRow)]
struct RequestContextAdminFactsRow {
    feature_flags: Value,
    active_authorities: Value,
}

#[derive(Clone, Debug)]
pub struct RequestContextAdminFacts {
    pub feature_flags: HashMap<FeatureKey, bool>,
    pub active_authorities: Vec<ActiveAuthority>,
}

#[derive(FromRow)]
struct StaffRow {
    id: Uuid,
    user_id: Uuid,
    email: String,
    display_name: String,
    employee_id: String,
    department: String,
    position: String,
    hire_date: NaiveDate,
    is_active: bool,
    password_change_required: bool,
    session_version: i64,
    permission_version: i64,
    practitioner_profile_id: Option<Uuid>,
    license_number: Option<String>,
    specialization: Option<String>,
    qualification: Option<String>,
    fhir_practitioner_id: Option<String>,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct StaffFacetRow {
    value: String,
    count: i64,
}

#[derive(FromRow)]
struct PractitionerRow {
    id: Uuid,
    staff_id: Uuid,
    user_id: Uuid,
    display_name: String,
    employee_id: String,
    license_number: String,
    specialization: String,
    qualification: String,
    fhir_practitioner_id: Option<String>,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct CommitteeRow {
    id: Uuid,
    code: String,
    name: String,
    mandate: String,
    status: String,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct DelegationRow {
    id: Uuid,
    delegator_user_id: Uuid,
    delegator_display_name: String,
    delegate_user_id: Uuid,
    delegate_display_name: String,
    permission_code: String,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    status: String,
    reason: String,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct AuditEventRow {
    id: Uuid,
    actor_user_id: Option<Uuid>,
    actor_display_name: Option<String>,
    request_id: Option<String>,
    event_type: String,
    resource_type: String,
    resource_id: Option<Uuid>,
    occurred_at: DateTime<Utc>,
}

pub async fn list_organization_units(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
    filters: OrganizationUnitFilters,
) -> anyhow::Result<Vec<OrganizationUnitListItem>> {
    let mut query = QueryBuilder::new(
        "SELECT organization_units.id,
                organization_units.code,
                organization_units.name,
                organization_units.unit_type,
                parent.id AS parent_unit_id,
                parent.name AS parent_unit_name,
                organization_units.is_active,
                organization_units.created_at,
                organization_units.updated_at, organization_units.version
         FROM organization_units
         LEFT JOIN organization_units parent ON parent.id = organization_units.parent_unit_id
           AND parent.facility_id = organization_units.facility_id
         WHERE organization_units.facility_id = ",
    );
    query.push_bind(facility_id);
    if let Some(unit_type) = filters.unit_type {
        query.push(" AND organization_units.unit_type = ");
        query.push_bind(codec::encode(unit_type)?);
    }
    if let Some(is_active) = filters.is_active {
        query.push(" AND organization_units.is_active = ");
        query.push_bind(is_active);
    }
    if let Some(parent_unit_id) = filters.parent_unit_id {
        query.push(" AND parent.id = ");
        query.push_bind(parent_unit_id);
    }
    if filters.roots_only {
        // A missing same-facility projection can also be a legacy cross-facility edge.
        query.push(" AND organization_units.parent_unit_id IS NULL");
    }
    append_cursor(
        &mut query,
        "organization_units.created_at",
        "organization_units.id",
        cursor,
    );
    query.push(" ORDER BY organization_units.created_at ASC, organization_units.id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<OrganizationUnitRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(organization_unit_from_row).collect()
}

pub async fn get_organization_unit_by_id(
    pool: &PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<OrganizationUnitListItem>> {
    get_organization_unit(pool, facility_id, id).await
}

pub async fn list_organization_unit_children(
    pool: &PgPool,
    facility_id: Uuid,
    parent_unit_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<OrganizationUnitListItem>> {
    let mut query = QueryBuilder::new(
        "SELECT organization_units.id,
                organization_units.code,
                organization_units.name,
                organization_units.unit_type,
                parent.id AS parent_unit_id,
                parent.name AS parent_unit_name,
                organization_units.is_active,
                organization_units.created_at,
                organization_units.updated_at, organization_units.version
         FROM organization_units
         LEFT JOIN organization_units parent ON parent.id = organization_units.parent_unit_id
           AND parent.facility_id = organization_units.facility_id
         WHERE organization_units.facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(" AND organization_units.parent_unit_id = ");
    query.push_bind(parent_unit_id);
    append_cursor(
        &mut query,
        "organization_units.created_at",
        "organization_units.id",
        cursor,
    );
    query.push(" ORDER BY organization_units.created_at ASC, organization_units.id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<OrganizationUnitRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(organization_unit_from_row).collect()
}

pub async fn list_organization_unit_ancestors(
    pool: &PgPool,
    facility_id: Uuid,
    unit_id: Uuid,
    limit: i64,
) -> anyhow::Result<Vec<OrganizationUnitListItem>> {
    let rows = sqlx::query_as::<_, OrganizationUnitRow>(
        "WITH RECURSIVE ancestors AS (
             SELECT parent.id,
                    parent.code,
                    parent.name,
                    parent.unit_type,
                    parent.parent_unit_id,
                    parent.is_active,
                    parent.created_at, parent.updated_at, parent.version,
                    1 AS depth,
                    ARRAY[target.id, parent.id]::uuid[] AS path
             FROM organization_units target
             JOIN organization_units parent ON parent.id = target.parent_unit_id
             WHERE target.facility_id = $1
               AND target.id = $2
               AND parent.facility_id = $1
             UNION ALL
             SELECT parent.id,
                    parent.code,
                    parent.name,
                    parent.unit_type,
                    parent.parent_unit_id,
                    parent.is_active,
                    parent.created_at, parent.updated_at, parent.version,
                    ancestors.depth + 1 AS depth,
                    ancestors.path || parent.id
             FROM organization_units parent
             JOIN ancestors ON ancestors.parent_unit_id = parent.id
             WHERE parent.facility_id = $1
               AND NOT parent.id = ANY(ancestors.path)
         )
         SELECT ancestors.id,
                ancestors.code,
                ancestors.name,
                ancestors.unit_type,
                parent.id AS parent_unit_id,
                parent.name AS parent_unit_name,
                ancestors.is_active,
                ancestors.created_at, ancestors.updated_at, ancestors.version
         FROM ancestors
         LEFT JOIN organization_units parent ON parent.id = ancestors.parent_unit_id
           AND parent.facility_id = $1
         ORDER BY ancestors.depth DESC
         LIMIT $3",
    )
    .bind(facility_id)
    .bind(unit_id)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    rows.into_iter().map(organization_unit_from_row).collect()
}

pub async fn list_organization_unit_descendants(
    pool: &PgPool,
    facility_id: Uuid,
    unit_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<OrganizationUnitListItem>> {
    let mut query = QueryBuilder::new(
        "WITH RECURSIVE descendants AS (
             SELECT child.id,
                    child.code,
                    child.name,
                    child.unit_type,
                    child.parent_unit_id,
                    child.is_active,
                    child.created_at, child.updated_at, child.version,
                    ARRAY[child.id]::uuid[] AS path
             FROM organization_units child
             WHERE child.facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(" AND child.parent_unit_id = ");
    query.push_bind(unit_id);
    query.push(
        " UNION ALL
             SELECT child.id,
                    child.code,
                    child.name,
                    child.unit_type,
                    child.parent_unit_id,
                    child.is_active,
                    child.created_at, child.updated_at, child.version,
                    descendants.path || child.id
             FROM organization_units child
             JOIN descendants ON child.parent_unit_id = descendants.id
             WHERE child.facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(
        " AND NOT child.id = ANY(descendants.path)
         )
         SELECT descendants.id,
                descendants.code,
                descendants.name,
                descendants.unit_type,
                parent.id AS parent_unit_id,
                parent.name AS parent_unit_name,
                descendants.is_active,
                descendants.created_at, descendants.updated_at, descendants.version
         FROM descendants
         LEFT JOIN organization_units parent ON parent.id = descendants.parent_unit_id
           AND parent.facility_id = $1
         WHERE TRUE",
    );
    append_cursor(
        &mut query,
        "descendants.created_at",
        "descendants.id",
        cursor,
    );
    query.push(" ORDER BY descendants.created_at ASC, descendants.id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<OrganizationUnitRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(organization_unit_from_row).collect()
}

pub async fn list_position_templates(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PositionTemplateListItem>> {
    let mut query = QueryBuilder::new(
        "SELECT id, code, title, description, permission_codes, created_at
         FROM position_templates
         WHERE facility_id = ",
    );
    query.push_bind(facility_id);
    append_cursor(&mut query, "created_at", "id", cursor);
    query.push(" ORDER BY created_at ASC, id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<PositionTemplateRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(position_template_from_row).collect()
}

pub async fn create_position_template(
    pool: &PgPool,
    template: NewPositionTemplate,
) -> anyhow::Result<PositionTemplateListItem> {
    create_position_template_with_proof(pool, template, None).await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn create_position_template_authorized(
    pool: &PgPool,
    template: NewPositionTemplate,
    actor: BusinessFactorActor,
) -> anyhow::Result<PositionTemplateListItem> {
    create_position_template_with_proof(pool, template, Some(actor)).await
}

async fn create_position_template_with_proof(
    pool: &PgPool,
    template: NewPositionTemplate,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<PositionTemplateListItem> {
    let id = Uuid::new_v4();
    let permission_codes = codec::encode_slice(&template.permission_codes)?;
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        template.facility_id,
        template.actor_user_id,
        &[],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    sqlx::query(
        "INSERT INTO position_templates (id, facility_id, code, title, description, permission_codes)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(template.facility_id)
    .bind(template.code)
    .bind(template.title)
    .bind(template.description)
    .bind(&permission_codes)
    .execute(&mut *tx)
    .await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: template.facility_id,
            actor_user_id: Some(template.actor_user_id),
            request_id: template.request_id,
            event_type: "admin.position_template.created".to_owned(),
            resource_type: "position_template".to_owned(),
            resource_id: Some(id),
            metadata: json!({ "permission_codes": permission_codes }),
        },
    )
    .await?;
    let response = get_position_template(&mut *tx, template.facility_id, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("position template was not found after write"))?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn list_positions(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PositionListItem>> {
    let mut query = QueryBuilder::new(position_query());
    query.push(" WHERE positions.facility_id = ");
    query.push_bind(facility_id);
    append_cursor(&mut query, "positions.created_at", "positions.id", cursor);
    query.push(" ORDER BY positions.created_at ASC, positions.id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<PositionRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(position_from_row).collect()
}

pub async fn create_position(
    pool: &PgPool,
    position: NewPosition,
) -> anyhow::Result<PositionListItem> {
    create_position_with_proof(pool, position, None).await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn create_position_authorized(
    pool: &PgPool,
    position: NewPosition,
    actor: BusinessFactorActor,
) -> anyhow::Result<PositionListItem> {
    create_position_with_proof(pool, position, Some(actor)).await
}

async fn create_position_with_proof(
    pool: &PgPool,
    position: NewPosition,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<PositionListItem> {
    let id = Uuid::new_v4();
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        position.facility_id,
        position.actor_user_id,
        &[],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    validate_position_references_tx(
        &mut tx,
        position.facility_id,
        position.org_unit_id,
        position.template_id,
    )
    .await?;
    sqlx::query(
        "INSERT INTO positions (id, facility_id, org_unit_id, template_id, code, title, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(position.facility_id)
    .bind(position.org_unit_id)
    .bind(position.template_id)
    .bind(position.code)
    .bind(position.title)
    .bind(codec::encode(PositionStatus::Active)?)
    .execute(&mut *tx)
    .await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: position.facility_id,
            actor_user_id: Some(position.actor_user_id),
            request_id: position.request_id,
            event_type: "admin.position.created".to_owned(),
            resource_type: "position".to_owned(),
            resource_id: Some(id),
            metadata: json!({
                "org_unit_id": position.org_unit_id,
                "template_id": position.template_id
            }),
        },
    )
    .await?;
    let response = get_position(&mut *tx, position.facility_id, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("position was not found after write"))?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

// Hold reference eligibility through the write instead of trusting a foreign-key
// identifier or an earlier service lookup.
async fn validate_position_references_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    facility_id: Uuid,
    org_unit_id: Uuid,
    template_id: Option<Uuid>,
) -> anyhow::Result<()> {
    let org_unit = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM organization_units
         WHERE id = $1 AND facility_id = $2 AND is_active = TRUE FOR SHARE",
    )
    .bind(org_unit_id)
    .bind(facility_id)
    .fetch_optional(&mut **tx)
    .await?;
    if org_unit.is_none() {
        return Err(AdminCommandConflict::ReferenceUnavailable.into());
    }
    if let Some(template_id) = template_id {
        let template = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM position_templates WHERE id = $1 AND facility_id = $2 FOR SHARE",
        )
        .bind(template_id)
        .bind(facility_id)
        .fetch_optional(&mut **tx)
        .await?;
        if template.is_none() {
            return Err(AdminCommandConflict::ReferenceUnavailable.into());
        }
    }
    Ok(())
}

/// The authority appointment picker reads only the public staff label and
/// opaque user identifier. Staff profiles exclude active non-staff accounts.
pub async fn list_authority_appointment_staff(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<Uuid>,
    limit: i64,
    search: Option<&str>,
    user_id: Option<Uuid>,
) -> anyhow::Result<Vec<AuthorityAppointmentStaff>> {
    let mut query = QueryBuilder::new(
        "SELECT users.id, users.display_name FROM users WHERE users.is_active AND users.facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(
        " AND btrim(users.display_name) <> ''
          AND EXISTS (SELECT 1 FROM staff_profiles
                      WHERE staff_profiles.user_id = users.id
                        AND staff_profiles.facility_id = users.facility_id)",
    );
    if let Some(id) = user_id {
        query.push(" AND users.id = ").push_bind(id);
    }
    if let Some(cursor) = cursor {
        query.push(" AND users.id > ").push_bind(cursor);
    }
    if let Some(search) = search {
        query
            .push(" AND starts_with(lower(users.display_name), lower(")
            .push_bind(search)
            .push("))");
    }
    query.push(" ORDER BY users.id LIMIT ").push_bind(limit);
    let rows = query
        .build_query_as::<(Uuid, String)>()
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(user_id, display_name)| AuthorityAppointmentStaff {
            user_id,
            display_name,
        })
        .collect())
}

pub async fn list_authority_appointments(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<AuthorityAppointmentListItem>> {
    let mut query = QueryBuilder::new(authority_appointment_query());
    query.push(" WHERE authority_appointments.facility_id = ");
    query.push_bind(facility_id);
    append_cursor(
        &mut query,
        "authority_appointments.created_at",
        "authority_appointments.id",
        cursor,
    );
    query.push(
        " ORDER BY authority_appointments.created_at ASC, authority_appointments.id ASC LIMIT ",
    );
    query.push_bind(limit);
    let rows = query
        .build_query_as::<AuthorityAppointmentRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter()
        .map(authority_appointment_from_row)
        .collect()
}

pub async fn create_authority_appointment(
    pool: &PgPool,
    appointment: NewAuthorityAppointment,
    request_id: Option<String>,
) -> anyhow::Result<AuthorityAppointmentListItem> {
    create_authority_appointment_with_proof(pool, appointment, request_id, None).await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn create_authority_appointment_authorized(
    pool: &PgPool,
    appointment: NewAuthorityAppointment,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<AuthorityAppointmentListItem> {
    create_authority_appointment_with_proof(pool, appointment, request_id, Some(actor)).await
}

async fn create_authority_appointment_with_proof(
    pool: &PgPool,
    appointment: NewAuthorityAppointment,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<AuthorityAppointmentListItem> {
    let id = Uuid::new_v4();
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        appointment.facility_id,
        appointment.appointed_by_user_id,
        &[appointment.user_id],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    let target = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id=$1 AND facility_id=$2 AND is_active=TRUE FOR NO KEY UPDATE",
    )
    .bind(appointment.user_id)
    .bind(appointment.facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    if target.is_none() {
        return Err(AdminCommandConflict::ReferenceUnavailable.into());
    }
    let position = sqlx::query_as::<_, (Uuid, Option<Uuid>)>(
        "SELECT org_unit_id, template_id FROM positions
         WHERE id=$1 AND facility_id=$2 AND status='active' FOR SHARE",
    )
    .bind(appointment.position_id)
    .bind(appointment.facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (org_unit_id, template_id) = position.ok_or(AdminCommandConflict::ReferenceUnavailable)?;
    validate_position_references_tx(&mut tx, appointment.facility_id, org_unit_id, template_id)
        .await?;
    sqlx::query(
        "INSERT INTO authority_appointments (
            id, facility_id, position_id, user_id, appointed_by_user_id, appointment_type,
            starts_at, ends_at, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(id)
    .bind(appointment.facility_id)
    .bind(appointment.position_id)
    .bind(appointment.user_id)
    .bind(appointment.appointed_by_user_id)
    .bind(appointment.appointment_type)
    .bind(appointment.starts_at)
    .bind(appointment.ends_at)
    .bind(codec::encode(AuthorityAppointmentStatus::Active)?)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET permission_version=permission_version+1, updated_at=now() WHERE id=$1 AND facility_id=$2")
        .bind(appointment.user_id).bind(appointment.facility_id).execute(&mut *tx).await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: appointment.facility_id,
            actor_user_id: Some(appointment.appointed_by_user_id),
            request_id,
            event_type: "admin.authority_appointment.created".to_owned(),
            resource_type: "authority_appointment".to_owned(),
            resource_id: Some(id),
            metadata: json!({}),
        },
    )
    .await?;
    let response = get_authority_appointment(&mut *tx, appointment.facility_id, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("authority appointment was not found after write"))?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn list_permission_assignments(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PermissionAssignmentListItem>> {
    let mut query = QueryBuilder::new(permission_assignment_query());
    query.push(" WHERE permission_assignments.facility_id = ");
    query.push_bind(facility_id);
    append_cursor(
        &mut query,
        "permission_assignments.created_at",
        "permission_assignments.id",
        cursor,
    );
    query.push(
        " ORDER BY permission_assignments.created_at ASC, permission_assignments.id ASC LIMIT ",
    );
    query.push_bind(limit);
    let rows = query
        .build_query_as::<PermissionAssignmentRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter()
        .map(permission_assignment_from_row)
        .collect()
}

pub async fn active_authorities_for_user(
    pool: &PgPool,
    facility_id: Uuid,
    user_id: Uuid,
) -> anyhow::Result<Vec<ActiveAuthority>> {
    let rows = hms_observability::observe_db_query(
        "admin.active_authorities_for_user",
        sqlx::query_as::<_, ActiveAuthorityRow>(
            r#"
        SELECT 'position_appointment' AS source,
               authority_appointments.id AS source_id,
               authority_appointments.facility_id,
               authority_permissions.permission_code,
               'organization_unit' AS scope_type,
               positions.org_unit_id AS scope_id,
               authority_appointments.starts_at,
               authority_appointments.ends_at
        FROM authority_appointments
        JOIN positions ON positions.id = authority_appointments.position_id
          AND positions.facility_id = authority_appointments.facility_id
        JOIN organization_units authority_org ON authority_org.id = positions.org_unit_id
          AND authority_org.facility_id = positions.facility_id AND authority_org.is_active = TRUE
        LEFT JOIN position_templates ON position_templates.id = positions.template_id
          AND position_templates.facility_id = positions.facility_id
        LEFT JOIN LATERAL unnest(COALESCE(position_templates.permission_codes, '{}'::text[]))
            AS authority_permissions(permission_code) ON TRUE
        WHERE authority_appointments.facility_id = $1
          AND authority_appointments.user_id = $2
          AND authority_appointments.status = 'active'
          AND positions.status = 'active'
          AND authority_appointments.starts_at <= now()
          AND (authority_appointments.ends_at IS NULL OR authority_appointments.ends_at > now())

        UNION ALL

        SELECT 'permission_assignment' AS source,
               permission_assignments.id AS source_id,
               permission_assignments.facility_id,
               permission_assignments.permission_code,
               permission_assignments.scope_type,
               permission_assignments.scope_id,
               permission_assignments.starts_at,
               permission_assignments.ends_at
        FROM permission_assignments
        WHERE permission_assignments.facility_id = $1
          AND permission_assignments.grantee_user_id = $2
          AND permission_assignments.status = 'active'
          AND permission_assignments.starts_at <= now()
          AND (permission_assignments.ends_at IS NULL OR permission_assignments.ends_at > now())

        UNION ALL

        SELECT 'delegation' AS source,
               delegations.id AS source_id,
               delegations.facility_id,
               delegations.permission_code,
               'facility' AS scope_type,
               NULL::uuid AS scope_id,
               delegations.starts_at,
               delegations.ends_at
        FROM delegations
        WHERE delegations.facility_id = $1
          AND delegations.delegate_user_id = $2
          AND delegations.status = 'active'
          AND delegations.starts_at <= now()
          AND (delegations.ends_at IS NULL OR delegations.ends_at > now())
        ORDER BY starts_at ASC, source_id ASC, permission_code ASC NULLS LAST
        "#,
        )
        .bind(facility_id)
        .bind(user_id)
        .fetch_all(pool),
    )
    .await?;

    active_authorities_from_rows(rows)
}

pub async fn request_context_admin_facts(
    pool: &PgPool,
    facility_id: Uuid,
    user_id: Uuid,
    fallback_profile: DeploymentProfile,
) -> anyhow::Result<RequestContextAdminFacts> {
    let row = hms_observability::observe_db_query(
        "admin.request_context_facts",
        sqlx::query_as::<_, RequestContextAdminFactsRow>(
            r#"
            SELECT
              COALESCE((
                SELECT jsonb_agg(to_jsonb(feature_rows) ORDER BY feature_rows.feature_key NULLS FIRST)
                FROM (
                  SELECT facilities.deployment_profile,
                         facility_feature_entitlements.feature_key,
                         facility_feature_entitlements.enabled
                  FROM facilities
                  LEFT JOIN facility_feature_entitlements
                    ON facility_feature_entitlements.facility_id = facilities.id
                  WHERE facilities.id = $1
                    AND facilities.is_active = TRUE
                ) feature_rows
              ), '[]'::jsonb) AS feature_flags,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(active_authorities) ORDER BY active_authorities.starts_at ASC, active_authorities.source_id ASC, active_authorities.permission_code ASC NULLS LAST)
                FROM (
                  SELECT 'position_appointment' AS source,
                         authority_appointments.id AS source_id,
                         authority_appointments.facility_id,
                         authority_permissions.permission_code,
                         'organization_unit' AS scope_type,
                         positions.org_unit_id AS scope_id,
                         authority_appointments.starts_at,
                         authority_appointments.ends_at
                  FROM authority_appointments
                  JOIN positions ON positions.id = authority_appointments.position_id
                    AND positions.facility_id = authority_appointments.facility_id
                  JOIN organization_units authority_org ON authority_org.id = positions.org_unit_id
                    AND authority_org.facility_id = positions.facility_id AND authority_org.is_active = TRUE
                  LEFT JOIN position_templates ON position_templates.id = positions.template_id
          AND position_templates.facility_id = positions.facility_id
                  LEFT JOIN LATERAL unnest(COALESCE(position_templates.permission_codes, '{}'::text[]))
                      AS authority_permissions(permission_code) ON TRUE
                  WHERE authority_appointments.facility_id = $1
                    AND authority_appointments.user_id = $2
                    AND authority_appointments.status = 'active'
                    AND positions.status = 'active'
                    AND authority_appointments.starts_at <= now()
                    AND (authority_appointments.ends_at IS NULL OR authority_appointments.ends_at > now())

                  UNION ALL

                  SELECT 'permission_assignment' AS source,
                         permission_assignments.id AS source_id,
                         permission_assignments.facility_id,
                         permission_assignments.permission_code,
                         permission_assignments.scope_type,
                         permission_assignments.scope_id,
                         permission_assignments.starts_at,
                         permission_assignments.ends_at
                  FROM permission_assignments
                  WHERE permission_assignments.facility_id = $1
                    AND permission_assignments.grantee_user_id = $2
                    AND permission_assignments.status = 'active'
                    AND permission_assignments.starts_at <= now()
                    AND (permission_assignments.ends_at IS NULL OR permission_assignments.ends_at > now())

                  UNION ALL

                  SELECT 'delegation' AS source,
                         delegations.id AS source_id,
                         delegations.facility_id,
                         delegations.permission_code,
                         'facility' AS scope_type,
                         NULL::uuid AS scope_id,
                         delegations.starts_at,
                         delegations.ends_at
                  FROM delegations
                  WHERE delegations.facility_id = $1
                    AND delegations.delegate_user_id = $2
                    AND delegations.status = 'active'
                    AND delegations.starts_at <= now()
                    AND (delegations.ends_at IS NULL OR delegations.ends_at > now())
                ) active_authorities
              ), '[]'::jsonb) AS active_authorities
            "#,
        )
        .bind(facility_id)
        .bind(user_id)
        .fetch_one(pool),
    )
    .await?;

    let feature_rows: Vec<EffectiveFeatureFlagRow> = serde_json::from_value(row.feature_flags)?;
    let authority_rows: Vec<ActiveAuthorityRow> = serde_json::from_value(row.active_authorities)?;

    Ok(RequestContextAdminFacts {
        feature_flags: effective_feature_flags_from_rows(feature_rows, fallback_profile)?,
        active_authorities: active_authorities_from_rows(authority_rows)?,
    })
}

pub async fn create_permission_assignment(
    pool: &PgPool,
    assignment: NewPermissionAssignment,
    request_id: Option<String>,
) -> anyhow::Result<PermissionAssignmentListItem> {
    create_permission_assignment_with_proof(pool, assignment, request_id, None).await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn create_permission_assignment_authorized(
    pool: &PgPool,
    assignment: NewPermissionAssignment,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<PermissionAssignmentListItem> {
    create_permission_assignment_with_proof(pool, assignment, request_id, Some(actor)).await
}

async fn create_permission_assignment_with_proof(
    pool: &PgPool,
    assignment: NewPermissionAssignment,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<PermissionAssignmentListItem> {
    let id = Uuid::new_v4();
    let permission_code = codec::encode(assignment.permission_code)?;
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        assignment.facility_id,
        assignment.granted_by_user_id,
        &[assignment.grantee_user_id],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    let target = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id=$1 AND facility_id=$2 AND is_active=TRUE FOR NO KEY UPDATE",
    )
    .bind(assignment.grantee_user_id)
    .bind(assignment.facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    if target.is_none() {
        return Err(AdminCommandConflict::ReferenceUnavailable.into());
    }
    match assignment.scope_type.as_str() {
        "facility" if assignment.scope_id.is_some() => {
            return Err(AdminCommandConflict::InvalidScope.into());
        }
        "facility" => {}
        "organization_unit" => {
            let unit = sqlx::query_scalar::<_, Uuid>("SELECT id FROM organization_units WHERE id=$1 AND facility_id=$2 AND is_active=TRUE FOR SHARE")
                .bind(assignment.scope_id).bind(assignment.facility_id).fetch_optional(&mut *tx).await?;
            if unit.is_none() {
                return Err(AdminCommandConflict::ReferenceUnavailable.into());
            }
        }
        _ => return Err(AdminCommandConflict::InvalidScope.into()),
    }
    sqlx::query(
        "INSERT INTO permission_assignments (
            id, facility_id, grantee_user_id, permission_code, scope_type, scope_id,
            granted_by_user_id, starts_at, ends_at, status, reason_code
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(id)
    .bind(assignment.facility_id)
    .bind(assignment.grantee_user_id)
    .bind(&permission_code)
    .bind(assignment.scope_type)
    .bind(assignment.scope_id)
    .bind(assignment.granted_by_user_id)
    .bind(assignment.starts_at)
    .bind(assignment.ends_at)
    .bind(codec::encode(PermissionAssignmentStatus::Active)?)
    .bind(assignment.reason_code)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET permission_version = permission_version + 1, updated_at = now() WHERE id = $1 AND facility_id = $2")
        .bind(assignment.grantee_user_id)
        .bind(assignment.facility_id)
        .execute(&mut *tx)
        .await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: assignment.facility_id,
            actor_user_id: Some(assignment.granted_by_user_id),
            request_id,
            event_type: "admin.permission_assignment.created".to_owned(),
            resource_type: "permission_assignment".to_owned(),
            resource_id: Some(id),
            metadata: json!({ "permission_code": permission_code }),
        },
    )
    .await?;
    let response = get_permission_assignment(&mut *tx, assignment.facility_id, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("permission assignment was not found after write"))?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn list_feature_entitlements(
    pool: &PgPool,
    facility_id: Uuid,
) -> anyhow::Result<Vec<FeatureEntitlementListItem>> {
    let Some(profile) = facility_profile(pool, facility_id).await? else {
        return Ok(Vec::new());
    };
    let defaults = feature_flags_for_profile(profile);
    let overrides = feature_entitlement_overrides(pool, facility_id).await?;
    Ok(ALL_FEATURES
        .into_iter()
        .map(|feature| feature_entitlement_item(feature, &defaults, &overrides))
        .collect())
}

pub async fn effective_feature_flags(
    pool: &PgPool,
    facility_id: Uuid,
    fallback_profile: DeploymentProfile,
) -> anyhow::Result<HashMap<FeatureKey, bool>> {
    let rows = hms_observability::observe_db_query(
        "admin.effective_feature_flags",
        sqlx::query_as::<_, EffectiveFeatureFlagRow>(
            r#"
            SELECT facilities.deployment_profile,
                   facility_feature_entitlements.feature_key,
                   facility_feature_entitlements.enabled
            FROM facilities
            LEFT JOIN facility_feature_entitlements
              ON facility_feature_entitlements.facility_id = facilities.id
            WHERE facilities.id = $1
              AND facilities.is_active = TRUE
            "#,
        )
        .bind(facility_id)
        .fetch_all(pool),
    )
    .await?;
    effective_feature_flags_from_rows(rows, fallback_profile)
}

pub(crate) fn effective_feature_flags_from_rows(
    rows: Vec<EffectiveFeatureFlagRow>,
    fallback_profile: DeploymentProfile,
) -> anyhow::Result<HashMap<FeatureKey, bool>> {
    let profile = rows
        .first()
        .map(|row| codec::decode(&row.deployment_profile))
        .transpose()?
        .unwrap_or(fallback_profile);
    let mut flags = feature_flags_for_profile(profile);
    for row in rows {
        if let (Some(feature), Some(enabled)) = (row.feature_key, row.enabled) {
            flags.insert(codec::decode(&feature)?, enabled);
        }
    }
    Ok(flags)
}

pub async fn update_feature_entitlement(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    enabled: bool,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    update_feature_entitlement_with_proof(
        pool,
        facility_id,
        feature,
        enabled,
        actor_user_id,
        request_id,
        None,
    )
    .await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn update_feature_entitlement_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    enabled: bool,
    actor_user_id: Uuid,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    update_feature_entitlement_with_proof(
        pool,
        facility_id,
        feature,
        enabled,
        actor_user_id,
        request_id,
        Some(actor),
    )
    .await
}

async fn update_feature_entitlement_with_proof(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    enabled: bool,
    actor_user_id: Uuid,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    let feature_key = codec::encode(feature)?;
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        facility_id,
        actor_user_id,
        &[],
        PermissionCode::AdminFeatureEntitlementsManage,
        true,
    )
    .await?;
    // Serialize effective-feature publication with protected nursing transactions,
    // including creation/removal of a previously absent override row.
    let profile: Option<String> = sqlx::query_scalar(
        "SELECT deployment_profile FROM facilities WHERE id=$1 AND is_active FOR UPDATE",
    )
    .bind(facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(profile) = profile else {
        return Ok(None);
    };
    let profile = codec::decode(&profile)?;
    sqlx::query(
        r#"
        INSERT INTO facility_feature_entitlements (
            facility_id,
            feature_key,
            enabled,
            updated_by_user_id
        )
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (facility_id, feature_key) DO UPDATE
        SET enabled = EXCLUDED.enabled,
            updated_by_user_id = EXCLUDED.updated_by_user_id,
            updated_at = now()
        "#,
    )
    .bind(facility_id)
    .bind(&feature_key)
    .bind(enabled)
    .bind(actor_user_id)
    .execute(&mut *tx)
    .await?;

    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(actor_user_id),
            request_id,
            event_type: "admin.feature_entitlement.updated".to_owned(),
            resource_type: "feature_entitlement".to_owned(),
            resource_id: None,
            metadata: json!({
                "feature": feature_key,
                "enabled": enabled,
            }),
        },
    )
    .await?;

    let defaults = feature_flags_for_profile(profile);
    let overrides = feature_entitlement_overrides(&mut *tx, facility_id).await?;
    let response = feature_entitlement_item(feature, &defaults, &overrides);
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(Some(response))
}

pub async fn delete_feature_entitlement(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    delete_feature_entitlement_with_proof(
        pool,
        facility_id,
        feature,
        actor_user_id,
        request_id,
        None,
    )
    .await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn delete_feature_entitlement_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    actor_user_id: Uuid,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    delete_feature_entitlement_with_proof(
        pool,
        facility_id,
        feature,
        actor_user_id,
        request_id,
        Some(actor),
    )
    .await
}

async fn delete_feature_entitlement_with_proof(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    actor_user_id: Uuid,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    let feature_key = codec::encode(feature)?;
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        facility_id,
        actor_user_id,
        &[],
        PermissionCode::AdminFeatureEntitlementsManage,
        true,
    )
    .await?;
    // Serialize effective-feature publication with protected nursing transactions,
    // including creation/removal of a previously absent override row.
    let profile: Option<String> = sqlx::query_scalar(
        "SELECT deployment_profile FROM facilities WHERE id=$1 AND is_active FOR UPDATE",
    )
    .bind(facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(profile) = profile else {
        return Ok(None);
    };
    let profile = codec::decode(&profile)?;
    sqlx::query(
        r#"
        DELETE FROM facility_feature_entitlements
        WHERE facility_id = $1
          AND feature_key = $2
        "#,
    )
    .bind(facility_id)
    .bind(&feature_key)
    .execute(&mut *tx)
    .await?;

    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(actor_user_id),
            request_id,
            event_type: "admin.feature_entitlement.deleted".to_owned(),
            resource_type: "feature_entitlement".to_owned(),
            resource_id: None,
            metadata: json!({
                "feature": feature_key,
            }),
        },
    )
    .await?;

    let defaults = feature_flags_for_profile(profile);
    let overrides = feature_entitlement_overrides(&mut *tx, facility_id).await?;
    let response = feature_entitlement_item(feature, &defaults, &overrides);
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(Some(response))
}

pub async fn list_staff_accounts(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
    search: Option<String>,
    is_active: Option<bool>,
    staff_kind: Option<StaffKind>,
    department: Option<String>,
    position: Option<String>,
) -> anyhow::Result<Vec<StaffListItem>> {
    let mut query = QueryBuilder::new(staff_query());
    query.push(" WHERE staff_profiles.facility_id = ");
    query.push_bind(facility_id);
    if let Some(pattern) = like_contains_pattern(search.as_deref()) {
        query.push(" AND (users.display_name ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR users.email ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR staff_profiles.employee_id ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR staff_profiles.department ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR staff_profiles.position ILIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }
    if let Some(is_active) = is_active {
        query.push(" AND users.is_active = ");
        query.push_bind(is_active);
    }
    if let Some(kind) = staff_kind {
        query.push(match kind {
            StaffKind::Clinical => " AND practitioner_profiles.id IS NOT NULL",
            StaffKind::Ops => " AND practitioner_profiles.id IS NULL",
        });
    }
    if let Some(department) = department
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "all")
    {
        query.push(" AND staff_profiles.department = ");
        query.push_bind(department.to_owned());
    }
    if let Some(position) = position
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "all")
    {
        query.push(" AND staff_profiles.position = ");
        query.push_bind(position.to_owned());
    }
    append_cursor(
        &mut query,
        "staff_profiles.created_at",
        "staff_profiles.id",
        cursor,
    );
    query.push(" ORDER BY staff_profiles.created_at ASC, staff_profiles.id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query.build_query_as::<StaffRow>().fetch_all(pool).await?;
    rows.into_iter().map(staff_from_row).collect()
}

pub async fn list_staff_filter_facets(
    pool: &PgPool,
    facility_id: Uuid,
    is_active: Option<bool>,
) -> anyhow::Result<StaffFilterFacets> {
    let departments = list_staff_facet_options(pool, facility_id, is_active, "department").await?;
    let positions = list_staff_facet_options(pool, facility_id, is_active, "position").await?;
    Ok(StaffFilterFacets {
        departments,
        positions,
    })
}

async fn list_staff_facet_options(
    pool: &PgPool,
    facility_id: Uuid,
    is_active: Option<bool>,
    column_name: &'static str,
) -> anyhow::Result<Vec<StaffFilterFacetOption>> {
    let column_sql = match column_name {
        "department" => "staff_profiles.department",
        "position" => "staff_profiles.position",
        _ => anyhow::bail!("unsupported staff facet column"),
    };
    let mut query = QueryBuilder::new("SELECT ");
    query.push(column_sql);
    query.push(
        " AS value,
                COUNT(*)::bigint AS count
         FROM staff_profiles
         JOIN users ON users.id = staff_profiles.user_id
                   AND users.facility_id = staff_profiles.facility_id
         WHERE staff_profiles.facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(" AND btrim(");
    query.push(column_sql);
    query.push(") <> ''");
    if let Some(is_active) = is_active {
        query.push(" AND users.is_active = ");
        query.push_bind(is_active);
    }
    query.push(" GROUP BY ");
    query.push(column_sql);
    query.push(" ORDER BY lower(");
    query.push(column_sql);
    query.push(") ASC LIMIT 100");

    let rows = query
        .build_query_as::<StaffFacetRow>()
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| StaffFilterFacetOption {
            label: row.value.clone(),
            value: row.value,
            count: row.count,
        })
        .collect())
}

pub async fn list_staff_directory(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<StaffDirectoryItem>> {
    let mut query = QueryBuilder::new(staff_query());
    query.push(" WHERE staff_profiles.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND users.is_active = true");
    append_cursor(
        &mut query,
        "staff_profiles.created_at",
        "staff_profiles.user_id",
        cursor,
    );
    query.push(" ORDER BY staff_profiles.created_at ASC, staff_profiles.user_id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query.build_query_as::<StaffRow>().fetch_all(pool).await?;
    Ok(rows.into_iter().map(staff_directory_from_row).collect())
}

pub async fn get_staff_account(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
) -> anyhow::Result<Option<StaffListItem>> {
    get_staff_account_with_executor(pool, facility_id, staff_id).await
}

async fn get_staff_account_with_executor<'e, E>(
    executor: E,
    facility_id: Uuid,
    staff_id: Uuid,
) -> anyhow::Result<Option<StaffListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = QueryBuilder::new(staff_query());
    query.push(" WHERE staff_profiles.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND staff_profiles.id = ");
    query.push_bind(staff_id);
    let row = query
        .build_query_as::<StaffRow>()
        .fetch_optional(executor)
        .await?;
    row.map(staff_from_row).transpose()
}

pub async fn create_staff_account(
    pool: &PgPool,
    staff: NewStaffAccount,
    request_id: Option<String>,
) -> anyhow::Result<StaffListItem> {
    create_staff_account_with_proof(pool, staff, request_id, None).await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn create_staff_account_authorized(
    pool: &PgPool,
    staff: NewStaffAccount,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<StaffListItem> {
    create_staff_account_with_proof(pool, staff, request_id, Some(actor)).await
}

async fn create_staff_account_with_proof(
    pool: &PgPool,
    staff: NewStaffAccount,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<StaffListItem> {
    let staff_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        staff.facility_id,
        staff.created_by_user_id,
        &[],
        PermissionCode::AdminStaffManage,
        false,
    )
    .await?;
    let employee_id = reserve_employee_id_tx(&mut tx, staff.facility_id).await?;
    sqlx::query(
        r#"
        INSERT INTO users (
            id,
            facility_id,
            email,
            display_name,
            password_hash,
            password_change_required
        )
        VALUES ($1, $2, $3, $4, $5, TRUE)
        "#,
    )
    .bind(user_id)
    .bind(staff.facility_id)
    .bind(staff.email.trim().to_lowercase())
    .bind(staff.display_name.trim())
    .bind(staff.initial_password_hash)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO user_permissions (user_id, permission_code) VALUES ($1, $2)
         ON CONFLICT (user_id, permission_code) DO NOTHING",
    )
    .bind(user_id)
    .bind(codec::encode(PermissionCode::AuthMeView)?)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO staff_profiles (
            id,
            facility_id,
            user_id,
            employee_id,
            department,
            position,
            hire_date,
            created_by_user_id,
            updated_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
        "#,
    )
    .bind(staff_id)
    .bind(staff.facility_id)
    .bind(user_id)
    .bind(&employee_id)
    .bind(staff.department.trim())
    .bind(staff.position.trim())
    .bind(staff.hire_date)
    .bind(staff.created_by_user_id)
    .execute(&mut *tx)
    .await?;

    if let Some(profile) = staff.practitioner_profile {
        insert_practitioner_profile_tx(
            &mut tx,
            staff.facility_id,
            staff_id,
            staff.created_by_user_id,
            profile,
        )
        .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO password_reset_tokens (token_hash, user_id, facility_id, expires_at)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(&staff.setup_token_hash)
    .bind(user_id)
    .bind(staff.facility_id)
    .bind(staff.setup_token_expires_at)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO domain_events (
            id,
            event_type,
            aggregate_type,
            aggregate_id,
            facility_id,
            payload
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(DomainEventKind::StaffAccountSetupRequested.as_str())
    .bind("user")
    .bind(user_id)
    .bind(staff.facility_id)
    .bind(json!({ "purpose": "staff_account_setup" }))
    .execute(&mut *tx)
    .await?;

    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: staff.facility_id,
            actor_user_id: Some(staff.created_by_user_id),
            request_id,
            event_type: "admin.staff.created".to_owned(),
            resource_type: "staff".to_owned(),
            resource_id: Some(staff_id),
            metadata: json!({}),
        },
    )
    .await?;
    let response = get_staff_account_with_executor(&mut *tx, staff.facility_id, staff_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("staff account was not found after write"))?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn remove_failed_staff_account_setup(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    user_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<bool> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "DELETE FROM domain_events
         WHERE event_type = $1
           AND aggregate_id = $2
           AND facility_id = $3
           AND payload ->> 'purpose' = 'staff_account_setup'",
    )
    .bind(DomainEventKind::StaffAccountSetupRequested.as_str())
    .bind(user_id)
    .bind(facility_id)
    .execute(&mut *tx)
    .await?;
    let deleted = sqlx::query(
        "DELETE FROM users
         WHERE id = $1
           AND facility_id = $2
           AND password_change_required = TRUE
           AND EXISTS (
               SELECT 1 FROM staff_profiles
               WHERE staff_profiles.id = $3
                 AND staff_profiles.user_id = users.id
                 AND staff_profiles.facility_id = users.facility_id
           )",
    )
    .bind(user_id)
    .bind(facility_id)
    .bind(staff_id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if deleted > 0 {
        insert_audit_event_tx(
            &mut tx,
            NewAuditEvent {
                facility_id,
                actor_user_id: Some(actor_user_id),
                request_id,
                event_type: "admin.staff.create_delivery_compensated".to_owned(),
                resource_type: "staff".to_owned(),
                resource_id: Some(staff_id),
                metadata: json!({ "staff_user_id": user_id }),
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(deleted > 0)
}

async fn reserve_employee_id_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    facility_id: Uuid,
) -> anyhow::Result<String> {
    let facility_code = sqlx::query_scalar::<_, String>(
        "SELECT code FROM facilities WHERE id = $1 AND is_active = TRUE",
    )
    .bind(facility_id)
    .fetch_one(&mut **tx)
    .await?;
    let facility_code = normalize_identifier_facility_code(&facility_code)?;
    let year = Utc::now().year();
    let sequence_number = sqlx::query_scalar::<_, i64>(
        r#"
        INSERT INTO identifier_sequences (facility_id, identifier_type, year, next_number)
        VALUES ($1, $2, $3, 2)
        ON CONFLICT (facility_id, identifier_type, year)
        DO UPDATE SET
            next_number = identifier_sequences.next_number + 1,
            updated_at = now()
        RETURNING next_number - 1
        "#,
    )
    .bind(facility_id)
    .bind(EMPLOYEE_IDENTIFIER_TYPE)
    .bind(year)
    .fetch_one(&mut **tx)
    .await?;

    if !(1..=EMPLOYEE_ID_MAX_SEQUENCE).contains(&sequence_number) {
        anyhow::bail!(
            "employee identifier capacity reached for facility={} year={}",
            facility_id,
            year
        );
    }

    Ok(format!(
        "EMP-{facility_code}-{year}-{sequence_number:0width$}",
        width = EMPLOYEE_ID_SEQUENCE_WIDTH
    ))
}

fn normalize_identifier_facility_code(value: &str) -> anyhow::Result<String> {
    let normalized = value.trim().to_ascii_uppercase();
    if normalized.is_empty()
        || !normalized
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        anyhow::bail!("facility code is required for staff identifier generation");
    }
    Ok(normalized)
}

pub async fn update_staff_account(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    update: UpdateStaffRequest,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<Option<StaffListItem>> {
    let Some(staff) = get_staff_account(pool, facility_id, staff_id).await? else {
        return Ok(None);
    };

    let display_name = update.display_name.map(|value| value.trim().to_owned());
    let department = update.department.map(|value| value.trim().to_owned());
    let position = update.position.map(|value| value.trim().to_owned());

    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE users
         SET display_name = COALESCE($1, display_name),
             updated_at = now()
         WHERE id = $2 AND facility_id = $3",
    )
    .bind(display_name)
    .bind(staff.user_id)
    .bind(facility_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE staff_profiles
         SET department = COALESCE($1, department),
             position = COALESCE($2, position),
             updated_by_user_id = $3,
             updated_at = now()
         WHERE id = $4 AND facility_id = $5",
    )
    .bind(department)
    .bind(position)
    .bind(actor_user_id)
    .bind(staff_id)
    .bind(facility_id)
    .execute(&mut *tx)
    .await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(actor_user_id),
            request_id,
            event_type: "admin.staff.updated".to_owned(),
            resource_type: "staff".to_owned(),
            resource_id: Some(staff_id),
            metadata: json!({}),
        },
    )
    .await?;
    tx.commit().await?;
    get_staff_account(pool, facility_id, staff_id).await
}

pub async fn upsert_practitioner_profile(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    profile: NewPractitionerProfile,
    request_id: Option<String>,
) -> anyhow::Result<Option<StaffListItem>> {
    if get_staff_account(pool, facility_id, staff_id)
        .await?
        .is_none()
    {
        return Ok(None);
    }

    let mut tx = pool.begin().await?;
    insert_practitioner_profile_tx(&mut tx, facility_id, staff_id, actor_user_id, profile).await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(actor_user_id),
            request_id,
            event_type: "admin.practitioner_profile.upserted".to_owned(),
            resource_type: "staff".to_owned(),
            resource_id: Some(staff_id),
            metadata: json!({}),
        },
    )
    .await?;
    tx.commit().await?;
    get_staff_account(pool, facility_id, staff_id).await
}

pub async fn prepare_staff_password_reset_delivery(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    setup_token_hash: String,
    setup_token_expires_at: DateTime<Utc>,
) -> anyhow::Result<Option<StaffListItem>> {
    prepare_staff_password_reset_delivery_with_proof(
        pool,
        facility_id,
        staff_id,
        setup_token_hash,
        setup_token_expires_at,
        None,
    )
    .await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn prepare_staff_password_reset_delivery_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    setup_token_hash: String,
    setup_token_expires_at: DateTime<Utc>,
    actor: BusinessFactorActor,
) -> anyhow::Result<Option<StaffListItem>> {
    prepare_staff_password_reset_delivery_with_proof(
        pool,
        facility_id,
        staff_id,
        setup_token_hash,
        setup_token_expires_at,
        Some(actor),
    )
    .await
}

async fn prepare_staff_password_reset_delivery_with_proof(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    setup_token_hash: String,
    setup_token_expires_at: DateTime<Utc>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<Option<StaffListItem>> {
    let Some(staff) = get_staff_account(pool, facility_id, staff_id).await? else {
        return Ok(None);
    };

    let mut tx = pool.begin().await?;
    let actor_user_id = proof
        .as_ref()
        .map(|actor| actor.identity.user_id)
        .unwrap_or_default();
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        facility_id,
        actor_user_id,
        &[staff.user_id],
        PermissionCode::AdminStaffManage,
        false,
    )
    .await?;
    sqlx::query(
        r#"
        INSERT INTO password_reset_tokens (token_hash, user_id, facility_id, expires_at, used_at)
        VALUES ($1, $2, $3, $4, now())
        "#,
    )
    .bind(&setup_token_hash)
    .bind(staff.user_id)
    .bind(facility_id)
    .bind(setup_token_expires_at)
    .execute(&mut *tx)
    .await?;
    let response = get_staff_account_with_executor(&mut *tx, facility_id, staff_id).await?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn cancel_staff_password_reset_delivery(
    pool: &PgPool,
    facility_id: Uuid,
    user_id: Uuid,
    setup_token_hash: &str,
) -> anyhow::Result<bool> {
    let updated = sqlx::query(
        "UPDATE password_reset_tokens
         SET used_at = COALESCE(used_at, now())
         WHERE token_hash = $1
           AND user_id = $2
           AND facility_id = $3",
    )
    .bind(setup_token_hash)
    .bind(user_id)
    .bind(facility_id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated > 0)
}

pub async fn finalize_staff_password_reset(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
    setup_token_hash: &str,
) -> anyhow::Result<Option<StaffListItem>> {
    finalize_staff_password_reset_with_proof(
        pool,
        facility_id,
        staff_id,
        actor_user_id,
        request_id,
        setup_token_hash,
        None,
    )
    .await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn finalize_staff_password_reset_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
    setup_token_hash: &str,
    actor: BusinessFactorActor,
) -> anyhow::Result<Option<StaffListItem>> {
    finalize_staff_password_reset_with_proof(
        pool,
        facility_id,
        staff_id,
        actor_user_id,
        request_id,
        setup_token_hash,
        Some(actor),
    )
    .await
}

async fn finalize_staff_password_reset_with_proof(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
    setup_token_hash: &str,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<Option<StaffListItem>> {
    let Some(staff) = get_staff_account(pool, facility_id, staff_id).await? else {
        return Ok(None);
    };

    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        facility_id,
        actor_user_id,
        &[staff.user_id],
        PermissionCode::AdminStaffManage,
        false,
    )
    .await?;
    // Match interactive password changes/reset completion: account first,
    // then token rows, so concurrent reset paths cannot invert their locks.
    let active_user = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id = $1 AND facility_id = $2 AND is_active = TRUE FOR NO KEY UPDATE",
    ).bind(staff.user_id).bind(facility_id).fetch_optional(&mut *tx).await?;
    if active_user.is_none() {
        return Ok(None);
    }
    let prepared_setup_token = sqlx::query_scalar::<_, String>(
        "SELECT token_hash
         FROM password_reset_tokens
         WHERE token_hash = $1
           AND user_id = $2
           AND facility_id = $3
           AND used_at IS NOT NULL
           AND expires_at > now()
         FOR UPDATE",
    )
    .bind(setup_token_hash)
    .bind(staff.user_id)
    .bind(facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    if prepared_setup_token.is_none() {
        return Ok(None);
    }
    sqlx::query(
        "UPDATE users
         SET password_change_required = TRUE,
             session_version = session_version + 1,
             updated_at = now()
         WHERE id = $1 AND facility_id = $2",
    )
    .bind(staff.user_id)
    .bind(facility_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE refresh_sessions
         SET revoked_at = COALESCE(revoked_at, now()),
             revoked_reason = COALESCE(revoked_reason, 'admin_forced_password_reset')
         WHERE user_id = $1 AND facility_id = $2",
    )
    .bind(staff.user_id)
    .bind(facility_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE password_reset_tokens
         SET used_at = COALESCE(used_at, now())
         WHERE user_id = $1
           AND facility_id = $2
           AND token_hash <> $3
           AND used_at IS NULL",
    )
    .bind(staff.user_id)
    .bind(facility_id)
    .bind(setup_token_hash)
    .execute(&mut *tx)
    .await?;
    let activated = sqlx::query(
        "UPDATE password_reset_tokens
         SET used_at = NULL
         WHERE token_hash = $1
           AND user_id = $2
           AND facility_id = $3
           AND used_at IS NOT NULL
           AND expires_at > now()",
    )
    .bind(setup_token_hash)
    .bind(staff.user_id)
    .bind(facility_id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if activated != 1 {
        return Ok(None);
    }
    sqlx::query(
        r#"
        INSERT INTO domain_events (
            id,
            event_type,
            aggregate_type,
            aggregate_id,
            facility_id,
            payload
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(DomainEventKind::StaffAccountSetupRequested.as_str())
    .bind("user")
    .bind(staff.user_id)
    .bind(facility_id)
    .bind(json!({ "purpose": "staff_password_reset" }))
    .execute(&mut *tx)
    .await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(actor_user_id),
            request_id,
            event_type: "admin.staff.password_reset_forced".to_owned(),
            resource_type: "staff".to_owned(),
            resource_id: Some(staff_id),
            metadata: json!({}),
        },
    )
    .await?;
    let response = get_staff_account_with_executor(&mut *tx, facility_id, staff_id).await?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn deactivate_staff_account(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<Option<StaffListItem>> {
    set_staff_active(
        pool,
        facility_id,
        staff_id,
        actor_user_id,
        false,
        "admin.staff.deactivated",
        request_id,
        None,
    )
    .await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn deactivate_staff_account_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<Option<StaffListItem>> {
    set_staff_active(
        pool,
        facility_id,
        staff_id,
        actor_user_id,
        false,
        "admin.staff.deactivated",
        request_id,
        Some(actor),
    )
    .await
}

pub async fn reactivate_staff_account(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<Option<StaffListItem>> {
    set_staff_active(
        pool,
        facility_id,
        staff_id,
        actor_user_id,
        true,
        "admin.staff.reactivated",
        request_id,
        None,
    )
    .await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn reactivate_staff_account_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<Option<StaffListItem>> {
    set_staff_active(
        pool,
        facility_id,
        staff_id,
        actor_user_id,
        true,
        "admin.staff.reactivated",
        request_id,
        Some(actor),
    )
    .await
}

pub async fn list_practitioners(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
    search: Option<String>,
    is_active: Option<bool>,
) -> anyhow::Result<Vec<PractitionerListItem>> {
    let mut query = QueryBuilder::new(practitioner_query());
    query.push(" WHERE practitioner_profiles.facility_id = ");
    query.push_bind(facility_id);
    if let Some(pattern) = like_contains_pattern(search.as_deref()) {
        query.push(" AND (users.display_name ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR staff_profiles.employee_id ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR practitioner_profiles.license_number ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR practitioner_profiles.specialization ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR practitioner_profiles.qualification ILIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }
    if let Some(is_active) = is_active {
        query.push(" AND users.is_active = ");
        query.push_bind(is_active);
    }
    append_cursor(
        &mut query,
        "practitioner_profiles.created_at",
        "practitioner_profiles.id",
        cursor,
    );
    query.push(
        " ORDER BY practitioner_profiles.created_at ASC, practitioner_profiles.id ASC LIMIT ",
    );
    query.push_bind(limit);
    let rows = query
        .build_query_as::<PractitionerRow>()
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(practitioner_from_row).collect())
}

pub async fn get_practitioner(
    pool: &PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<PractitionerListItem>> {
    let mut query = QueryBuilder::new(practitioner_query());
    query.push(" WHERE practitioner_profiles.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND (practitioner_profiles.id = ");
    query.push_bind(id);
    query.push(" OR practitioner_profiles.staff_id = ");
    query.push_bind(id);
    query.push(")");
    let row = query
        .build_query_as::<PractitionerRow>()
        .fetch_optional(pool)
        .await?;
    Ok(row.map(practitioner_from_row))
}

pub async fn list_committees(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<CommitteeListItem>> {
    let mut query = QueryBuilder::new(
        "SELECT id, code, name, mandate, status, created_at
         FROM committees
         WHERE facility_id = ",
    );
    query.push_bind(facility_id);
    append_cursor(&mut query, "created_at", "id", cursor);
    query.push(" ORDER BY created_at ASC, id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<CommitteeRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(committee_from_row).collect()
}

pub async fn create_committee(
    pool: &PgPool,
    committee: NewCommittee,
) -> anyhow::Result<CommitteeListItem> {
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO committees (id, facility_id, code, name, mandate, status)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(committee.facility_id)
    .bind(committee.code)
    .bind(committee.name)
    .bind(committee.mandate)
    .bind(codec::encode(CommitteeStatus::Active)?)
    .execute(pool)
    .await?;
    get_committee(pool, committee.facility_id, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("committee was not found after write"))
}

pub async fn list_delegations(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
) -> anyhow::Result<Vec<DelegationListItem>> {
    let mut query = QueryBuilder::new(delegation_query());
    query.push(" WHERE delegations.facility_id = ");
    query.push_bind(facility_id);
    append_cursor(
        &mut query,
        "delegations.created_at",
        "delegations.id",
        cursor,
    );
    query.push(" ORDER BY delegations.created_at ASC, delegations.id ASC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<DelegationRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(delegation_from_row).collect()
}

pub async fn create_delegation(
    pool: &PgPool,
    delegation: NewDelegation,
    request_id: Option<String>,
) -> anyhow::Result<DelegationListItem> {
    create_delegation_with_proof(pool, delegation, request_id, None).await
}

/// Mandatory same-transaction proof for HTTP/service callers.
pub async fn create_delegation_authorized(
    pool: &PgPool,
    delegation: NewDelegation,
    request_id: Option<String>,
    actor: BusinessFactorActor,
) -> anyhow::Result<DelegationListItem> {
    create_delegation_with_proof(pool, delegation, request_id, Some(actor)).await
}

async fn create_delegation_with_proof(
    pool: &PgPool,
    delegation: NewDelegation,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<DelegationListItem> {
    let id = Uuid::new_v4();
    let permission_code = codec::encode(delegation.permission_code)?;
    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        delegation.facility_id,
        delegation.actor_user_id,
        &[delegation.delegate_user_id, delegation.delegator_user_id],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    let target = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id=$1 AND facility_id=$2 AND is_active=TRUE FOR NO KEY UPDATE",
    )
    .bind(delegation.delegate_user_id)
    .bind(delegation.facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    if target.is_none() {
        return Err(AdminCommandConflict::ReferenceUnavailable.into());
    }
    let delegator = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id=$1 AND facility_id=$2 AND is_active=TRUE",
    )
    .bind(delegation.delegator_user_id)
    .bind(delegation.facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    if delegator.is_none() {
        return Err(AdminCommandConflict::ReferenceUnavailable.into());
    }
    sqlx::query(
        "INSERT INTO delegations (
            id, facility_id, delegator_user_id, delegate_user_id, permission_code,
            starts_at, ends_at, status, reason
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(id)
    .bind(delegation.facility_id)
    .bind(delegation.delegator_user_id)
    .bind(delegation.delegate_user_id)
    .bind(&permission_code)
    .bind(delegation.starts_at)
    .bind(delegation.ends_at)
    .bind(codec::encode(DelegationStatus::Active)?)
    .bind(delegation.reason)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET permission_version = permission_version + 1, updated_at = now() WHERE id = $1 AND facility_id = $2")
        .bind(delegation.delegate_user_id)
        .bind(delegation.facility_id)
        .execute(&mut *tx)
        .await?;
    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: delegation.facility_id,
            actor_user_id: Some(delegation.actor_user_id),
            request_id,
            event_type: "admin.delegation.created".to_owned(),
            resource_type: "delegation".to_owned(),
            resource_id: Some(id),
            metadata: json!({
                "permission_code": permission_code,
                "delegator_user_id": delegation.delegator_user_id
            }),
        },
    )
    .await?;
    let response = get_delegation(&mut *tx, delegation.facility_id, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("delegation was not found after write"))?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn audit_event_statistics(
    pool: &PgPool,
    facility_id: Uuid,
) -> anyhow::Result<AuditEventStatistics> {
    let mut tx = pool.begin().await?;
    // Historical counts can scan a facility's full audit index. Give this
    // report a server-side deadline so cancellation also bounds database work.
    sqlx::query("SET LOCAL statement_timeout = '125ms'")
        .execute(&mut *tx)
        .await?;
    let (as_of, total_logs, logs_today_utc, logs_last_7_days, active_users) =
        sqlx::query_as::<_, (DateTime<Utc>, i64, i64, i64, i64)>(
            "WITH bounds AS (
                SELECT statement_timestamp() AS as_of,
                       date_trunc('day', statement_timestamp(), 'UTC') AS today_start,
                       statement_timestamp() - interval '168 hours' AS recent_start
             )
             SELECT bounds.as_of, counts.total_logs, counts.logs_today_utc, counts.logs_last_7_days,
                    (SELECT COUNT(*)
                     FROM users u
                     WHERE u.facility_id = $1 AND u.is_active
                       AND EXISTS (
                         SELECT 1
                         FROM refresh_sessions s
                         WHERE s.user_id = u.id AND s.facility_id = u.facility_id
                           AND s.session_version = u.session_version
                           AND s.permission_version_at_issue = u.permission_version
                           AND s.revoked_at IS NULL
                           AND s.expires_at > bounds.as_of
                           AND s.idle_expires_at > bounds.as_of
                           AND s.absolute_expires_at > bounds.as_of
                       ))
             FROM bounds
             CROSS JOIN LATERAL (
                 SELECT COUNT(*) AS total_logs,
                        COUNT(*) FILTER (WHERE occurred_at >= bounds.today_start) AS logs_today_utc,
                        COUNT(*) FILTER (WHERE occurred_at >= bounds.recent_start) AS logs_last_7_days
                 FROM audit_events
                 WHERE facility_id = $1 AND occurred_at < bounds.as_of
             ) counts",
        )
        .bind(facility_id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(AuditEventStatistics {
        as_of,
        total_logs,
        logs_today_utc,
        logs_last_7_days,
        active_users,
    })
}

pub async fn list_audit_events(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<AdminCursor>,
    limit: i64,
    filters: AuditEventFilters,
) -> anyhow::Result<Vec<AuditEventListItem>> {
    anyhow::ensure!(
        audit_labels_supported(filters.category.as_deref(), filters.action.as_deref()),
        "unsupported audit category or action"
    );
    let mut query = QueryBuilder::new(
        "SELECT audit_events.id,
                users.id AS actor_user_id,
                users.display_name AS actor_display_name,
                audit_events.request_id,
                audit_events.event_type,
                audit_events.resource_type,
                audit_events.resource_id,
                audit_events.occurred_at
         FROM audit_events
         LEFT JOIN users ON users.id = audit_events.actor_user_id
                        AND users.facility_id = audit_events.facility_id
         WHERE audit_events.facility_id = ",
    );
    query.push_bind(facility_id);
    if let Some(actor_user_id) = filters.actor_user_id {
        query.push(" AND users.id = ");
        query.push_bind(actor_user_id);
    }
    if let Some(resource_type) = filters.resource_type.as_deref() {
        query.push(" AND audit_events.resource_type = ");
        query.push_bind(resource_type);
    }
    if let Some(pattern) = like_contains_pattern(filters.search.as_deref()) {
        query.push(" AND (audit_events.event_type ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR audit_events.resource_type ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR audit_events.resource_id::text ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR audit_events.request_id ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR users.display_name ILIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }
    if let Some(start_date) = filters.start_date {
        let starts_at = start_date
            .and_hms_opt(0, 0, 0)
            .expect("valid audit start date")
            .and_utc();
        query.push(" AND audit_events.occurred_at >= ");
        query.push_bind(starts_at);
    }
    if let Some(end_date) = filters.end_date {
        let ends_before = end_date
            .succ_opt()
            .and_then(|next| next.and_hms_opt(0, 0, 0))
            .ok_or_else(|| anyhow::anyhow!("invalid audit end date"))?
            .and_utc();
        query.push(" AND audit_events.occurred_at < ");
        query.push_bind(ends_before);
    }
    push_audit_category_filter(&mut query, filters.category.as_deref());
    push_audit_action_filter(&mut query, filters.action.as_deref());
    if let Some(cursor) = cursor {
        if filters.timestamp_desc {
            query.push(" AND (audit_events.occurred_at, audit_events.id) < (");
        } else {
            query.push(" AND (audit_events.occurred_at, audit_events.id) > (");
        }
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    if filters.timestamp_desc {
        query.push(" ORDER BY audit_events.occurred_at DESC, audit_events.id DESC LIMIT ");
    } else {
        query.push(" ORDER BY audit_events.occurred_at ASC, audit_events.id ASC LIMIT ");
    }
    query.push_bind(limit);
    let rows = query
        .build_query_as::<AuditEventRow>()
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(audit_event_from_row).collect())
}

fn push_audit_category_filter(
    query: &mut QueryBuilder<'_, sqlx::Postgres>,
    category: Option<&str>,
) {
    let Some(terms) = audit_category_terms(category) else {
        return;
    };
    query.push(" AND (");
    for (index, term) in terms.iter().enumerate() {
        if index > 0 {
            query.push(" OR ");
        }
        let pattern = format!("%{term}%");
        query.push("audit_events.resource_type ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" OR audit_events.event_type ILIKE ");
        query.push_bind(pattern);
    }
    query.push(")");
}

fn push_audit_action_filter(query: &mut QueryBuilder<'_, sqlx::Postgres>, action: Option<&str>) {
    let Some(terms) = audit_action_terms(action) else {
        return;
    };
    query.push(" AND (");
    for (index, term) in terms.iter().enumerate() {
        if index > 0 {
            query.push(" OR ");
        }
        query.push("audit_events.event_type ILIKE ");
        query.push_bind(format!("%{term}%"));
    }
    query.push(")");
}

pub fn audit_labels_supported(category: Option<&str>, action: Option<&str>) -> bool {
    let unfiltered = |value: &str| {
        let value = value.trim();
        value.is_empty() || value.eq_ignore_ascii_case("all")
    };
    category.is_none_or(|value| unfiltered(value) || audit_category_terms(Some(value)).is_some())
        && action.is_none_or(|value| unfiltered(value) || audit_action_terms(Some(value)).is_some())
}

fn audit_category_terms(category: Option<&str>) -> Option<&'static [&'static str]> {
    match category?.trim().to_ascii_uppercase().as_str() {
        "" | "ALL" => None,
        "ADMIN" => Some(&[
            "admin",
            "authority",
            "committee",
            "delegation",
            "feature",
            "org",
            "permission",
            "position",
            "staff",
        ]),
        "AUTHENTICATION" => Some(&["auth", "login", "logout", "password", "session"]),
        "PATIENT" => Some(&["patient"]),
        "CLINICAL" => Some(&["allergy", "clinical", "note", "prescription", "problem"]),
        "ENCOUNTER" => Some(&["encounter", "triage", "visit"]),
        "WARD" => Some(&["admission", "bed", "discharge", "transfer", "ward"]),
        "APPOINTMENT" => Some(&["appointment", "schedule"]),
        "LABORATORY" => Some(&["lab", "result", "specimen"]),
        "BILLING" => Some(&["billing", "claim", "invoice", "nhis", "payment"]),
        "PHARMACY" => Some(&["controlled", "dispense", "medication", "pharmacy"]),
        "NURSING" => Some(&["handoff", "nursing", "vitals"]),
        "REFERRAL" => Some(&["referral", "waitlist"]),
        _ => None,
    }
}

fn audit_action_terms(action: Option<&str>) -> Option<&'static [&'static str]> {
    match action?.trim().to_ascii_uppercase().as_str() {
        "" | "ALL" => None,
        "CREATE" => Some(&["assigned", "created", "granted"]),
        "READ" => Some(&["read", "viewed"]),
        "UPDATE" => Some(&["approved", "completed", "fulfilled", "revoked", "updated"]),
        "DELETE" => Some(&["deleted", "removed"]),
        "ADMISSION" => Some(&["admission", "admitted"]),
        "DISCHARGE" => Some(&["discharge", "discharged"]),
        "TRANSFER" => Some(&["transfer", "transferred"]),
        "CANCEL" => Some(&["cancel", "cancelled", "canceled"]),
        _ => None,
    }
}

pub async fn insert_audit_event(pool: &PgPool, event: NewAuditEvent) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO audit_events (
            id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(Uuid::new_v4())
    .bind(event.facility_id)
    .bind(event.actor_user_id)
    .bind(event.request_id)
    .bind(event.event_type)
    .bind(event.resource_type)
    .bind(event.resource_id)
    .bind(event.metadata)
    .execute(pool)
    .await?;
    Ok(())
}

pub(crate) async fn insert_audit_event_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    event: NewAuditEvent,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO audit_events (
            id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(Uuid::new_v4())
    .bind(event.facility_id)
    .bind(event.actor_user_id)
    .bind(event.request_id)
    .bind(event.event_type)
    .bind(event.resource_type)
    .bind(event.resource_id)
    .bind(event.metadata)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn facility_profile(
    pool: &PgPool,
    facility_id: Uuid,
) -> anyhow::Result<Option<DeploymentProfile>> {
    let row = sqlx::query_as::<_, FacilityProfileRow>(
        "SELECT deployment_profile FROM facilities WHERE id = $1 AND is_active = TRUE",
    )
    .bind(facility_id)
    .fetch_optional(pool)
    .await?;
    row.map(|row| codec::decode(&row.deployment_profile))
        .transpose()
}

async fn feature_entitlement_overrides<'e, E>(
    executor: E,
    facility_id: Uuid,
) -> anyhow::Result<HashMap<FeatureKey, FeatureEntitlementRow>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let rows = sqlx::query_as::<_, FeatureEntitlementRow>(
        r#"
        SELECT feature_key,
               enabled,
               updated_at,
               updated_by_user_id
        FROM facility_feature_entitlements
        WHERE facility_id = $1
        "#,
    )
    .bind(facility_id)
    .fetch_all(executor)
    .await?;

    let mut overrides = HashMap::new();
    for row in rows {
        let feature = codec::decode(&row.feature_key)?;
        overrides.insert(feature, row);
    }
    Ok(overrides)
}

fn feature_entitlement_item(
    feature: FeatureKey,
    defaults: &HashMap<FeatureKey, bool>,
    overrides: &HashMap<FeatureKey, FeatureEntitlementRow>,
) -> FeatureEntitlementListItem {
    let profile_default = defaults.get(&feature).copied().unwrap_or(false);
    let override_row = overrides.get(&feature);
    FeatureEntitlementListItem {
        feature,
        enabled: override_row
            .map(|row| row.enabled)
            .unwrap_or(profile_default),
        profile_default,
        override_enabled: override_row.map(|row| row.enabled),
        updated_at: override_row.map(|row| row.updated_at),
        updated_by_user_id: override_row.and_then(|row| row.updated_by_user_id),
    }
}

async fn insert_practitioner_profile_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    profile: NewPractitionerProfile,
) -> anyhow::Result<()> {
    let saved = sqlx::query(
        r#"
        INSERT INTO practitioner_profiles (
            id,
            facility_id,
            staff_id,
            license_number,
            specialization,
            qualification,
            fhir_practitioner_id,
            created_by_user_id,
            updated_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
        ON CONFLICT (staff_id) DO UPDATE
        SET license_number = EXCLUDED.license_number,
            specialization = EXCLUDED.specialization,
            qualification = EXCLUDED.qualification,
            fhir_practitioner_id = EXCLUDED.fhir_practitioner_id,
            updated_by_user_id = EXCLUDED.updated_by_user_id,
            updated_at = now()
        WHERE practitioner_profiles.facility_id = EXCLUDED.facility_id
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(facility_id)
    .bind(staff_id)
    .bind(profile.license_number.trim())
    .bind(profile.specialization.trim())
    .bind(profile.qualification.trim())
    .bind(
        profile
            .fhir_practitioner_id
            .map(|value| value.trim().to_owned()),
    )
    .bind(actor_user_id)
    .execute(&mut **tx)
    .await?;

    if saved.rows_affected() != 1 {
        return Err(PractitionerProfileScopeConflict.into());
    }

    Ok(())
}

async fn set_staff_active(
    pool: &PgPool,
    facility_id: Uuid,
    staff_id: Uuid,
    actor_user_id: Uuid,
    is_active: bool,
    event_type: &'static str,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<Option<StaffListItem>> {
    let Some(staff) = get_staff_account(pool, facility_id, staff_id).await? else {
        return Ok(None);
    };

    let mut tx = pool.begin().await?;
    let proof_deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        facility_id,
        actor_user_id,
        &[staff.user_id],
        PermissionCode::AdminStaffManage,
        false,
    )
    .await?;
    let changed = sqlx::query(
        "UPDATE users
         SET is_active = $3,
             session_version = session_version + 1,
             updated_at = now()
         WHERE id = $1 AND facility_id = $2 AND is_active IS DISTINCT FROM $3",
    )
    .bind(staff.user_id)
    .bind(facility_id)
    .bind(is_active)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        > 0;
    if changed && !is_active {
        sqlx::query(
            "UPDATE refresh_sessions
             SET revoked_at = COALESCE(revoked_at, now()),
                 revoked_reason = COALESCE(revoked_reason, 'admin_staff_deactivated')
             WHERE user_id = $1 AND facility_id = $2",
        )
        .bind(staff.user_id)
        .bind(facility_id)
        .execute(&mut *tx)
        .await?;
    }
    if changed {
        insert_audit_event_tx(
            &mut tx,
            NewAuditEvent {
                facility_id,
                actor_user_id: Some(actor_user_id),
                request_id,
                event_type: event_type.to_owned(),
                resource_type: "staff".to_owned(),
                resource_id: Some(staff_id),
                metadata: json!({ "active": is_active }),
            },
        )
        .await?;
    }
    let response = get_staff_account_with_executor(&mut *tx, facility_id, staff_id).await?;
    privileged::finish(&mut tx, proof_deadline).await?;
    tx.commit().await?;
    Ok(response)
}

async fn get_organization_unit(
    pool: &PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<OrganizationUnitListItem>> {
    let row = sqlx::query_as::<_, OrganizationUnitRow>(
        "SELECT organization_units.id,
                organization_units.code,
                organization_units.name,
                organization_units.unit_type,
                parent.id AS parent_unit_id,
                parent.name AS parent_unit_name,
                organization_units.is_active,
                organization_units.created_at,
                organization_units.updated_at, organization_units.version
         FROM organization_units
         LEFT JOIN organization_units parent ON parent.id = organization_units.parent_unit_id
           AND parent.facility_id = organization_units.facility_id
         WHERE organization_units.facility_id = $1 AND organization_units.id = $2",
    )
    .bind(facility_id)
    .bind(id)
    .fetch_optional(pool)
    .await?;
    row.map(organization_unit_from_row).transpose()
}

async fn get_position_template<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<PositionTemplateListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let row = sqlx::query_as::<_, PositionTemplateRow>(
        "SELECT id, code, title, description, permission_codes, created_at
         FROM position_templates
         WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility_id)
    .bind(id)
    .fetch_optional(executor)
    .await?;
    row.map(position_template_from_row).transpose()
}

async fn get_position<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<PositionListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = QueryBuilder::new(position_query());
    query.push(" WHERE positions.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND positions.id = ");
    query.push_bind(id);
    let row = query
        .build_query_as::<PositionRow>()
        .fetch_optional(executor)
        .await?;
    row.map(position_from_row).transpose()
}

async fn get_authority_appointment<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<AuthorityAppointmentListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = QueryBuilder::new(authority_appointment_query());
    query.push(" WHERE authority_appointments.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND authority_appointments.id = ");
    query.push_bind(id);
    let row = query
        .build_query_as::<AuthorityAppointmentRow>()
        .fetch_optional(executor)
        .await?;
    row.map(authority_appointment_from_row).transpose()
}

async fn get_permission_assignment<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<PermissionAssignmentListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = QueryBuilder::new(permission_assignment_query());
    query.push(" WHERE permission_assignments.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND permission_assignments.id = ");
    query.push_bind(id);
    let row = query
        .build_query_as::<PermissionAssignmentRow>()
        .fetch_optional(executor)
        .await?;
    row.map(permission_assignment_from_row).transpose()
}

async fn get_committee(
    pool: &PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<CommitteeListItem>> {
    let row = sqlx::query_as::<_, CommitteeRow>(
        "SELECT id, code, name, mandate, status, created_at
         FROM committees
         WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility_id)
    .bind(id)
    .fetch_optional(pool)
    .await?;
    row.map(committee_from_row).transpose()
}

async fn get_delegation<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<DelegationListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = QueryBuilder::new(delegation_query());
    query.push(" WHERE delegations.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND delegations.id = ");
    query.push_bind(id);
    let row = query
        .build_query_as::<DelegationRow>()
        .fetch_optional(executor)
        .await?;
    row.map(delegation_from_row).transpose()
}

fn append_cursor(
    query: &mut QueryBuilder<'_, sqlx::Postgres>,
    time_column: &str,
    id_column: &str,
    cursor: Option<AdminCursor>,
) {
    if let Some(cursor) = cursor {
        query.push(" AND (");
        query.push(time_column);
        query.push(", ");
        query.push(id_column);
        query.push(") > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
}

fn like_contains_pattern(search: Option<&str>) -> Option<String> {
    let search = search?.trim();
    if search.is_empty() {
        return None;
    }
    let mut escaped = String::with_capacity(search.len());
    for ch in search.chars() {
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '%' => escaped.push_str("\\%"),
            '_' => escaped.push_str("\\_"),
            _ => escaped.push(ch),
        }
    }
    Some(format!("%{escaped}%"))
}

fn staff_query() -> &'static str {
    "SELECT staff_profiles.id,
            staff_profiles.user_id,
            users.email,
            users.display_name,
            staff_profiles.employee_id,
            staff_profiles.department,
            staff_profiles.position,
            staff_profiles.hire_date,
            users.is_active,
            users.password_change_required,
            users.session_version,
            users.permission_version,
            practitioner_profiles.id AS practitioner_profile_id,
            practitioner_profiles.license_number,
            practitioner_profiles.specialization,
            practitioner_profiles.qualification,
            practitioner_profiles.fhir_practitioner_id,
            staff_profiles.created_at
     FROM staff_profiles
     JOIN users ON users.id = staff_profiles.user_id
               AND users.facility_id = staff_profiles.facility_id
     LEFT JOIN practitioner_profiles ON practitioner_profiles.staff_id = staff_profiles.id
                                    AND practitioner_profiles.facility_id = staff_profiles.facility_id"
}

fn practitioner_query() -> &'static str {
    "SELECT practitioner_profiles.id,
            practitioner_profiles.staff_id,
            staff_profiles.user_id,
            users.display_name,
            staff_profiles.employee_id,
            practitioner_profiles.license_number,
            practitioner_profiles.specialization,
            practitioner_profiles.qualification,
            practitioner_profiles.fhir_practitioner_id,
            users.is_active,
            practitioner_profiles.created_at
     FROM practitioner_profiles
     JOIN staff_profiles ON staff_profiles.id = practitioner_profiles.staff_id
                        AND staff_profiles.facility_id = practitioner_profiles.facility_id
     JOIN users ON users.id = staff_profiles.user_id
               AND users.facility_id = staff_profiles.facility_id"
}

fn position_query() -> &'static str {
    "SELECT positions.id,
            positions.code,
            positions.title,
            positions.org_unit_id,
            organization_units.name AS org_unit_name,
            position_templates.id AS template_id,
            positions.status,
            positions.created_at
     FROM positions
     JOIN organization_units ON organization_units.id = positions.org_unit_id
       AND organization_units.facility_id = positions.facility_id
     LEFT JOIN position_templates ON position_templates.id = positions.template_id
       AND position_templates.facility_id = positions.facility_id"
}

fn authority_appointment_query() -> &'static str {
    "SELECT authority_appointments.id,
            authority_appointments.position_id,
            positions.title AS position_title,
            authority_appointments.user_id,
            users.display_name AS user_display_name,
            authority_appointments.appointment_type,
            authority_appointments.starts_at,
            authority_appointments.ends_at,
            authority_appointments.status,
            authority_appointments.created_at
     FROM authority_appointments
     JOIN positions ON positions.id = authority_appointments.position_id
          AND positions.facility_id = authority_appointments.facility_id
     JOIN users ON users.id = authority_appointments.user_id
       AND users.facility_id = authority_appointments.facility_id"
}

fn permission_assignment_query() -> &'static str {
    "SELECT permission_assignments.id,
            permission_assignments.grantee_user_id,
            users.display_name AS grantee_display_name,
            permission_assignments.permission_code,
            permission_assignments.scope_type,
            permission_assignments.scope_id,
            permission_assignments.starts_at,
            permission_assignments.ends_at,
            permission_assignments.status,
            permission_assignments.created_at
     FROM permission_assignments
     JOIN users ON users.id = permission_assignments.grantee_user_id
       AND users.facility_id = permission_assignments.facility_id"
}

fn delegation_query() -> &'static str {
    "SELECT delegations.id,
            delegations.delegator_user_id,
            delegator.display_name AS delegator_display_name,
            delegations.delegate_user_id,
            delegate.display_name AS delegate_display_name,
            delegations.permission_code,
            delegations.starts_at,
            delegations.ends_at,
            delegations.status,
            delegations.reason,
            delegations.created_at
     FROM delegations
     JOIN users delegator ON delegator.id = delegations.delegator_user_id
       AND delegator.facility_id = delegations.facility_id
     JOIN users delegate ON delegate.id = delegations.delegate_user_id
       AND delegate.facility_id = delegations.facility_id"
}

fn organization_unit_from_row(
    row: OrganizationUnitRow,
) -> anyhow::Result<OrganizationUnitListItem> {
    Ok(OrganizationUnitListItem {
        id: row.id,
        code: row.code,
        name: row.name,
        unit_type: codec::decode(&row.unit_type)?,
        parent_unit_id: row.parent_unit_id,
        parent_unit_name: row.parent_unit_name,
        is_active: row.is_active,
        created_at: row.created_at,
        updated_at: row.updated_at,
        version: row.version,
    })
}

fn position_template_from_row(
    row: PositionTemplateRow,
) -> anyhow::Result<PositionTemplateListItem> {
    let permission_codes = row
        .permission_codes
        .iter()
        .map(|value| codec::decode(value))
        .collect::<anyhow::Result<Vec<PermissionCode>>>()?;
    Ok(PositionTemplateListItem {
        id: row.id,
        code: row.code,
        title: row.title,
        description: row.description,
        permission_codes,
        created_at: row.created_at,
    })
}

fn position_from_row(row: PositionRow) -> anyhow::Result<PositionListItem> {
    Ok(PositionListItem {
        id: row.id,
        code: row.code,
        title: row.title,
        org_unit_id: row.org_unit_id,
        org_unit_name: row.org_unit_name,
        template_id: row.template_id,
        status: codec::decode(&row.status)?,
        created_at: row.created_at,
    })
}

fn authority_appointment_from_row(
    row: AuthorityAppointmentRow,
) -> anyhow::Result<AuthorityAppointmentListItem> {
    Ok(AuthorityAppointmentListItem {
        id: row.id,
        position_id: row.position_id,
        position_title: row.position_title,
        user_id: row.user_id,
        user_display_name: row.user_display_name,
        appointment_type: row.appointment_type,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        status: codec::decode(&row.status)?,
        created_at: row.created_at,
    })
}

fn active_authority_from_row(row: ActiveAuthorityRow) -> anyhow::Result<ActiveAuthority> {
    let source = match row.source.as_str() {
        "position_appointment" => AuthoritySource::PositionAppointment,
        "permission_assignment" => AuthoritySource::PermissionAssignment,
        "delegation" => AuthoritySource::Delegation,
        other => anyhow::bail!("unsupported authority source: {other}"),
    };
    let permission_code = row
        .permission_code
        .as_deref()
        .map(codec::decode)
        .transpose()?;
    Ok(ActiveAuthority {
        source,
        source_id: row.source_id,
        facility_id: row.facility_id,
        permission_code,
        scope: AuthorityScope {
            scope_type: row.scope_type,
            scope_id: row.scope_id,
        },
        starts_at: row.starts_at,
        ends_at: row.ends_at,
    })
}

pub(crate) fn active_authorities_from_rows(
    rows: Vec<ActiveAuthorityRow>,
) -> anyhow::Result<Vec<ActiveAuthority>> {
    rows.into_iter().map(active_authority_from_row).collect()
}

fn permission_assignment_from_row(
    row: PermissionAssignmentRow,
) -> anyhow::Result<PermissionAssignmentListItem> {
    Ok(PermissionAssignmentListItem {
        id: row.id,
        grantee_user_id: row.grantee_user_id,
        grantee_display_name: row.grantee_display_name,
        permission_code: codec::decode(&row.permission_code)?,
        scope_type: row.scope_type,
        scope_id: row.scope_id,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        status: codec::decode(&row.status)?,
        created_at: row.created_at,
    })
}

fn staff_from_row(row: StaffRow) -> anyhow::Result<StaffListItem> {
    let practitioner_profile =
        if let (Some(id), Some(license_number), Some(specialization), Some(qualification)) = (
            row.practitioner_profile_id,
            row.license_number,
            row.specialization,
            row.qualification,
        ) {
            Some(PractitionerProfileSummary {
                id,
                license_number,
                specialization,
                qualification,
                fhir_practitioner_id: row.fhir_practitioner_id,
            })
        } else {
            None
        };

    Ok(StaffListItem {
        id: row.id,
        user_id: row.user_id,
        email: row.email,
        display_name: row.display_name,
        employee_id: row.employee_id,
        department: row.department,
        position: row.position,
        hire_date: row.hire_date,
        is_active: row.is_active,
        password_change_required: row.password_change_required,
        session_version: row.session_version,
        permission_version: row.permission_version,
        practitioner_profile,
        created_at: row.created_at,
    })
}

fn staff_directory_from_row(row: StaffRow) -> StaffDirectoryItem {
    StaffDirectoryItem {
        user_id: row.user_id,
        email: row.email,
        display_name: row.display_name,
        employee_id: row.employee_id,
        department: row.department,
        position: row.position,
        created_at: row.created_at,
    }
}

fn practitioner_from_row(row: PractitionerRow) -> PractitionerListItem {
    PractitionerListItem {
        id: row.id,
        staff_id: row.staff_id,
        user_id: row.user_id,
        display_name: row.display_name,
        employee_id: row.employee_id,
        license_number: row.license_number,
        specialization: row.specialization,
        qualification: row.qualification,
        fhir_practitioner_id: row.fhir_practitioner_id,
        is_active: row.is_active,
        created_at: row.created_at,
    }
}

fn committee_from_row(row: CommitteeRow) -> anyhow::Result<CommitteeListItem> {
    Ok(CommitteeListItem {
        id: row.id,
        code: row.code,
        name: row.name,
        mandate: row.mandate,
        status: codec::decode(&row.status)?,
        created_at: row.created_at,
    })
}

fn delegation_from_row(row: DelegationRow) -> anyhow::Result<DelegationListItem> {
    Ok(DelegationListItem {
        id: row.id,
        delegator_user_id: row.delegator_user_id,
        delegator_display_name: row.delegator_display_name,
        delegate_user_id: row.delegate_user_id,
        delegate_display_name: row.delegate_display_name,
        permission_code: codec::decode(&row.permission_code)?,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        status: codec::decode(&row.status)?,
        reason: row.reason,
        created_at: row.created_at,
    })
}

fn audit_event_from_row(row: AuditEventRow) -> AuditEventListItem {
    AuditEventListItem {
        id: row.id,
        actor_user_id: row.actor_user_id,
        actor_display_name: row.actor_display_name,
        request_id: row.request_id,
        event_type: row.event_type,
        resource_type: row.resource_type,
        resource_id: row.resource_id,
        occurred_at: row.occurred_at,
    }
}
