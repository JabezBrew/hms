use chrono::{DateTime, Utc};
use hms_domain::laboratory::{
    LabOrderListItem, LabOrderStatus, LabOrderTestItem, LabOrderedDefinition, LabPanelListItem,
    LabPriority, LabResultListItem, LabResultStatus, LabTestCatalogItem, SpecimenListItem,
    SpecimenStatus,
};
use sqlx::types::Json;
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::care::lifecycle::{self, CareActor};
use crate::codec;
use crate::PgPool;

pub(crate) mod catalog_source;
mod eligibility;
mod governed;
pub(crate) mod ordered_definition;
mod specimen_rejection;
mod verification;
pub use governed::{
    create_order_authorized, create_order_with_notes_authorized, get_order_detail_authorized,
    get_panel_authorized, get_test_catalog_item_authorized, list_panels_page_authorized,
    list_test_catalog_page_authorized,
};
pub use specimen_rejection::{reject_specimen_authorized, SpecimenRejectionError};
pub use verification::{SelfVerificationDenied, VerificationTargetUnavailable};

#[derive(Clone, Debug)]
pub struct LabCursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Clone, Debug)]
pub struct OrderContext {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
}

#[derive(Clone, Debug)]
pub struct SpecimenContext {
    pub id: Uuid,
    pub order_id: Uuid,
    pub patient_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct ResultContext {
    pub id: Uuid,
    pub order_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
}

#[derive(Clone, Debug)]
pub struct NewLabOrder {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub test_ids: Vec<Uuid>,
    pub panel_ids: Vec<Uuid>,
    pub priority: LabPriority,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewSpecimen {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub order_id: Uuid,
    pub patient_id: Uuid,
    pub specimen_type: String,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewLabResult {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub specimen_id: Uuid,
    pub order_id: Uuid,
    pub patient_id: Uuid,
    pub test_id: Uuid,
    pub value: String,
    pub unit: Option<String>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug, Default)]
pub struct LabCatalogFilters {
    pub search: Option<String>,
    pub category: Option<String>,
    pub is_active: Option<bool>,
    pub is_system_default: Option<bool>,
    pub is_facility_modified: Option<bool>,
}

#[derive(Clone, Debug, Default)]
pub struct LabOrderListFilters {
    pub status: Option<LabOrderStatus>,
    pub search: Option<String>,
    pub priority: Option<LabPriority>,
    pub ordering_provider: Option<Uuid>,
    pub ordered_by_user_id: Option<Uuid>,
}

/// Decode a row from the captured order-list statement using the normal SQLx projection.
#[cfg(feature = "lab-orders-trial")]
pub fn trial_order_from_row(row: &sqlx::postgres::PgRow) -> anyhow::Result<LabOrderListItem> {
    order_from_row(OrderRow::from_row(row)?)
}

#[derive(Clone, Debug, Default)]
pub struct LabResultListFilters {
    pub status: Option<LabResultStatus>,
    pub is_verified: Option<bool>,
    pub search: Option<String>,
    pub critical_only: bool,
}

#[derive(Clone, Debug, FromRow)]
struct TestRow {
    id: Uuid,
    code: String,
    name: String,
    category: Option<String>,
    specimen_type: String,
    result_unit: Option<String>,
    is_active: bool,
    is_system_default: bool,
    is_facility_modified: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct PanelRow {
    id: Uuid,
    code: String,
    name: String,
    is_active: bool,
    is_system_default: bool,
    is_facility_modified: bool,
    test_count: i64,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct OrderRow {
    order_verification_eligibility: String,
    id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
    patient_code: String,
    priority: String,
    status: String,
    ordered_at: DateTime<Utc>,
    test_count: i64,
    order_tests: Json<Vec<LabOrderTestItem>>,
    specimens: Json<Vec<SpecimenListItem>>,
}

#[derive(Clone, Debug, FromRow)]
struct SpecimenRow {
    id: Uuid,
    order_id: Uuid,
    patient_id: Uuid,
    patient_code: String,
    specimen_type: String,
    status: String,
    collected_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ResultRow {
    ordered_definition: Json<LabOrderedDefinition>,
    verification_eligibility: String,
    order_verification_eligibility: String,
    id: Uuid,
    order_id: Uuid,
    specimen_id: Uuid,
    patient_id: Uuid,
    patient_code: String,
    test_id: Uuid,
    test_name: String,
    value: String,
    unit: Option<String>,
    status: String,
    is_critical: bool,
    entered_at: DateTime<Utc>,
    verified_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, FromRow)]
struct ContextRow {
    id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
}

#[derive(Clone, Debug, FromRow)]
struct SpecimenContextRow {
    id: Uuid,
    order_id: Uuid,
    patient_id: Uuid,
}

#[derive(Clone, Debug, FromRow)]
struct ResultContextRow {
    id: Uuid,
    order_id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
}

pub async fn list_test_catalog(
    pool: &PgPool,
    facility_id: Uuid,
) -> anyhow::Result<Vec<LabTestCatalogItem>> {
    list_test_catalog_page(
        pool,
        facility_id,
        None,
        100,
        LabCatalogFilters {
            is_active: Some(true),
            ..LabCatalogFilters::default()
        },
    )
    .await
}

pub async fn list_test_catalog_page(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabCatalogFilters,
) -> anyhow::Result<Vec<LabTestCatalogItem>> {
    let mut query = QueryBuilder::new(
        r#"
        SELECT id,
               code,
               name,
               category,
               specimen_type,
               result_unit,
               is_active,
               is_system_default,
               is_facility_modified,
               created_at
        FROM lab_tests
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);
    push_catalog_filters(&mut query, "lab_tests", &filters, true);
    apply_cursor(&mut query, "created_at", "id", cursor);
    query.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    query.push_bind(limit);
    let rows = query.build_query_as::<TestRow>().fetch_all(pool).await?;
    Ok(rows.into_iter().map(test_from_row).collect())
}

pub async fn get_test_catalog_item(
    pool: &PgPool,
    facility_id: Uuid,
    test_id: Uuid,
) -> anyhow::Result<Option<LabTestCatalogItem>> {
    let row = sqlx::query_as::<_, TestRow>(
        r#"
        SELECT id,
               code,
               name,
               category,
               specimen_type,
               result_unit,
               is_active,
               is_system_default,
               is_facility_modified,
               created_at
        FROM lab_tests
        WHERE facility_id = $1 AND id = $2 AND is_active = TRUE
        "#,
    )
    .bind(facility_id)
    .bind(test_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(test_from_row))
}

pub async fn list_panels(
    pool: &PgPool,
    facility_id: Uuid,
) -> anyhow::Result<Vec<LabPanelListItem>> {
    list_panels_page(
        pool,
        facility_id,
        None,
        100,
        LabCatalogFilters {
            is_active: Some(true),
            ..LabCatalogFilters::default()
        },
    )
    .await
}

pub async fn list_panels_page(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabCatalogFilters,
) -> anyhow::Result<Vec<LabPanelListItem>> {
    let mut query = QueryBuilder::new(
        r#"
        SELECT lab_panels.id,
               lab_panels.code,
               lab_panels.name,
               lab_panels.is_active,
               lab_panels.is_system_default,
               lab_panels.is_facility_modified,
               COUNT(lab_panel_tests.test_id)::bigint AS test_count,
               lab_panels.created_at
        FROM lab_panels
        LEFT JOIN lab_panel_tests ON lab_panel_tests.panel_id = lab_panels.id
        WHERE lab_panels.facility_id =
        "#,
    );
    query.push_bind(facility_id);
    push_catalog_filters(&mut query, "lab_panels", &filters, false);
    apply_cursor(&mut query, "lab_panels.created_at", "lab_panels.id", cursor);
    query.push(
        r#"
        GROUP BY lab_panels.id,
                 lab_panels.code,
                 lab_panels.name,
                 lab_panels.is_active,
                 lab_panels.is_system_default,
                 lab_panels.is_facility_modified,
                 lab_panels.created_at
        ORDER BY lab_panels.created_at DESC, lab_panels.id DESC
        LIMIT
        "#,
    );
    query.push_bind(limit);
    let rows = query.build_query_as::<PanelRow>().fetch_all(pool).await?;
    Ok(rows.into_iter().map(panel_from_row).collect())
}

pub async fn get_panel_by_id(
    pool: &PgPool,
    facility_id: Uuid,
    panel_id: Uuid,
) -> anyhow::Result<Option<LabPanelListItem>> {
    let row = sqlx::query_as::<_, PanelRow>(
        r#"
        SELECT lab_panels.id,
               lab_panels.code,
               lab_panels.name,
               lab_panels.is_active,
               lab_panels.is_system_default,
               lab_panels.is_facility_modified,
               COUNT(lab_panel_tests.test_id)::bigint AS test_count,
               lab_panels.created_at
        FROM lab_panels
        LEFT JOIN lab_panel_tests ON lab_panel_tests.panel_id = lab_panels.id
        WHERE lab_panels.facility_id = $1
          AND lab_panels.id = $2
          AND lab_panels.is_active = TRUE
        GROUP BY lab_panels.id,
                 lab_panels.code,
                 lab_panels.name,
                 lab_panels.is_active,
                 lab_panels.is_system_default,
                 lab_panels.is_facility_modified,
                 lab_panels.created_at
        "#,
    )
    .bind(facility_id)
    .bind(panel_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(panel_from_row))
}

pub async fn list_orders(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabOrderListFilters,
) -> anyhow::Result<Vec<LabOrderListItem>> {
    list_orders_inner(pool, facility_id, cursor, limit, filters, None).await
}

pub async fn list_orders_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabOrderListFilters,
    viewer: Uuid,
) -> anyhow::Result<Vec<LabOrderListItem>> {
    list_orders_inner(pool, facility_id, cursor, limit, filters, Some(viewer)).await
}

async fn list_orders_inner(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabOrderListFilters,
    viewer: Option<Uuid>,
) -> anyhow::Result<Vec<LabOrderListItem>> {
    let mut query = order_query(viewer);
    query.push(" WHERE lab_orders.facility_id = ");
    query.push_bind(facility_id);
    if let Some(status) = filters.status {
        query.push(" AND lab_orders.status = ");
        query.push_bind(codec::encode(status)?);
    }
    if let Some(priority) = filters.priority {
        query.push(" AND lab_orders.priority = ");
        query.push_bind(codec::encode(priority)?);
    }
    if let Some(ordering_provider) = filters.ordering_provider {
        query.push(" AND lab_orders.ordered_by_user_id = ");
        query.push_bind(ordering_provider);
    }
    if let Some(ordered_by_user_id) = filters.ordered_by_user_id {
        query.push(" AND lab_orders.ordered_by_user_id = ");
        query.push_bind(ordered_by_user_id);
    }
    if let Some(search) = normalized_search(filters.search.as_deref()) {
        if let Some(pattern) = like_contains_pattern(Some(search)) {
            push_order_search_filter(&mut query, search, pattern);
        }
    }
    apply_cursor(&mut query, "lab_orders.ordered_at", "lab_orders.id", cursor);
    query.push(" ORDER BY lab_orders.ordered_at DESC, lab_orders.id DESC LIMIT ");
    query.push_bind(limit);
    eligibility::finish_orders(&mut query);
    let rows = hms_observability::observe_db_query(
        "laboratory.orders.page",
        query.build_query_as::<OrderRow>().fetch_all(pool),
    )
    .await?;
    rows.into_iter().map(order_from_row).collect()
}

pub async fn create_order(pool: &PgPool, order: NewLabOrder) -> anyhow::Result<LabOrderListItem> {
    let mut transaction = pool.begin().await?;
    crate::laboratory_catalog::budget(&mut transaction).await?;
    let result = insert_order_tx(&mut transaction, order, None).await?;
    transaction.commit().await?;
    Ok(result)
}

async fn insert_order_tx(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    order: NewLabOrder,
    clinical_notes: Option<&str>,
) -> anyhow::Result<LabOrderListItem> {
    let sources = catalog_source::select(
        transaction,
        order.facility_id,
        &order.test_ids,
        &order.panel_ids,
    )
    .await?;
    let tests: Vec<Uuid> = sources.tests.iter().map(|source| source.id).collect();
    let panels: Vec<Uuid> = sources.panels.iter().map(|source| source.id).collect();
    hms_observability::observe_db_query("laboratory.order.insert", sqlx::query(
        "INSERT INTO lab_orders(id,facility_id,patient_id,encounter_id,visit_id,priority,status,ordered_by_user_id,clinical_notes,selected_panels) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)")
        .bind(order.id).bind(order.facility_id).bind(order.patient_id).bind(order.encounter_id).bind(order.visit_id)
        .bind(codec::encode(order.priority)?).bind(codec::encode(LabOrderStatus::Ordered)?).bind(order.actor_user_id).bind(clinical_notes).bind(Json(&panels))
        .execute(&mut **transaction)).await?;
    hms_observability::observe_db_query(
        "laboratory.order.links",
        sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) SELECT $1,unnest($2::uuid[])")
            .bind(order.id)
            .bind(tests)
            .execute(&mut **transaction),
    )
    .await?;
    if !panels.is_empty() {
        validate_order_panel_bindings_tx(transaction).await?;
    }
    fetch_order_by_id(
        &mut **transaction,
        order.facility_id,
        order.id,
        Some(order.actor_user_id),
    )
    .await?
    .ok_or_else(|| anyhow::anyhow!("Created laboratory order could not be loaded."))
}

/// Run deferred integrity validation before the caller's final authority check.
/// The governed lab and Ward Round commands publish at most one order per transaction.
pub(crate) async fn validate_order_panel_bindings_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
) -> anyhow::Result<()> {
    sqlx::query("SET CONSTRAINTS laboratory_order_selected_panels_require_bindings IMMEDIATE")
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn get_order_by_id(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    fetch_order_by_id(pool, facility_id, order_id, None).await
}

pub async fn get_order_by_id_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    viewer: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    fetch_order_by_id(pool, facility_id, order_id, Some(viewer)).await
}

pub async fn get_order_context(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<OrderContext>> {
    Ok(sqlx::query_as::<_, ContextRow>(
        "SELECT id, patient_id, encounter_id, visit_id FROM lab_orders WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility_id)
    .bind(order_id)
    .fetch_optional(pool)
    .await?
    .map(|row| OrderContext {
        id: row.id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        visit_id: row.visit_id,
    }))
}

pub async fn submit_order(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    transition_order_status(
        pool,
        facility_id,
        order_id,
        LabOrderStatus::Ordered,
        &[LabOrderStatus::Ordered],
        None,
    )
    .await
}

pub async fn submit_order_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    viewer: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    transition_order_status(
        pool,
        facility_id,
        order_id,
        LabOrderStatus::Ordered,
        &[LabOrderStatus::Ordered],
        Some(viewer),
    )
    .await
}

pub async fn collect_order(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    transition_order_status(
        pool,
        facility_id,
        order_id,
        LabOrderStatus::SpecimenCollected,
        &[LabOrderStatus::Ordered, LabOrderStatus::SpecimenCollected],
        None,
    )
    .await
}

pub async fn collect_order_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    viewer: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    transition_order_status(
        pool,
        facility_id,
        order_id,
        LabOrderStatus::SpecimenCollected,
        &[LabOrderStatus::Ordered, LabOrderStatus::SpecimenCollected],
        Some(viewer),
    )
    .await
}

pub async fn start_order_processing(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    transition_order_status(
        pool,
        facility_id,
        order_id,
        LabOrderStatus::ResultEntered,
        &[
            LabOrderStatus::SpecimenCollected,
            LabOrderStatus::ResultEntered,
        ],
        None,
    )
    .await
}

pub async fn start_order_processing_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    viewer: Uuid,
) -> anyhow::Result<Option<LabOrderListItem>> {
    transition_order_status(
        pool,
        facility_id,
        order_id,
        LabOrderStatus::ResultEntered,
        &[
            LabOrderStatus::SpecimenCollected,
            LabOrderStatus::ResultEntered,
        ],
        Some(viewer),
    )
    .await
}

