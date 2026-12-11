use chrono::{DateTime, Utc};
use hms_domain::billing::catalog_metadata::{
    BillingCatalogCategorySelection, BillingCatalogChange, BillingCatalogChangeReceipt,
    BillingCatalogChangeRequest, BillingCatalogChangeResult, BillingServiceCategory,
    BillingServiceMetadata,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sqlx::{types::Json, FromRow, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

use super::{apply_cursor, billing_search_patterns, BillingCursor};
use crate::{
    auth::assurance::{self, BusinessFactorActor, FactorError, PrivilegedDeadline},
    codec, PgPool,
};

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CatalogMetadataError {
    Missing,
    InvalidInput,
    VersionChanged,
    CategoryUnavailable,
    CategoryInUse,
    RequestConflict,
    RequestBusy,
}

impl std::fmt::Display for CatalogMetadataError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Missing => "The billing catalog record is unavailable.",
            Self::InvalidInput => "Review the required catalog fields.",
            Self::VersionChanged => "Reload and review the current catalog version.",
            Self::CategoryUnavailable => "Choose an active category in this facility.",
            Self::CategoryInUse => {
                "Move the active services to another category before retiring this category."
            }
            Self::RequestConflict => {
                "This request reference was already used for another catalog change."
            }
            Self::RequestBusy => "Check the original catalog request before submitting it again.",
        })
    }
}

impl std::error::Error for CatalogMetadataError {}

