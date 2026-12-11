use chrono::{DateTime, Utc};
use hms_domain::inventory::{
    ControlledDiscrepancyCategory, ControlledMovementType, GoodsReceivedStatus,
    PurchaseOrderStatus, RequisitionStatus, StandingOrderFrequency, StandingOrderStatus,
    StockMovementType, TransferStatus,
};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

use crate::codec;

pub mod analytics;
mod catalog;
pub mod category_governance;
mod controlled_substances;
pub use controlled_substances::reconciliation as controlled_stock_reconciliation;
pub mod items;
mod pharmacy;
mod procurement;
pub mod procurement_lifecycle;
pub mod read_access;
mod standing_fulfillment;
mod standing_orders;
mod standing_scheduler;
pub mod storage_locations;
pub mod suppliers;
pub mod transfers;
pub use standing_fulfillment::{
    approve_standing_request, cancel_standing_request, issue_standing_request, StandingRequestError,
};
mod stock_control;
pub use standing_orders::{
    change_standing_template_status, create_standing_template, generate_standing_template_run,
    get_requisition_review, get_standing_template, list_standing_templates,
    next_standing_occurrence, update_standing_template, validate_standing_template,
    StandingTemplateError, TemplateActor,
};
pub use standing_scheduler::{run_standing_stock_scheduler_tick, StandingStockPoll};

pub use catalog::{
    get_item, get_location, inventory_dashboard_summary, list_categories, list_items,
    list_locations, list_suppliers,
};
pub use controlled_substances::{
    create_controlled_count, create_controlled_count_authorized, create_controlled_movement,
    create_controlled_movement_authorized, get_controlled_register_entry,
    list_controlled_discrepancies, list_controlled_register,
    list_controlled_register_discrepancies, list_controlled_register_entries,
    validate_controlled_register_balance, ControlledWriteError,
};
pub use pharmacy::{create_dispense, list_dispenses};
pub use procurement::{
    accept_grn, approve_purchase_order, create_grn, create_purchase_order, get_grn,
    get_purchase_order, inspect_grn, list_grns, list_purchase_orders, send_purchase_order,
    GrnUnexpectedStatus,
};
pub use stock_control::{
    approve_requisition, cancel_requisition, create_batch, create_requisition,
    create_standing_order, create_transfer, create_transfer_authorized, dispense_supply_request,
    enqueue_stock_check, fulfill_requisition, generate_draft_requisition_from_standing_order,
    get_requisition, get_transfer, list_batches, list_item_batches, list_item_movements,
    list_item_stock_by_location, list_movements, list_requisitions, list_standing_orders,
    list_storage_location_stock, list_transfers, reject_requisition, submit_requisition,
    transition_stock_check, StockTransferError,
};