pub async fn cancel_order(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    actor_user_id: Uuid,
    cancellation_reason: Option<String>,
) -> anyhow::Result<Option<LabOrderListItem>> {
    let mut transaction = pool.begin().await?;
    let current_status = lock_order_status(&mut transaction, facility_id, order_id).await?;
    let Some(current_status) = current_status else {
        return Ok(None);
    };
    if !matches!(
        current_status,
        LabOrderStatus::Ordered
            | LabOrderStatus::SpecimenCollected
            | LabOrderStatus::ResultEntered
            | LabOrderStatus::Cancelled
    ) {
        anyhow::bail!("lab order cannot be cancelled from its current status");
    }

    sqlx::query(
        r#"
        UPDATE lab_orders
        SET status = $1,
            cancellation_reason = COALESCE($2, cancellation_reason),
            cancelled_by_user_id = COALESCE(cancelled_by_user_id, $3),
            cancelled_at = COALESCE(cancelled_at, now()),
            updated_at = now()
        WHERE facility_id = $4 AND id = $5
        "#,
    )
    .bind(codec::encode(LabOrderStatus::Cancelled)?)
    .bind(cancellation_reason)
    .bind(actor_user_id)
    .bind(facility_id)
    .bind(order_id)
    .execute(&mut *transaction)
    .await?;

    let order = fetch_order_by_id(
        &mut *transaction,
        facility_id,
        order_id,
        Some(actor_user_id),
    )
    .await?;
    transaction.commit().await?;
    Ok(order)
}