#[derive(FromRow)]
struct CategoryRow {
    id: Uuid,
    name: String,
    description: Option<String>,
    active: bool,
    version: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<CategoryRow> for BillingServiceCategory {
    fn from(row: CategoryRow) -> Self {
        Self {
            id: row.id,
            name: row.name,
            description: row.description,
            active: row.active,
            version: row.version,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(FromRow)]
struct ServiceRow {
    id: Uuid,
    code: String,
    service_kind: String,
    name: String,
    description: Option<String>,
    category_id: Option<Uuid>,
    active: bool,
    version: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<ServiceRow> for BillingServiceMetadata {
    fn from(row: ServiceRow) -> Self {
        Self {
            id: row.id,
            code: row.code,
            service_kind: row.service_kind,
            name: row.name,
            description: row.description,
            category_id: row.category_id,
            active: row.active,
            version: row.version,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

const CATEGORY_COLUMNS: &str = "id, name, description, active, version, created_at, updated_at";
const SERVICE_COLUMNS: &str = "id, code, service_kind, name, description, category_id, active,
    catalog_version AS version, created_at, COALESCE(catalog_updated_at, created_at) AS updated_at";

async fn bounded_transaction(pool: &PgPool) -> anyhow::Result<Tx<'_>> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "SELECT set_config('lock_timeout','100ms',true),
                        set_config('statement_timeout','750ms',true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

async fn require_demographics(tx: &mut Tx<'_>, user: Uuid) -> anyhow::Result<()> {
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM effective_user_permissions
                       WHERE user_id=$1 AND permission_code='patient.demographics.view')
             AND EXISTS(SELECT 1 FROM user_patient_visibility
                        WHERE user_id=$1 AND visibility='demographics')",
    )
    .bind(user)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(FactorError::AuthorizationExpired.into());
    }
    Ok(())
}

async fn read_authority(tx: &mut Tx<'_>, actor: &mut BusinessFactorActor) -> anyhow::Result<()> {
    assurance::require_read_session_tx(tx, &mut actor.identity).await?;
    assurance::require_current_feature_tx(tx, &actor.identity, FeatureKey::Billing).await?;
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM effective_user_permissions WHERE user_id=$1 AND permission_code=$2)",
    )
    .bind(actor.identity.user_id)
    .bind(codec::encode(PermissionCode::BillingView)?)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(FactorError::AuthorizationExpired.into());
    }
    require_demographics(tx, actor.identity.user_id).await?;
    crate::network::require_publication_tx(
        tx,
        actor.identity.facility_id,
        actor.resolved_network_policy_version,
    )
    .await
}

async fn write_authority(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
) -> anyhow::Result<PrivilegedDeadline> {
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let end = assurance::require_family_business_tx(
        tx,
        actor,
        facility,
        user,
        PermissionCode::BillingManage,
        FeatureKey::Billing,
    )
    .await?;
    require_demographics(tx, user).await?;
    Ok(end)
}

pub async fn categories(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    cursor: Option<BillingCursor>,
    limit: i64,
    search: Option<&str>,
    active: Option<bool>,
) -> anyhow::Result<Vec<BillingServiceCategory>> {
    let mut tx = bounded_transaction(pool).await?;
    read_authority(&mut tx, &mut actor).await?;
    let mut query = QueryBuilder::new(format!(
        "SELECT {CATEGORY_COLUMNS} FROM billing_service_categories WHERE facility_id="
    ));
    query.push_bind(actor.identity.facility_id);
    if let Some(active) = active {
        query.push(" AND active=").push_bind(active);
    }
    for pattern in billing_search_patterns(search) {
        query
            .push(" AND name ILIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\'");
    }
    apply_cursor(&mut query, "created_at", "id", cursor);
    query
        .push(" ORDER BY created_at DESC,id DESC LIMIT ")
        .push_bind(limit);
    let rows = query
        .build_query_as::<CategoryRow>()
        .fetch_all(&mut *tx)
        .await?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(rows.into_iter().map(Into::into).collect())
}

async fn category(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
    lock: bool,
) -> anyhow::Result<BillingServiceCategory> {
    let lock_clause = if lock { " FOR NO KEY UPDATE" } else { "" };
    let row = sqlx::query_as::<_, CategoryRow>(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM billing_service_categories WHERE facility_id=$1 AND id=$2{lock_clause}"
    ))
    .bind(facility)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(CatalogMetadataError::Missing)?;
    Ok(row.into())
}

async fn service(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
    lock: bool,
) -> anyhow::Result<BillingServiceMetadata> {
    let lock_clause = if lock { " FOR NO KEY UPDATE" } else { "" };
    let row = sqlx::query_as::<_, ServiceRow>(&format!(
        "SELECT {SERVICE_COLUMNS} FROM service_catalog WHERE facility_id=$1 AND id=$2{lock_clause}"
    ))
    .bind(facility)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(CatalogMetadataError::Missing)?;
    Ok(row.into())
}

pub async fn category_detail(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<BillingServiceCategory> {
    let mut tx = bounded_transaction(pool).await?;
    read_authority(&mut tx, &mut actor).await?;
    let result = category(&mut tx, actor.identity.facility_id, id, false).await?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn service_detail(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<BillingServiceMetadata> {
    let mut tx = bounded_transaction(pool).await?;
    read_authority(&mut tx, &mut actor).await?;
    let result = service(&mut tx, actor.identity.facility_id, id, false).await?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(result)
}

async fn find_receipt(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<Option<BillingCatalogChangeReceipt>> {
    let saved: Option<Json<BillingCatalogChangeReceipt>> = sqlx::query_scalar(
        "SELECT result FROM billing_catalog_changes
         WHERE facility_id=$1 AND actor_user_id=$2 AND client_request_id=$3",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    let saved = saved.map(|row| row.0);
    anyhow::ensure!(
        saved
            .as_ref()
            .is_none_or(|receipt| receipt.reviewed_input.client_request_id == id
                && receipt.recorded_by_user_id == actor.identity.user_id),
        "billing catalog receipt identity mismatch"
    );
    Ok(saved)
}

pub async fn own_receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<BillingCatalogChangeReceipt> {
    let mut tx = bounded_transaction(pool).await?;
    let end = write_authority(&mut tx, &mut actor).await?;
    let saved = find_receipt(&mut tx, &actor, id)
        .await?
        .ok_or(CatalogMetadataError::Missing)?;
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(saved)
}

fn valid_name(name: &str) -> bool {
    name == name.trim()
        && !name.is_empty()
        && name.chars().count() <= 100
        && !name.chars().any(char::is_control)
}

fn valid_description(description: Option<&str>) -> bool {
    description.is_none_or(|description| {
        description == description.trim()
            && !description.is_empty()
            && description.chars().count() <= 1000
            && !description
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\t')
    })
}

fn require_version(actual: i32, expected: i32) -> anyhow::Result<()> {
    if expected < 1 {
        return Err(CatalogMetadataError::InvalidInput.into());
    }
    if actual != expected {
        return Err(CatalogMetadataError::VersionChanged.into());
    }
    Ok(())
}

async fn make_category(
    tx: &mut Tx<'_>,
    facility: Uuid,
    name: &str,
    description: Option<&str>,
) -> anyhow::Result<BillingServiceCategory> {
    if !valid_name(name) || !valid_description(description) {
        return Err(CatalogMetadataError::InvalidInput.into());
    }
    Ok(sqlx::query_as::<_, CategoryRow>(&format!(
        "INSERT INTO billing_service_categories (id,facility_id,name,description,active)
         VALUES ($1,$2,$3,$4,true) RETURNING {CATEGORY_COLUMNS}"
    ))
    .bind(Uuid::new_v4())
    .bind(facility)
    .bind(name)
    .bind(description)
    .fetch_one(&mut **tx)
    .await?
    .into())
}

async fn update_category(
    tx: &mut Tx<'_>,
    facility: Uuid,
    before: &BillingServiceCategory,
    name: &str,
    description: Option<&str>,
    active: bool,
) -> anyhow::Result<BillingServiceCategory> {
    if (name != before.name && !valid_name(name))
        || (description != before.description.as_deref() && !valid_description(description))
    {
        return Err(CatalogMetadataError::InvalidInput.into());
    }
    let saved = sqlx::query_as::<_, CategoryRow>(&format!(
        "UPDATE billing_service_categories
         SET name=$3,description=$4,active=$5,version=version+1,updated_at=clock_timestamp()
         WHERE facility_id=$1 AND id=$2 RETURNING {CATEGORY_COLUMNS}"
    ))
    .bind(facility)
    .bind(before.id)
    .bind(name)
    .bind(description)
    .bind(active)
    .fetch_one(&mut **tx)
    .await
    .map_err(|error| {
        map_category_constraint(
            error,
            "billing_service_category_in_use",
            CatalogMetadataError::CategoryInUse,
        )
    })?;
    Ok(saved.into())
}

fn map_category_constraint(
    error: sqlx::Error,
    name: &str,
    mapped: CatalogMetadataError,
) -> anyhow::Error {
    if error
        .as_database_error()
        .and_then(|error| error.constraint())
        == Some(name)
    {
        mapped.into()
    } else {
        error.into()
    }
}

async fn correct_service(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
    expected_version: i32,
    name: &str,
    description: Option<&str>,
    selection: &BillingCatalogCategorySelection,
) -> anyhow::Result<(BillingServiceMetadata, bool)> {
    // Acquire the shared rebuild fence before locking the source row used by its projection.
    crate::search::retain_billing_catalog_projection(tx, facility).await?;
    let observed = service(tx, facility, id, false).await?;
    require_version(observed.version, expected_version)?;
    let category_id = match selection {
        BillingCatalogCategorySelection::Retain => observed.category_id,
        BillingCatalogCategorySelection::Clear => None,
        BillingCatalogCategorySelection::Assign {
            id,
            expected_version,
        } => {
            let version: Option<i32> = sqlx::query_scalar(
                "SELECT version FROM billing_service_categories
                 WHERE facility_id=$1 AND id=$2 AND active FOR SHARE",
            )
            .bind(facility)
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?;
            require_version(
                version.ok_or(CatalogMetadataError::CategoryUnavailable)?,
                *expected_version,
            )?;
            Some(*id)
        }
    };
    let before = service(tx, facility, id, true).await?;
    require_version(before.version, expected_version)?;
    if before.category_id != observed.category_id {
        return Err(CatalogMetadataError::VersionChanged.into());
    }
    let name_changed = before.name != name;
    let description_changed = before.description.as_deref() != description;
    if (name_changed && !valid_name(name))
        || (description_changed && !valid_description(description))
    {
        return Err(CatalogMetadataError::InvalidInput.into());
    }
    if !name_changed && !description_changed && before.category_id == category_id {
        return Ok((before, false));
    }
    let saved: BillingServiceMetadata = sqlx::query_as::<_, ServiceRow>(&format!(
        "UPDATE service_catalog
         SET name=$3,description=$4,category_id=$5,catalog_version=catalog_version+1,
             catalog_updated_at=clock_timestamp()
         WHERE facility_id=$1 AND id=$2 RETURNING {SERVICE_COLUMNS}"
    ))
    .bind(facility)
    .bind(id)
    .bind(name)
    .bind(description)
    .bind(category_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|error| {
        map_category_constraint(
            error,
            "billing_service_category_unavailable",
            CatalogMetadataError::CategoryUnavailable,
        )
    })?
    .into();
    if name_changed {
        crate::search::update_billing_service_document(tx, facility, id).await?;
    }
    Ok((saved, true))
}

async fn apply(
    tx: &mut Tx<'_>,
    facility: Uuid,
    input: &BillingCatalogChange,
) -> anyhow::Result<(BillingCatalogChangeResult, bool, &'static str, Uuid, i32)> {
    let (category, changed, action) = match input {
        BillingCatalogChange::CreateCategory { name, description } => (
            make_category(tx, facility, name, description.as_deref()).await?,
            true,
            "billing.catalog.category_created",
        ),
        BillingCatalogChange::EditCategory {
            id,
            expected_version,
            name,
            description,
        } => {
            let before = category(tx, facility, *id, true).await?;
            require_version(before.version, *expected_version)?;
            let changed = before.name != *name || before.description != *description;
            let saved = if changed {
                update_category(
                    tx,
                    facility,
                    &before,
                    name,
                    description.as_deref(),
                    before.active,
                )
                .await?
            } else {
                before
            };
            (saved, changed, "billing.catalog.category_edited")
        }
        BillingCatalogChange::SetCategoryAvailability {
            id,
            expected_version,
            active,
        } => {
            let before = category(tx, facility, *id, true).await?;
            require_version(before.version, *expected_version)?;
            let changed = before.active != *active;
            let saved = if changed {
                update_category(
                    tx,
                    facility,
                    &before,
                    &before.name,
                    before.description.as_deref(),
                    *active,
                )
                .await?
            } else {
                before
            };
            (saved, changed, "billing.catalog.category_availability")
        }
        BillingCatalogChange::CorrectService {
            id,
            expected_version,
            name,
            description,
            category,
        } => {
            let (service, changed) = correct_service(
                tx,
                facility,
                *id,
                *expected_version,
                name,
                description.as_deref(),
                category,
            )
            .await?;
            let (id, version) = (service.id, service.version);
            return Ok((
                BillingCatalogChangeResult::Service { service },
                changed,
                "billing.catalog.service_corrected",
                id,
                version,
            ));
        }
    };
    let (id, version) = (category.id, category.version);
    Ok((
        BillingCatalogChangeResult::Category { category },
        changed,
        action,
        id,
        version,
    ))
}

pub async fn publish(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    input: BillingCatalogChangeRequest,
) -> anyhow::Result<BillingCatalogChangeReceipt> {
    if input.client_request_id.is_nil() {
        return Err(CatalogMetadataError::InvalidInput.into());
    }
    let mut tx = bounded_transaction(pool).await?;
    let end = write_authority(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let request = input.client_request_id;
    let acquired: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(hashtextextended(
            'billing.catalog.metadata:' || $1::uuid::text || ':' || $2::uuid::text || ':' || $3::uuid::text, 0))",
    )
    .bind(facility).bind(user).bind(request).fetch_one(&mut *tx).await?;
    if !acquired {
        return Err(CatalogMetadataError::RequestBusy.into());
    }
    if let Some(saved) = find_receipt(&mut tx, &actor, request).await? {
        if saved.reviewed_input != input {
            return Err(CatalogMetadataError::RequestConflict.into());
        }
        assurance::check_privileged_deadline_tx(&mut tx, end).await?;
        tx.commit().await?;
        return Ok(saved);
    }
    let (result, changed, event_type, resource_id, version) =
        apply(&mut tx, facility, &input.change).await?;
    let recorded_at = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let response = BillingCatalogChangeReceipt {
        recorded_by_user_id: user,
        reviewed_input: input,
        result,
        changed,
        recorded_at,
    };
    sqlx::query(
        "INSERT INTO billing_catalog_changes (facility_id,actor_user_id,client_request_id,result)
         VALUES ($1,$2,$3,$4)",
    )
    .bind(facility)
    .bind(user)
    .bind(request)
    .bind(Json(&response))
    .execute(&mut *tx)
    .await?;
    crate::admin::insert_audit_event_tx(
        &mut tx,
        crate::admin::NewAuditEvent {
            facility_id: facility,
            actor_user_id: Some(user),
            request_id: Some(actor.identity.request_id),
            event_type: event_type.to_owned(),
            resource_type: "billing_catalog".to_owned(),
            resource_id: Some(resource_id),
            metadata: serde_json::json!({"version": version, "changed": changed}),
        },
    )
    .await?;
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(response)
}