#[derive(Clone, Debug)]
pub struct InventoryCursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Clone, Debug, Default)]
pub struct InventoryItemFilters {
    pub search: Option<String>,
    pub category_id: Option<Uuid>,
    pub location_id: Option<Uuid>,
    pub stock_status: Option<String>,
    pub supplier_id: Option<Uuid>,
    pub ordering: InventoryItemOrdering,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InventoryItemSortField {
    UpdatedAt,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InventorySortDirection {
    Asc,
    Desc,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InventoryItemOrdering {
    pub field: InventoryItemSortField,
    pub direction: InventorySortDirection,
}

impl Default for InventoryItemOrdering {
    fn default() -> Self {
        Self {
            field: InventoryItemSortField::UpdatedAt,
            direction: InventorySortDirection::Desc,
        }
    }
}

impl InventoryItemOrdering {
    pub fn parse(value: Option<&str>) -> Option<Self> {
        let value = value.map(str::trim).filter(|value| !value.is_empty())?;
        let (direction, field) = if let Some(field) = value.strip_prefix('-') {
            (InventorySortDirection::Desc, field)
        } else {
            (InventorySortDirection::Asc, value)
        };
        let field = match field {
            "updated_at" => InventoryItemSortField::UpdatedAt,
            _ => return None,
        };
        Some(Self { field, direction })
    }
}

#[derive(Clone, Debug, Default)]
pub struct ControlledRegisterFilters {
    pub search: Option<String>,
    pub location_id: Option<Uuid>,
    pub has_discrepancy: Option<bool>,
    pub audit_due: Option<bool>,
}

#[derive(Clone, Debug, Default)]
pub struct StorageLocationFilters {
    pub search: Option<String>,
    pub location_type: Option<String>,
    pub temperature_zone: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct SupplierFilters {
    pub search: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug, Default)]
pub struct StockBatchFilters {
    pub expired: Option<bool>,
    pub expiring_within_days: Option<i32>,
}

#[derive(Clone, Debug, Default)]
pub struct PurchaseOrderFilters {
    pub search: Option<String>,
    pub status: Option<PurchaseOrderStatus>,
    pub supplier: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct GoodsReceivedNoteFilters {
    pub search: Option<String>,
    pub status: Option<GoodsReceivedStatus>,
}

#[derive(Clone, Debug, Default)]
pub struct StockTransferFilters {
    pub search: Option<String>,
    pub status: Option<TransferStatus>,
    pub from_location_id: Option<Uuid>,
    pub to_location_id: Option<Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct StockRequisitionFilters {
    pub search: Option<String>,
    pub status: Option<RequisitionStatus>,
    pub priority: Option<String>,
    pub requesting_location_id: Option<Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct StandingOrderFilters {
    pub search: Option<String>,
    pub status: Option<StandingOrderStatus>,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug)]
pub struct NewStockBatch {
    pub expected_unit: String,
    pub authorization: Option<crate::clinical::prescription_courses::PrescriptionAuthorization>,
    pub id: Uuid,
    pub facility_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub batch_number: String,
    pub expires_on: Option<chrono::NaiveDate>,
    pub quantity_received: i64,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewStockTransfer {
    pub expected_unit: String,
    pub id: Uuid,
    pub facility_id: Uuid,
    pub item_id: Uuid,
    pub from_location_id: Uuid,
    pub to_location_id: Uuid,
    pub quantity: i64,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewStockRequisition {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub requesting_location_id: Uuid,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewStandingOrder {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub requesting_location_id: Uuid,
    pub frequency: StandingOrderFrequency,
    pub next_run_on: chrono::NaiveDate,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewPurchaseOrder {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub supplier_name: String,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewGoodsReceivedNote {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub purchase_order_id: Uuid,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewControlledMovement {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub movement_type: ControlledMovementType,
    pub quantity_delta: i64,
    pub witness_user_id: Option<Uuid>,
    pub actor_user_id: Uuid,
    pub request_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct NewControlledCount {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub register_entry_id: Uuid,
    pub actual_count: i64,
    pub witness_user_id: Uuid,
    pub actor_user_id: Uuid,
    pub category: ControlledDiscrepancyCategory,
    pub reason: String,
    pub request_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct NewPharmacyDispense {
    pub authorization: Option<crate::clinical::prescription_courses::PrescriptionAuthorization>,
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct SupplyDispenseLine {
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
}

async fn insert_movement(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    item_id: Uuid,
    batch_id: Option<Uuid>,
    location_id: Uuid,
    movement_type: StockMovementType,
    quantity: i64,
    balance_after: i64,
    reason: &'static str,
    actor_user_id: Uuid,
) -> anyhow::Result<()> {
    hms_observability::observe_db_query(
        "inventory.stock_movements.insert",
        sqlx::query(
            r#"
        INSERT INTO stock_movements (
            id, facility_id, item_id, batch_id, location_id, movement_type, quantity,
            balance_after, reason, created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        "#,
        )
        .bind(Uuid::new_v4())
        .bind(facility_id)
        .bind(item_id)
        .bind(batch_id)
        .bind(location_id)
        .bind(codec::encode(movement_type)?)
        .bind(quantity)
        .bind(balance_after)
        .bind(reason)
        .bind(actor_user_id)
        .execute(&mut **transaction),
    )
    .await?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GenericStockWriteError {
    ControlledItem,
    TooManySupplyLines,
}
impl std::fmt::Display for GenericStockWriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::ControlledItem => "Controlled stock requires its dedicated ledger workflow.",
            Self::TooManySupplyLines => "Supply issue supports at most 100 lines.",
        })
    }
}
impl std::error::Error for GenericStockWriteError {}

pub(crate) fn is_controlled_stock_item(controlled: bool, kind: &str) -> bool {
    controlled || kind == "controlled_substance"
}

/// Generic stock writers cannot move controlled stock outside its coupled
/// register. Retain the item lock through the caller's physical transaction.
async fn lock_generic_stock_item_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility: Uuid,
    item: Uuid,
) -> anyhow::Result<Option<String>> {
    let row:Option<(String,bool,String)>=sqlx::query_as("SELECT unit,controlled,item_type FROM inventory_items WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE")
        .bind(facility).bind(item).fetch_optional(&mut **tx).await?;
    let Some((unit, controlled, kind)) = row else {
        return Ok(None);
    };
    if is_controlled_stock_item(controlled, &kind) {
        return Err(GenericStockWriteError::ControlledItem.into());
    }
    Ok(Some(unit))
}

async fn apply_stock_delta_tx(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    item_id: Uuid,
    location_id: Uuid,
    quantity_delta: i64,
    reason: &'static str,
    actor_user_id: Uuid,
) -> anyhow::Result<()> {
    if quantity_delta == 0 {
        return Ok(());
    }
    // Fence every runtime stock writer against a catalog unit correction.
    let item: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM inventory_items WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE",
    )
    .bind(facility_id)
    .bind(item_id)
    .fetch_optional(&mut **transaction)
    .await?;
    if item.is_none() {
        anyhow::bail!("inventory_item_not_actionable");
    }

    if quantity_delta > 0 {
        let existing_batch = hms_observability::observe_db_query(
            "inventory.stock_batches.select_adjustment_batch",
            sqlx::query_as::<_, (Uuid, i64)>(
                r#"
                SELECT id, quantity_on_hand
                FROM stock_batches
                WHERE facility_id = $1 AND item_id = $2 AND location_id = $3
                ORDER BY received_at DESC, id DESC
                LIMIT 1
                FOR UPDATE
                "#,
            )
            .bind(facility_id)
            .bind(item_id)
            .bind(location_id)
            .fetch_optional(&mut **transaction),
        )
        .await?;
        let (batch_id, balance_after) = if let Some((batch_id, quantity_on_hand)) = existing_batch {
            let balance_after = quantity_on_hand + quantity_delta;
            sqlx::query(
                "UPDATE stock_batches SET quantity_on_hand = $1, updated_at = now() WHERE id = $2",
            )
            .bind(balance_after)
            .bind(batch_id)
            .execute(&mut **transaction)
            .await?;
            (Some(batch_id), balance_after)
        } else {
            let batch_id = Uuid::new_v4();
            sqlx::query(
                r#"
                INSERT INTO stock_batches (
                    id, facility_id, item_id, location_id, batch_number, quantity_on_hand
                )
                VALUES ($1, $2, $3, $4, $5, $6)
                "#,
            )
            .bind(batch_id)
            .bind(facility_id)
            .bind(item_id)
            .bind(location_id)
            .bind("CONTROLLED-LEDGER")
            .bind(quantity_delta)
            .execute(&mut **transaction)
            .await?;
            (Some(batch_id), quantity_delta)
        };
        insert_movement(
            transaction,
            facility_id,
            item_id,
            batch_id,
            location_id,
            StockMovementType::Adjustment,
            quantity_delta,
            balance_after,
            reason,
            actor_user_id,
        )
        .await?;
        return Ok(());
    }

    let mut remaining = -quantity_delta;
    let batches = hms_observability::observe_db_query(
        "inventory.stock_batches.lock_for_negative_adjustment",
        sqlx::query_as::<_, (Uuid, i64)>(
            r#"
            SELECT id, quantity_on_hand
            FROM stock_batches
            WHERE facility_id = $1
              AND item_id = $2
              AND location_id = $3
              AND quantity_on_hand > 0
            ORDER BY expires_on ASC NULLS LAST, received_at ASC, id ASC
            FOR UPDATE
            "#,
        )
        .bind(facility_id)
        .bind(item_id)
        .bind(location_id)
        .fetch_all(&mut **transaction),
    )
    .await?;

    let total_available: i64 = batches.iter().map(|(_, quantity)| *quantity).sum();
    if total_available < remaining {
        anyhow::bail!("insufficient stock for adjustment");
    }

    let mut first_batch_id = None;
    for (batch_id, quantity_on_hand) in batches {
        if remaining == 0 {
            break;
        }
        first_batch_id.get_or_insert(batch_id);
        let consumed = remaining.min(quantity_on_hand);
        remaining -= consumed;
        sqlx::query(
            "UPDATE stock_batches SET quantity_on_hand = $1, updated_at = now() WHERE id = $2",
        )
        .bind(quantity_on_hand - consumed)
        .bind(batch_id)
        .execute(&mut **transaction)
        .await?;
    }

    let balance_after = total_available + quantity_delta;
    insert_movement(
        transaction,
        facility_id,
        item_id,
        first_batch_id,
        location_id,
        StockMovementType::Adjustment,
        quantity_delta,
        balance_after,
        reason,
        actor_user_id,
    )
    .await
}

pub(super) fn apply_cursor(
    query: &mut QueryBuilder<'static, Postgres>,
    time_column: &'static str,
    id_column: &'static str,
    cursor: Option<InventoryCursor>,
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

pub(super) fn apply_forward_cursor(
    query: &mut QueryBuilder<'static, Postgres>,
    time_column: &'static str,
    id_column: &'static str,
    cursor: Option<InventoryCursor>,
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