pub async fn list_specimens(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
) -> anyhow::Result<Vec<SpecimenListItem>> {
    let mut query = specimen_query();
    query.push(" WHERE lab_specimens.facility_id = ");
    query.push_bind(facility_id);
    apply_cursor(
        &mut query,
        "lab_specimens.collected_at",
        "lab_specimens.id",
        cursor,
    );
    query.push(
        r#"
        ORDER BY lab_specimens.collected_at DESC, lab_specimens.id DESC
        LIMIT
        "#,
    );
    query.push_bind(limit);
    let rows = hms_observability::observe_db_query(
        "laboratory.specimens.page",
        query.build_query_as::<SpecimenRow>().fetch_all(pool),
    )
    .await?;
    rows.into_iter().map(specimen_from_row).collect()
}

pub async fn create_specimen(
    pool: &PgPool,
    specimen: NewSpecimen,
) -> anyhow::Result<SpecimenListItem> {
    let mut transaction = pool.begin().await?;
    let (patient_id, _) =
        lock_order_patient(&mut transaction, specimen.facility_id, specimen.order_id).await?;
    anyhow::ensure!(
        specimen.patient_id == patient_id,
        "laboratory specimen does not belong to the order patient"
    );
    sqlx::query(
        r#"
        INSERT INTO lab_specimens (
            id, facility_id, order_id, patient_id, specimen_type, status, collected_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(specimen.id)
    .bind(specimen.facility_id)
    .bind(specimen.order_id)
    .bind(specimen.patient_id)
    .bind(&specimen.specimen_type)
    .bind(codec::encode(SpecimenStatus::Collected)?)
    .bind(specimen.actor_user_id)
    .execute(&mut *transaction)
    .await?;

    let updated = sqlx::query(
        r#"
        UPDATE lab_orders
        SET status = CASE WHEN status = $4 THEN $1 ELSE status END,
            updated_at = now()
        WHERE facility_id = $2 AND id = $3 AND patient_id = $5
        "#,
    )
    .bind(codec::encode(LabOrderStatus::SpecimenCollected)?)
    .bind(specimen.facility_id)
    .bind(specimen.order_id)
    .bind(codec::encode(LabOrderStatus::Ordered)?)
    .bind(patient_id)
    .execute(&mut *transaction)
    .await?;
    anyhow::ensure!(
        updated.rows_affected() == 1,
        "lab order is no longer available for specimens"
    );

    let stored = fetch_specimen_by_id(&mut *transaction, specimen.facility_id, specimen.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("created specimen was not found"))?;
    transaction.commit().await?;
    Ok(stored)
}

pub async fn get_specimen_by_id(
    pool: &PgPool,
    facility_id: Uuid,
    specimen_id: Uuid,
) -> anyhow::Result<Option<SpecimenListItem>> {
    fetch_specimen_by_id(pool, facility_id, specimen_id).await
}

pub async fn get_specimen_context(
    pool: &PgPool,
    facility_id: Uuid,
    specimen_id: Uuid,
) -> anyhow::Result<Option<SpecimenContext>> {
    Ok(sqlx::query_as::<_, SpecimenContextRow>(
        r#"
        SELECT lab_specimens.id, lab_specimens.order_id, lab_specimens.patient_id
        FROM lab_specimens
        JOIN lab_orders ON lab_orders.id = lab_specimens.order_id
            AND lab_orders.facility_id = lab_specimens.facility_id
            AND lab_orders.patient_id = lab_specimens.patient_id
        WHERE lab_specimens.facility_id = $1 AND lab_specimens.id = $2
        "#,
    )
    .bind(facility_id)
    .bind(specimen_id)
    .fetch_optional(pool)
    .await?
    .map(|row| SpecimenContext {
        id: row.id,
        order_id: row.order_id,
        patient_id: row.patient_id,
    }))
}

pub async fn receive_specimen_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    context: SpecimenContext,
) -> anyhow::Result<Option<SpecimenListItem>> {
    let facility = actor.identity.facility_id;
    let mut tx = governed::begin(pool, &mut actor).await?;
    lifecycle::local_patient_tx(&mut tx, facility, context.patient_id).await?;
    // Keep the parent status stable until receipt commits. Other specimen and
    // result paths can already hold either row; NOWAIT avoids a lock cycle.
    let status: Option<(String, String)> = sqlx::query_as(
        r#"
        SELECT s.status, o.status
        FROM lab_specimens s
        JOIN lab_orders o ON (o.facility_id, o.id, o.patient_id) = (s.facility_id, s.order_id, s.patient_id)
        WHERE s.facility_id = $1 AND s.id = $2 AND s.order_id = $3 AND s.patient_id = $4
        FOR SHARE OF o NOWAIT FOR NO KEY UPDATE OF s NOWAIT
        "#,
    )
    .bind(facility)
    .bind(context.id)
    .bind(context.order_id)
    .bind(context.patient_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((specimen_status, order_status)) = status else {
        return Ok(None);
    };
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    match codec::decode::<SpecimenStatus>(&specimen_status)? {
        SpecimenStatus::Collected => {
            anyhow::ensure!(
                matches!(
                    codec::decode::<LabOrderStatus>(&order_status)?,
                    LabOrderStatus::Ordered
                        | LabOrderStatus::SpecimenCollected
                        | LabOrderStatus::ResultEntered
                ),
                "specimen order cannot accept a new receipt"
            );
            sqlx::query(
                "UPDATE lab_specimens SET status='received', updated_at=clock_timestamp()
                 WHERE facility_id=$1 AND id=$2 AND order_id=$3 AND patient_id=$4",
            )
            .bind(facility)
            .bind(context.id)
            .bind(context.order_id)
            .bind(context.patient_id)
            .execute(&mut *tx)
            .await?;
        }
        SpecimenStatus::Received => {} // A retry reads the existing state, even after the order closes.
        SpecimenStatus::Rejected => anyhow::bail!("rejected specimen cannot be received"),
    }

    let specimen = fetch_specimen_by_id(&mut *tx, facility, context.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("received specimen was not found"))?;
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(Some(specimen))
}

pub async fn list_results(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabResultListFilters,
) -> anyhow::Result<Vec<LabResultListItem>> {
    list_results_inner(pool, facility_id, cursor, limit, filters, None).await
}

pub async fn list_results_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabResultListFilters,
    viewer: Uuid,
) -> anyhow::Result<Vec<LabResultListItem>> {
    list_results_inner(pool, facility_id, cursor, limit, filters, Some(viewer)).await
}

async fn list_results_inner(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabResultListFilters,
    viewer: Option<Uuid>,
) -> anyhow::Result<Vec<LabResultListItem>> {
    let mut query = result_query(viewer);
    query.push(" WHERE lab_results.facility_id = ");
    query.push_bind(facility_id);
    if let Some(status) = filters.status {
        query.push(" AND lab_results.status = ");
        query.push_bind(codec::encode(status)?);
    }
    if let Some(is_verified) = filters.is_verified {
        if is_verified {
            query.push(" AND lab_results.verified_at IS NOT NULL");
        } else {
            query.push(" AND lab_results.verified_at IS NULL");
        }
    }
    if filters.critical_only {
        query.push(" AND lab_results.is_critical = TRUE");
    }
    if let Some(search) = normalized_search(filters.search.as_deref()) {
        if let Some(pattern) = like_contains_pattern(Some(search)) {
            push_result_search_filter(&mut query, search, pattern);
        }
    }
    apply_cursor(
        &mut query,
        "lab_results.entered_at",
        "lab_results.id",
        cursor,
    );
    query.push(
        r#"
        ORDER BY lab_results.entered_at DESC, lab_results.id DESC
        LIMIT
        "#,
    );
    query.push_bind(limit);
    eligibility::finish_results(&mut query);
    let rows = hms_observability::observe_db_query(
        "laboratory.results.page",
        query.build_query_as::<ResultRow>().fetch_all(pool),
    )
    .await?;
    rows.into_iter().map(result_from_row).collect()
}

pub async fn create_result(
    pool: &PgPool,
    result: NewLabResult,
) -> anyhow::Result<LabResultListItem> {
    let mut created = create_results_inner(
        pool,
        result.facility_id,
        result.order_id,
        std::slice::from_ref(&result),
        Some(result.actor_user_id),
    )
    .await?;
    created
        .pop()
        .ok_or_else(|| anyhow::anyhow!("created lab result was not found"))
}

pub async fn create_results(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    results: Vec<NewLabResult>,
) -> anyhow::Result<Vec<LabResultListItem>> {
    create_results_inner(pool, facility_id, order_id, &results, None).await
}

pub async fn create_results_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    results: Vec<NewLabResult>,
    viewer: Uuid,
) -> anyhow::Result<Vec<LabResultListItem>> {
    create_results_inner(pool, facility_id, order_id, &results, Some(viewer)).await
}

