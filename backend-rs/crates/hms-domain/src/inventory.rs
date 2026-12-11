use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InventoryItemType {
    Medication,
    Supply,
    ControlledSubstance,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StockMovementType {
    Receipt,
    Adjustment,
    TransferOut,
    TransferIn,
    Dispense,
}

/// A stock posting. An issue that draws from multiple lots has one row per lot.
#[derive(Debug, Serialize, ToSchema)]
pub struct PostedDispensingItem {
    pub id: Uuid,
    pub item_name: String,
    pub location_name: String,
    /// Positive decimal integer encoded as a string to preserve all stock quantities.
    pub quantity_issued: String,
    /// The unit recorded when the movement was posted, if available.
    pub stock_unit: Option<String>,
    pub posted_at: DateTime<Utc>,
}

/// The same half-open UTC window is required on every page, up to 365 days.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct PostedDispensingQuery {
    pub start_at: DateTime<Utc>,
    pub end_at: DateTime<Utc>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TransferStatus {
    Requested,
    Approved,
    InTransit,
    ExceptionClosed,
    Completed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RequisitionStatus {
    Requested,
    Pending,
    Approved,
    Fulfilled,
    Rejected,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PurchaseOrderStatus {
    Draft,
    Approved,
    Sent,
    Ordered,
    Closed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum GoodsReceivedStatus {
    Received,
    PendingInspection,
    Inspecting,
    Accepted,
    PartiallyAccepted,
    Rejected,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ControlledMovementType {
    Receipt,
    Dispense,
    Adjustment,
    Count,
    Reconciliation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ControlledStockReconciliationBasis {
    pub latest_entry_id: Uuid,
    pub latest_entry_at: DateTime<Utc>,
    pub item_id: Uuid,
    pub item_name: String,
    pub location_id: Uuid,
    pub location_name: String,
    pub unit: String,
    pub register_balance: i64,
    pub recorded_stock: i64,
    pub batch_count: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PrepareControlledStockReconciliation {
    pub client_request_id: Uuid,
    pub basis: ControlledStockReconciliationBasis,
    pub counted_quantity: i64,
    pub witness_user_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ApproveControlledStockReconciliation {
    pub client_request_id: Uuid,
    pub intent_digest: String,
    pub witnessed_count: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ControlledStockReconciliationReceipt {
    pub entry_id: Uuid,
    pub witness_user_id: Uuid,
    pub witness_passkey_verified_at: DateTime<Utc>,
    pub approved_at: DateTime<Utc>,
    pub quantity_delta: i64,
    pub balance_after: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ControlledStockReconciliationReview {
    pub input: PrepareControlledStockReconciliation,
    pub intent_digest: String,
    pub prepared_by_user_id: Uuid,
    pub prepared_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub receipt: Option<ControlledStockReconciliationReceipt>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DispenseStatus {
    Dispensed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ControlledDiscrepancyCategory {
    Missing,
    Surplus,
    Breakage,
    Expired,
    DocumentationError,
    Other,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StandingOrderFrequency {
    Daily,
    Weekly,
    Monthly,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StandingOrderStatus {
    Active,
    Paused,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StockCheckQueueStatus {
    Queued,
    InProgress,
    Completed,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct InventoryCategoryListItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct InventoryItemListItem {
    pub id: Uuid,
    pub category_id: Uuid,
    pub category_name: Option<String>,
    pub code: String,
    pub sku: String,
    pub name: String,
    pub item_type: InventoryItemType,
    pub unit: String,
    pub unit_of_measure: String,
    pub controlled: bool,
    pub is_controlled: bool,
    pub total_stock: i64,
    pub nearest_expiry: Option<NaiveDate>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StorageLocationListItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub location_type: String,
    pub temperature_zone: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct SupplierListItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub contact_name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct InventoryDashboardSummary {
    pub total_items: i64,
    pub low_stock_count: i64,
    pub expiring_soon_count: i64,
    pub expiring_count: i64,
    pub total_stock_value_minor: i64,
    pub total_value_minor: i64,
    pub pending_requisitions: i64,
    pub pending_grns: i64,
    pub discrepancies: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StockBatchListItem {
    pub id: Uuid,
    pub item_id: Uuid,
    pub item_name: String,
    pub location_id: Uuid,
    pub location_name: String,
    pub batch_number: String,
    pub expires_on: Option<NaiveDate>,
    pub quantity_on_hand: i64,
    pub received_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateStockBatchRequest {
    pub expected_unit: String,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub batch_number: String,
    pub expires_on: Option<NaiveDate>,
    pub quantity_received: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StockMovementListItem {
    pub id: Uuid,
    pub item_id: Uuid,
    pub item_name: String,
    pub location_id: Uuid,
    pub movement_type: StockMovementType,
    pub quantity: i64,
    pub balance_after: i64,
    pub reason: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct InventoryItemStockLocationItem {
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub location_name: String,
    pub quantity_on_hand: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StorageLocationStockItem {
    pub item_id: Uuid,
    pub item_name: String,
    pub location_id: Uuid,
    pub location_name: String,
    pub quantity_on_hand: i64,
    pub batch_count: i64,
    pub earliest_expiry: Option<NaiveDate>,
    pub last_received_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StockTransferListItem {
    pub requested_unit: Option<String>,
    pub id: Uuid,
    pub item_id: Uuid,
    pub item_name: String,
    pub from_location_id: Uuid,
    pub to_location_id: Uuid,
    pub quantity: i64,
    pub status: TransferStatus,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateStockTransferRequest {
    pub expected_unit: String,
    pub item_id: Uuid,
    pub from_location_id: Uuid,
    pub to_location_id: Uuid,
    pub quantity: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StockTransferAction {
    Approve,
    Dispatch,
    Receive,
    Cancel,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StockTransferCommandRequest {
    pub client_request_id: Uuid,
    pub action: StockTransferAction,
    pub expected_status: TransferStatus,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct StockTransferCommandReceipt {
    pub client_request_id: Uuid,
    pub transfer_id: Uuid,
    pub action: StockTransferAction,
    pub expected_status: TransferStatus,
    pub status: TransferStatus,
    pub recorded_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StockRequisitionListItem {
    pub id: Uuid,
    pub requesting_location_id: Uuid,
    pub requesting_location_name: String,
    pub line_count: i32,
    pub source_type: Option<String>,
    pub source_id: Option<Uuid>,
    pub status: RequisitionStatus,
    pub priority: String,
    pub rejection_reason: Option<String>,
    pub rejected_at: Option<DateTime<Utc>>,
    pub cancelled_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateStockRequisitionRequest {
    pub requesting_location_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RejectStockRequisitionRequest {
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PurchaseOrderListItem {
    pub id: Uuid,
    pub supplier_name: String,
    pub status: PurchaseOrderStatus,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreatePurchaseOrderRequest {
    pub supplier_name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct GoodsReceivedNoteListItem {
    pub id: Uuid,
    pub purchase_order_id: Uuid,
    pub supplier_name: String,
    pub status: GoodsReceivedStatus,
    pub received_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateGoodsReceivedNoteRequest {
    pub purchase_order_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ControlledSubstanceRegisterItem {
    pub id: Uuid,
    pub item_id: Uuid,
    pub item_name: String,
    pub location_id: Uuid,
    pub location_name: String,
    pub movement_type: ControlledMovementType,
    pub quantity_delta: i64,
    pub balance_after: i64,
    pub current_balance: i64,
    pub unit_of_measure: String,
    pub entry_count: i64,
    pub total_dispensed: i64,
    pub total_received: i64,
    pub total_wastage: i64,
    pub has_discrepancy: bool,
    pub discrepancy_count: i64,
    pub witness_user_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ControlledSubstanceRegisterEntryItem {
    pub id: Uuid,
    pub entry_number: i64,
    pub entry_type: ControlledMovementType,
    pub quantity: i64,
    pub balance_before: i64,
    pub balance_after: i64,
    pub witness_user_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ControlledSubstanceBalanceValidation {
    pub register_id: Uuid,
    pub current_balance: i64,
    pub computed_balance: i64,
    pub valid: bool,
    pub checked_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateControlledSubstanceMovementRequest {
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub movement_type: ControlledMovementType,
    pub quantity_delta: i64,
    pub witness_user_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateControlledSubstanceCountRequest {
    pub actual_count: i64,
    pub witness_user_id: Option<Uuid>,
    pub category: Option<ControlledDiscrepancyCategory>,
    pub reason: Option<String>,
    pub notes: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateInventoryCatalogEditRequest {
    pub client_request_id: Uuid,
    pub expected_version: i64,
    pub item_id: Uuid,
    pub effective_from: NaiveDate,
    pub code: String,
    pub name: String,
    pub unit: String,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ControlledDiscrepancyListItem {
    pub id: Uuid,
    pub register_entry_id: Uuid,
    pub category: ControlledDiscrepancyCategory,
    pub expected_balance: i64,
    pub actual_count: i64,
    pub quantity_delta: i64,
    pub reason: String,
    pub status: String,
    pub severity: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct InventoryCatalogVersionItem {
    pub id: Uuid,
    pub item_id: Uuid,
    pub effective_from: NaiveDate,
    pub effective_to: Option<NaiveDate>,
    pub code: String,
    pub name: String,
    pub unit: String,
    pub reason: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StandingOrderListItem {
    pub id: Uuid,
    pub requesting_location_id: Uuid,
    pub requesting_location_name: String,
    pub frequency: StandingOrderFrequency,
    pub status: StandingOrderStatus,
    pub next_run_on: NaiveDate,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateStandingOrderRequest {
    pub requesting_location_id: Uuid,
    pub frequency: StandingOrderFrequency,
    pub next_run_on: NaiveDate,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct SupplyRequestDispenseResult {
    pub id: Uuid,
    pub requisition_id: Uuid,
    pub status: String,
    pub line_count: i64,
    pub dispensed_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct SupplyDispenseLineRequest {
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DispenseSupplyRequest {
    #[schema(max_items = 100)]
    pub lines: Vec<SupplyDispenseLineRequest>,
}

pub const MAX_LEGACY_SUPPLY_LINES: usize = 100;

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct StockCheckQueueItem {
    pub id: Uuid,
    pub location_id: Uuid,
    pub status: StockCheckQueueStatus,
    pub reason: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateStockCheckRequest {
    pub location_id: Uuid,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct UpdateStockCheckStatusRequest {
    pub status: StockCheckQueueStatus,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PharmacyDispenseListItem {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub item_id: Uuid,
    pub item_name: String,
    pub location_id: Uuid,
    pub quantity: i64,
    pub status: DispenseStatus,
    pub dispensed_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreatePharmacyDispenseRequest {
    pub patient_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct InventoryListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct ControlledDiscrepancyListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    /// A register entry anchors discrepancy history for its exact item and location.
    pub register_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct ControlledRegisterListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub location: Option<Uuid>,
    pub has_discrepancy: Option<bool>,
    pub audit_due: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct StorageLocationListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub location_type: Option<String>,
    pub temperature_zone: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct PurchaseOrderListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub status: Option<PurchaseOrderStatus>,
    pub supplier: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct GoodsReceivedNoteListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub status: Option<GoodsReceivedStatus>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct StockTransferListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub status: Option<TransferStatus>,
    pub from_location: Option<Uuid>,
    pub to_location: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct StockRequisitionListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub status: Option<RequisitionStatus>,
    pub priority: Option<String>,
    pub requesting_location: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct StandingOrderListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub status: Option<StandingOrderStatus>,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct SupplierListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct StockBatchListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub expired: Option<bool>,
    pub expiring_within_days: Option<u16>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct InventoryItemsQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub category: Option<Uuid>,
    pub location: Option<Uuid>,
    pub status: Option<String>,
    pub supplier: Option<Uuid>,
    pub ordering: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct InventoryDashboardSummaryQuery {
    pub expiring_within_days: Option<u16>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StockTransferExceptionReason {
    ExpiredInTransit,
    QuantityDiscrepancy,
    ConditionUnverified,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StockTransferExceptionLine {
    pub allocation_no: i16,
    pub source_batch_id: Uuid,
    pub isolated_at_source: i64,
    pub isolated_at_destination: i64,
    pub unlocated: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StockTransferExceptionRequest {
    pub client_request_id: Uuid,
    pub expected_unit: String,
    pub reason: StockTransferExceptionReason,
    pub lines: Vec<StockTransferExceptionLine>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StockTransferReturnLine {
    pub allocation_no: i16,
    pub source_batch_id: Uuid,
    pub verified_physical_quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StockTransferReturnRequest {
    pub client_request_id: Uuid,
    pub expected_unit: String,
    pub lines: Vec<StockTransferReturnLine>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StockTransferExceptionReceipt {
    IsolationRecorded {
        transfer_id: Uuid,
        recorded_at: DateTime<Utc>,
        reviewed: StockTransferExceptionRequest,
    },
    VerifiedSourceReturnReleased {
        transfer_id: Uuid,
        recorded_at: DateTime<Utc>,
        reviewed: StockTransferReturnRequest,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct StockTransferExceptionReviewLot {
    pub allocation_no: i16,
    pub source_batch_id: Uuid,
    pub batch_number: String,
    pub expires_on: Option<NaiveDate>,
    pub dispatched: i64,
    pub isolated_at_source: Option<i64>,
    pub isolated_at_destination: Option<i64>,
    pub unlocated: Option<i64>,
    pub source_return_released: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct StockTransferExceptionReview {
    pub transfer_id: Uuid,
    pub item_id: Uuid,
    pub from_location_id: Uuid,
    pub to_location_id: Uuid,
    pub requested_unit: String,
    pub reason: Option<StockTransferExceptionReason>,
    pub recorded_by_current_actor: bool,
    pub lots: Vec<StockTransferExceptionReviewLot>,
}
