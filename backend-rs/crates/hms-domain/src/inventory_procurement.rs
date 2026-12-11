use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProcurementStatus {
    Requested,
    RequisitionApproved,
    OrderDraft,
    OrderApproved,
    OrderSent,
    ReceiptReview,
    Completed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcurementRequestedLine {
    pub item_id: Uuid,
    pub expected_unit: String,
    pub quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcurementReceiptLot {
    pub item_id: Uuid,
    pub batch_number: String,
    pub expires_on: Option<NaiveDate>,
    pub quantity_received: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProcurementAction {
    Create {
        requesting_location_id: Uuid,
        lines: Vec<ProcurementRequestedLine>,
    },
    ApproveRequisition {
        requisition_id: Uuid,
        expected_version: i32,
    },
    Convert {
        requisition_id: Uuid,
        expected_version: i32,
        supplier_id: Uuid,
        delivery_location_id: Uuid,
    },
    ApproveOrder {
        requisition_id: Uuid,
        expected_version: i32,
    },
    MarkOrderSent {
        requisition_id: Uuid,
        expected_version: i32,
    },
    RecordReceipt {
        requisition_id: Uuid,
        expected_version: i32,
        lots: Vec<ProcurementReceiptLot>,
    },
    CorrectReceipt {
        requisition_id: Uuid,
        expected_version: i32,
        lots: Vec<ProcurementReceiptLot>,
    },
    RejectReceipt {
        requisition_id: Uuid,
        expected_version: i32,
        reason: String,
    },
    PostReceipt {
        requisition_id: Uuid,
        expected_version: i32,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcurementCommand {
    pub client_request_id: Uuid,
    pub command: ProcurementAction,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementLine {
    pub item_id: Uuid,
    pub item_name: String,
    pub unit: String,
    pub quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementDeliveryLine {
    pub item_id: Uuid,
    pub posted_quantity: i64,
    pub remaining_quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementOrder {
    pub id: Uuid,
    pub supplier_id: Uuid,
    pub supplier_name: String,
    pub delivery_location_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementReceipt {
    pub id: Uuid,
    pub version: i32,
    pub lots: Vec<ProcurementReceiptLot>,
}

/// The accepted receipt's exact lot and its immutable stock posting.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementPostedLot {
    pub receipt_id: Uuid,
    pub receipt_version: i32,
    pub posted_version: i32,
    pub item_id: Uuid,
    pub item_name: String,
    pub batch_number: String,
    pub expires_on: Option<NaiveDate>,
    pub quantity_received: i64,
    /// Unit recorded on this posting's movement. It can be absent in history.
    pub stock_unit: Option<String>,
    /// Time recorded by the linked posting command, when that link exists.
    pub posting_recorded_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementSummary {
    pub id: Uuid,
    pub requesting_location_id: Uuid,
    pub status: ProcurementStatus,
    pub version: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementCase {
    pub requisition: ProcurementSummary,
    pub lines: Vec<ProcurementLine>,
    pub order: Option<ProcurementOrder>,
    pub receipt: Option<ProcurementReceipt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_progress: Option<Vec<ProcurementDeliveryLine>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProcurementCommandReceipt {
    pub client_request_id: Uuid,
    pub reviewed_command: ProcurementAction,
    pub result: ProcurementCase,
    pub recorded_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Default, Deserialize, IntoParams, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct ProcurementQuery {
    pub cursor: Option<String>,
    #[param(minimum = 1, maximum = 100)]
    pub limit: Option<u8>,
}