async fn create_results_inner(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    results: &[NewLabResult],
    viewer: Option<Uuid>,
) -> anyhow::Result<Vec<LabResultListItem>> {
    anyhow::ensure!(
        !results.is_empty(),
        "bulk lab result creation requires at least one result"
    );

    let mut transaction = pool.begin().await?;
    let (patient_id, cancelled) =
        lock_order_patient(&mut transaction, facility_id, order_id).await?;
    anyhow::ensure!(!cancelled, "lab order is no longer available for results");
    let mut inserted_ids = Vec::with_capacity(results.len());
    for result in results {
        anyhow::ensure!(
            result.facility_id == facility_id
                && result.order_id == order_id
                && result.patient_id == patient_id,
            "lab result does not belong to the order"
        );
        let inserted_id = sqlx::query_scalar::<_, Uuid>(
            r#"
            INSERT INTO lab_results (
                id, facility_id, order_id, specimen_id, patient_id, test_id, value,
                unit, status, entered_by_user_id
            )
            SELECT $1, s.facility_id, s.order_id, s.id, s.patient_id, t.test_id,
                   $7, $8, $9, $10
            FROM lab_specimens s
            JOIN lab_order_tests t ON t.order_id = s.order_id AND t.test_id = $6
            WHERE s.facility_id = $2 AND s.order_id = $3 AND s.id = $4 AND s.patient_id = $5
              AND s.status <> 'rejected'
            FOR SHARE OF s
            RETURNING id
            "#,
        )
        .bind(result.id)
        .bind(facility_id)
        .bind(order_id)
        .bind(result.specimen_id)
        .bind(patient_id)
        .bind(result.test_id)
        .bind(&result.value)
        .bind(&result.unit)
        .bind(codec::encode(LabResultStatus::Entered)?)
        .bind(result.actor_user_id)
        .fetch_optional(&mut *transaction)
        .await?
        .ok_or_else(|| {
            anyhow::anyhow!("lab result specimen or test does not belong to the order")
        })?;
        inserted_ids.push(inserted_id);
    }

    // This write serializes with cancellation and verification without blocking
    // a verifier on our unpublished children while we retain FK KEY SHARE.
    let updated = sqlx::query(
        r#"
        UPDATE lab_orders
        SET status = $1, updated_at = now()
        WHERE facility_id = $2 AND id = $3 AND patient_id = $4 AND status <> 'cancelled'
        "#,
    )
    .bind(codec::encode(LabOrderStatus::ResultEntered)?)
    .bind(facility_id)
    .bind(order_id)
    .bind(patient_id)
    .execute(&mut *transaction)
    .await?;
    anyhow::ensure!(
        updated.rows_affected() == 1,
        "lab order is no longer available for results"
    );

    let created =
        fetch_results_by_ids(&mut *transaction, facility_id, &inserted_ids, viewer).await?;
    transaction.commit().await?;
    Ok(created)
}

pub async fn get_result_by_id(
    pool: &PgPool,
    facility_id: Uuid,
    result_id: Uuid,
) -> anyhow::Result<Option<LabResultListItem>> {
    fetch_result_by_id(pool, facility_id, result_id, None).await
}

pub async fn get_result_by_id_for_viewer(
    pool: &PgPool,
    facility_id: Uuid,
    result_id: Uuid,
    viewer: Uuid,
) -> anyhow::Result<Option<LabResultListItem>> {
    fetch_result_by_id(pool, facility_id, result_id, Some(viewer)).await
}

pub async fn get_result_context(
    pool: &PgPool,
    facility_id: Uuid,
    result_id: Uuid,
) -> anyhow::Result<Option<ResultContext>> {
    Ok(sqlx::query_as::<_, ResultContextRow>(
        r#"
        SELECT lab_results.id,
               lab_results.order_id,
               lab_results.patient_id,
               lab_orders.encounter_id,
               lab_orders.visit_id
        FROM lab_results
        JOIN lab_orders
          ON lab_orders.facility_id = lab_results.facility_id
         AND lab_orders.id = lab_results.order_id
         AND lab_orders.patient_id = lab_results.patient_id
        WHERE lab_results.facility_id = $1
          AND lab_results.id = $2
        "#,
    )
    .bind(facility_id)
    .bind(result_id)
    .fetch_optional(pool)
    .await?
    .map(|row| ResultContext {
        id: row.id,
        order_id: row.order_id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        visit_id: row.visit_id,
    }))
}

pub async fn verify_result(
    pool: &PgPool,
    facility_id: Uuid,
    result_id: Uuid,
    actor_user_id: Uuid,
) -> anyhow::Result<Option<LabResultListItem>> {
    verify_result_inner(pool, facility_id, result_id, actor_user_id, None).await
}

pub async fn verify_result_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    result_id: Uuid,
    actor_user_id: Uuid,
    authorization: crate::auth::assurance::BusinessFactorActor,
) -> anyhow::Result<Option<LabResultListItem>> {
    verify_result_inner(
        pool,
        facility_id,
        result_id,
        actor_user_id,
        Some(authorization),
    )
    .await
}

async fn verify_result_inner(
    pool: &PgPool,
    facility_id: Uuid,
    result_id: Uuid,
    actor_user_id: Uuid,
    authorization: Option<crate::auth::assurance::BusinessFactorActor>,
) -> anyhow::Result<Option<LabResultListItem>> {
    let mut transaction = pool.begin().await?;
    let privileged_deadline = if let Some(mut actor) = authorization {
        Some(
            crate::auth::assurance::require_family_business_tx(
                &mut transaction,
                &mut actor,
                facility_id,
                actor_user_id,
                hms_domain::deployment::PermissionCode::LaboratoryResultVerify,
                hms_domain::deployment::FeatureKey::Laboratory,
            )
            .await?,
        )
    } else {
        None
    };
    let order_ids = verification::verify_selected_tx(
        &mut transaction,
        facility_id,
        None,
        &[result_id],
        actor_user_id,
    )
    .await?;

    if !order_ids.is_empty() {
        sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,metadata) VALUES(gen_random_uuid(),$1,$2,'laboratory.result.verified','lab_result',$3,'{}'::jsonb)")
        .bind(facility_id).bind(actor_user_id).bind(result_id).execute(&mut *transaction).await?;
    }
    let result = fetch_result_by_id(
        &mut *transaction,
        facility_id,
        result_id,
        Some(actor_user_id),
    )
    .await?;
    if let Some(end) = privileged_deadline {
        crate::auth::assurance::check_privileged_deadline_tx(&mut transaction, end).await?;
    }
    transaction.commit().await?;
    Ok(result)
}

pub async fn verify_results(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Option<Uuid>,
    result_ids: &[Uuid],
    actor_user_id: Uuid,
) -> anyhow::Result<i64> {
    verify_results_inner(pool, facility_id, order_id, result_ids, actor_user_id, None).await
}

pub async fn verify_results_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Option<Uuid>,
    result_ids: &[Uuid],
    actor_user_id: Uuid,
    authorization: crate::auth::assurance::BusinessFactorActor,
) -> anyhow::Result<i64> {
    verify_results_inner(
        pool,
        facility_id,
        order_id,
        result_ids,
        actor_user_id,
        Some(authorization),
    )
    .await
}

async fn verify_results_inner(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Option<Uuid>,
    result_ids: &[Uuid],
    actor_user_id: Uuid,
    authorization: Option<crate::auth::assurance::BusinessFactorActor>,
) -> anyhow::Result<i64> {
    if order_id.is_none() && result_ids.is_empty() {
        anyhow::bail!("bulk verification requires an order id or result ids");
    }

    let mut transaction = pool.begin().await?;
    let privileged_deadline = if let Some(mut actor) = authorization {
        Some(
            crate::auth::assurance::require_family_business_tx(
                &mut transaction,
                &mut actor,
                facility_id,
                actor_user_id,
                hms_domain::deployment::PermissionCode::LaboratoryResultVerify,
                hms_domain::deployment::FeatureKey::Laboratory,
            )
            .await?,
        )
    } else {
        None
    };
    let order_ids = verification::verify_selected_tx(
        &mut transaction,
        facility_id,
        order_id,
        result_ids,
        actor_user_id,
    )
    .await?;

    if !order_ids.is_empty() {
        sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,metadata) VALUES(gen_random_uuid(),$1,$2,'laboratory.results.verified','lab_result',jsonb_build_object('count',$3::bigint))")
            .bind(facility_id).bind(actor_user_id).bind(order_ids.len() as i64).execute(&mut *transaction).await?;
    }
    if let Some(end) = privileged_deadline {
        crate::auth::assurance::check_privileged_deadline_tx(&mut transaction, end).await?;
    }
    transaction.commit().await?;
    Ok(order_ids.len() as i64)
}

async fn lock_order_status(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<LabOrderStatus>> {
    sqlx::query_scalar::<_, String>(
        "SELECT status FROM lab_orders WHERE facility_id = $1 AND id = $2 FOR NO KEY UPDATE",
    )
    .bind(facility_id)
    .bind(order_id)
    .fetch_optional(&mut **transaction)
    .await?
    .map(|status| codec::decode::<LabOrderStatus>(&status))
    .transpose()
}

async fn lock_order_patient(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<(Uuid, bool)> {
    // Keep the parent identity before child publication. The final guarded
    // parent update rechecks mutable ownership and cancellation under its lock.
    sqlx::query_as(
        "SELECT o.patient_id,o.status='cancelled' FROM lab_orders o JOIN patients p ON p.id = o.patient_id AND p.facility_id = o.facility_id \
         WHERE o.facility_id = $1 AND o.id = $2 FOR KEY SHARE OF o",
    )
    .bind(facility_id)
    .bind(order_id)
    .fetch_optional(&mut **transaction)
    .await?
    .ok_or_else(|| anyhow::anyhow!("lab order is not available"))
}

async fn transition_order_status(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
    target_status: LabOrderStatus,
    allowed_statuses: &[LabOrderStatus],
    viewer: Option<Uuid>,
) -> anyhow::Result<Option<LabOrderListItem>> {
    let mut transaction = pool.begin().await?;
    let current_status = lock_order_status(&mut transaction, facility_id, order_id).await?;
    let Some(current_status) = current_status else {
        return Ok(None);
    };
    if !allowed_statuses.contains(&current_status) {
        anyhow::bail!("lab order cannot transition from its current status");
    }

    sqlx::query(
        r#"
        UPDATE lab_orders
        SET status = $1,
            updated_at = now()
        WHERE facility_id = $2 AND id = $3
        "#,
    )
    .bind(codec::encode(target_status)?)
    .bind(facility_id)
    .bind(order_id)
    .execute(&mut *transaction)
    .await?;

    let order = fetch_order_by_id(&mut *transaction, facility_id, order_id, viewer).await?;
    transaction.commit().await?;
    Ok(order)
}

async fn fetch_order_by_id<'e, E>(
    executor: E,
    facility_id: Uuid,
    order_id: Uuid,
    viewer: Option<Uuid>,
) -> anyhow::Result<Option<LabOrderListItem>>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let mut query = order_query(viewer);
    query.push(" WHERE lab_orders.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND lab_orders.id = ");
    query.push_bind(order_id);
    eligibility::finish_orders(&mut query);
    let row = hms_observability::observe_db_query(
        "laboratory.order.detail",
        query.build_query_as::<OrderRow>().fetch_optional(executor),
    )
    .await?;
    row.map(order_from_row).transpose()
}

async fn fetch_specimen_by_id<'e, E>(
    executor: E,
    facility_id: Uuid,
    specimen_id: Uuid,
) -> anyhow::Result<Option<SpecimenListItem>>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let mut query = specimen_query();
    query.push(" WHERE lab_specimens.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND lab_specimens.id = ");
    query.push_bind(specimen_id);
    query
        .build_query_as::<SpecimenRow>()
        .fetch_optional(executor)
        .await?
        .map(specimen_from_row)
        .transpose()
}

async fn fetch_result_by_id<'e, E>(
    executor: E,
    facility_id: Uuid,
    result_id: Uuid,
    viewer: Option<Uuid>,
) -> anyhow::Result<Option<LabResultListItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = result_query(viewer);
    query.push(" WHERE lab_results.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND lab_results.id = ");
    query.push_bind(result_id);
    eligibility::finish_results(&mut query);
    let row = hms_observability::observe_db_query(
        "laboratory.result.detail",
        query.build_query_as::<ResultRow>().fetch_optional(executor),
    )
    .await?;
    row.map(result_from_row).transpose()
}

async fn fetch_results_by_ids<'e, E>(
    executor: E,
    facility: Uuid,
    ids: &[Uuid],
    viewer: Option<Uuid>,
) -> anyhow::Result<Vec<LabResultListItem>>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let mut query = result_query(viewer);
    query
        .push(" WHERE lab_results.facility_id = ")
        .push_bind(facility);
    query
        .push(" AND lab_results.id=ANY(")
        .push_bind(ids.to_vec())
        .push(")");
    eligibility::finish_results(&mut query);
    let rows = hms_observability::observe_db_query(
        "laboratory.results.batch",
        query.build_query_as::<ResultRow>().fetch_all(executor),
    )
    .await?;
    let mut by_id = std::collections::HashMap::with_capacity(rows.len());
    for row in rows {
        let result = result_from_row(row)?;
        by_id.insert(result.id, result);
    }
    ids.iter()
        .map(|id| {
            by_id
                .remove(id)
                .ok_or_else(|| anyhow::anyhow!("created lab result was not found"))
        })
        .collect()
}

fn order_query(viewer: Option<Uuid>) -> QueryBuilder<'static, Postgres> {
    static SQL: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        ordered_definition::render(
            r#"
        SELECT lab_orders.facility_id AS verification_facility_id,lab_orders.id,
               lab_orders.patient_id,
               lab_orders.encounter_id,
               lab_orders.visit_id,
               patients.patient_code,
               lab_orders.priority,
               lab_orders.status,
               lab_orders.ordered_at,
               (
                   SELECT COUNT(lab_order_tests.test_id)::bigint
                   FROM lab_order_tests
                   WHERE lab_order_tests.order_id = lab_orders.id
               ) AS test_count,
               COALESCE(
                   (
                       SELECT jsonb_agg(
                           jsonb_build_object(
                               'id', ordered_binding.test_id,
                               'test_id', ordered_binding.test_id,
                               'test', jsonb_build_object(
                                   'id', ordered_binding.test_id,
                                   'code', @definition_code@,
                                   'name', @definition_name@,
                                   'short_name', @definition_name@,
                                   'specimen_type', @definition_specimen_type@,
                                   'unit', @definition_result_unit@,
                                   'result_unit', @definition_result_unit@,
                                   'ordered_definition', @ordered_definition@
                               ),
                               'result', NULL
                           )
                           ORDER BY @definition_code@ ASC, ordered_binding.test_id ASC
                       )
                       FROM lab_order_tests ordered_binding
                       LEFT JOIN lab_tests ON lab_tests.id = ordered_binding.test_id
                           AND lab_tests.facility_id = lab_orders.facility_id
                       WHERE ordered_binding.order_id = lab_orders.id
                   ),
                   '[]'::jsonb
               ) AS order_tests,
               COALESCE(
                   (
                       SELECT jsonb_agg(
                           jsonb_build_object(
                               'id', lab_specimens.id,
                               'order_id', lab_specimens.order_id,
                               'patient_id', lab_specimens.patient_id,
                               'patient_code', patients.patient_code,
                               'specimen_type', lab_specimens.specimen_type,
                               'status', lab_specimens.status,
                               'collected_at', lab_specimens.collected_at
                           )
                           ORDER BY lab_specimens.collected_at DESC, lab_specimens.id DESC
                       )
                       FROM lab_specimens
                       WHERE lab_specimens.facility_id = lab_orders.facility_id
                         AND lab_specimens.order_id = lab_orders.id
                         AND lab_specimens.patient_id = lab_orders.patient_id
                   ),
                   '[]'::jsonb
               ) AS specimens
        FROM lab_orders
        INNER JOIN patients ON patients.id = lab_orders.patient_id AND patients.facility_id = lab_orders.facility_id
        "#,
        )
    });
    let mut query = eligibility::start(viewer);
    query.push(SQL.as_str());
    query
}

fn specimen_query() -> QueryBuilder<'static, Postgres> {
    QueryBuilder::<Postgres>::new(
        r#"
        SELECT lab_specimens.id,
               lab_specimens.order_id,
               lab_specimens.patient_id,
               patients.patient_code,
               lab_specimens.specimen_type,
               lab_specimens.status,
               lab_specimens.collected_at
        FROM lab_specimens
        INNER JOIN lab_orders ON lab_orders.id = lab_specimens.order_id
            AND lab_orders.facility_id = lab_specimens.facility_id
            AND lab_orders.patient_id = lab_specimens.patient_id
        INNER JOIN patients ON patients.id = lab_specimens.patient_id
            AND patients.facility_id = lab_specimens.facility_id
        "#,
    )
}

fn result_query(viewer: Option<Uuid>) -> QueryBuilder<'static, Postgres> {
    static SQL: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        ordered_definition::render(
            r#"
        SELECT lab_results.facility_id AS verification_facility_id,
               lab_results.entered_by_user_id AS verification_entrant,lab_results.id,
               lab_results.order_id,
               lab_results.specimen_id,
               lab_results.patient_id,
               patients.patient_code,
               lab_results.test_id,
               @definition_name@ AS test_name,
               @ordered_definition@ AS ordered_definition,
               lab_results.value,
               lab_results.unit,
               lab_results.status,
               lab_results.is_critical,
               lab_results.entered_at,
               lab_results.verified_at
        FROM lab_results
        INNER JOIN patients ON patients.id = lab_results.patient_id AND patients.facility_id = lab_results.facility_id
        LEFT JOIN lab_orders snapshot_order ON snapshot_order.id = lab_results.order_id
            AND snapshot_order.facility_id = lab_results.facility_id AND snapshot_order.patient_id = lab_results.patient_id
        LEFT JOIN lab_order_tests ordered_binding ON ordered_binding.order_id = snapshot_order.id
            AND ordered_binding.test_id = lab_results.test_id
        LEFT JOIN lab_tests ON lab_tests.id = lab_results.test_id AND lab_tests.facility_id = lab_results.facility_id
        "#,
        )
    });
    let mut query = eligibility::start(viewer);
    query.push(SQL.as_str());
    if viewer.is_some() {
        query.push(" INNER JOIN lab_orders visible_order ON visible_order.id=lab_results.order_id AND visible_order.facility_id=lab_results.facility_id AND visible_order.patient_id=lab_results.patient_id ");
    }
    query
}

fn apply_cursor(
    query: &mut QueryBuilder<'static, Postgres>,
    time_column: &'static str,
    id_column: &'static str,
    cursor: Option<LabCursor>,
) {
    if let Some(cursor) = cursor {
        query.push(" AND (");
        query.push(time_column);
        query.push(", ");
        query.push(id_column);
        query.push(") < (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
}

fn push_catalog_filters(
    query: &mut QueryBuilder<'static, Postgres>,
    table_name: &'static str,
    filters: &LabCatalogFilters,
    include_category: bool,
) {
    if let Some(is_active) = filters.is_active {
        query.push(" AND ");
        query.push(table_name);
        query.push(".is_active = ");
        query.push_bind(is_active);
    }
    if let Some(is_system_default) = filters.is_system_default {
        query.push(" AND ");
        query.push(table_name);
        query.push(".is_system_default = ");
        query.push_bind(is_system_default);
    }
    if let Some(is_facility_modified) = filters.is_facility_modified {
        query.push(" AND ");
        query.push(table_name);
        query.push(".is_facility_modified = ");
        query.push_bind(is_facility_modified);
    }
    if include_category {
        if let Some(category) = filters
            .category
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
        {
            query.push(" AND ");
            query.push(table_name);
            query.push(".category = ");
            query.push_bind(category);
        }
    }
    if let Some(pattern) = like_contains_pattern(filters.search.as_deref()) {
        query.push(" AND (");
        query.push(table_name);
        query.push(".name ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR ");
        query.push(table_name);
        query.push(".code ILIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }
}

fn push_order_search_filter(
    query: &mut QueryBuilder<'static, Postgres>,
    search: &str,
    pattern: String,
) {
    query.push(
        r#"
        AND (
            lab_orders.patient_id IN (
                SELECT search_patients.id
                FROM patients AS search_patients
                WHERE search_patients.facility_id = lab_orders.facility_id
                  AND lower(search_patients.patient_code || ' ' || search_patients.first_name || ' ' || search_patients.last_name) LIKE
        "#,
    );
    query.push_bind(pattern.to_lowercase());
    query.push(" ESCAPE '\\')");
    if let Ok(order_id) = Uuid::parse_str(search) {
        query.push(" OR lab_orders.id = ");
        query.push_bind(order_id);
    }
    query.push(ordered_definition::render(
        r#"
        OR EXISTS (
            SELECT 1
            FROM lab_order_tests ordered_binding
            LEFT JOIN lab_tests ON lab_tests.id = ordered_binding.test_id AND lab_tests.facility_id = lab_orders.facility_id
            WHERE ordered_binding.order_id = lab_orders.id
              AND (@definition_name@ ILIKE
        "#));
    query.push_bind(pattern.clone());
    query.push(ordered_definition::render(
        " ESCAPE '\\' OR @definition_code@ ILIKE ",
    ));
    query.push_bind(pattern);
    query.push(" ESCAPE '\\')))");
}

fn push_result_search_filter(
    query: &mut QueryBuilder<'static, Postgres>,
    search: &str,
    pattern: String,
) {
    query.push(
        r#"
        AND (
            lab_results.patient_id IN (
                SELECT search_patients.id
                FROM patients AS search_patients
                WHERE search_patients.facility_id = lab_results.facility_id
                  AND lower(search_patients.patient_code || ' ' || search_patients.first_name || ' ' || search_patients.last_name) LIKE
        "#,
    );
    query.push_bind(pattern.to_lowercase());
    query.push(" ESCAPE '\\')");
    query.push(ordered_definition::render(" OR @definition_name@ ILIKE "));
    query.push_bind(pattern.clone());
    query.push(ordered_definition::render(
        " ESCAPE '\\' OR @definition_code@ ILIKE ",
    ));
    query.push_bind(pattern.clone());
    query.push(" ESCAPE '\\'");
    if let Ok(order_id) = Uuid::parse_str(search) {
        query.push(" OR lab_results.order_id = ");
        query.push_bind(order_id);
    }
    query.push(")");
}

fn normalized_search(search: Option<&str>) -> Option<&str> {
    search.map(str::trim).filter(|value| !value.is_empty())
}

fn like_contains_pattern(search: Option<&str>) -> Option<String> {
    let search = normalized_search(search)?;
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

fn test_from_row(row: TestRow) -> LabTestCatalogItem {
    LabTestCatalogItem {
        id: row.id,
        code: row.code,
        name: row.name,
        category: row.category,
        specimen_type: row.specimen_type,
        result_unit: row.result_unit,
        is_active: row.is_active,
        is_system_default: row.is_system_default,
        is_facility_modified: row.is_facility_modified,
        created_at: row.created_at,
    }
}

fn panel_from_row(row: PanelRow) -> LabPanelListItem {
    LabPanelListItem {
        id: row.id,
        code: row.code,
        name: row.name,
        is_active: row.is_active,
        is_system_default: row.is_system_default,
        is_facility_modified: row.is_facility_modified,
        test_count: row.test_count,
        created_at: row.created_at,
    }
}

fn order_from_row(row: OrderRow) -> anyhow::Result<LabOrderListItem> {
    Ok(LabOrderListItem {
        order_verification_eligibility: codec::decode(&row.order_verification_eligibility)?,
        id: row.id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        visit_id: row.visit_id,
        patient_code: row.patient_code,
        priority: codec::decode(&row.priority)?,
        status: codec::decode(&row.status)?,
        ordered_at: row.ordered_at,
        test_count: row.test_count,
        order_tests: row.order_tests.0,
        specimens: row.specimens.0,
    })
}

fn specimen_from_row(row: SpecimenRow) -> anyhow::Result<SpecimenListItem> {
    Ok(SpecimenListItem {
        id: row.id,
        order_id: row.order_id,
        patient_id: row.patient_id,
        patient_code: row.patient_code,
        specimen_type: row.specimen_type,
        status: codec::decode(&row.status)?,
        collected_at: row.collected_at,
    })
}

fn result_from_row(row: ResultRow) -> anyhow::Result<LabResultListItem> {
    Ok(LabResultListItem {
        ordered_definition: row.ordered_definition.0,
        verification_eligibility: codec::decode(&row.verification_eligibility)?,
        order_verification_eligibility: codec::decode(&row.order_verification_eligibility)?,
        id: row.id,
        order_id: row.order_id,
        specimen_id: row.specimen_id,
        patient_id: row.patient_id,
        patient_code: row.patient_code,
        test_id: row.test_id,
        test_name: row.test_name,
        value: row.value,
        unit: row.unit,
        status: codec::decode(&row.status)?,
        is_critical: row.is_critical,
        entered_at: row.entered_at,
        verified_at: row.verified_at,
    })
}
