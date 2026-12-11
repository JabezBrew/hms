use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct DischargeSupplyQueueQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub discharge_case_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct DischargeListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub admission_case_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeSupplyItem {
    pub prescription_id: Uuid,
    pub discharge_case_id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_display_name: String,
    pub medication_name: String,
    pub dose: String,
    pub route: String,
    pub frequency: String,
    pub prescription_status: crate::clinical::PrescriptionStatus,
    pub prescribed_at: DateTime<Utc>,
    pub inventory_item_id: Option<Uuid>,
    pub inventory_item_name: Option<String>,
    pub inventory_stock_unit: Option<String>,
    pub quantity: Option<i64>,
    pub reviewed_stock_unit: Option<String>,
    pub order_id: Option<Uuid>,
    pub current_order: bool,
    pub issue_available: bool,
    pub issued_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewDischargeSupplyRequest {
    pub client_request_id: Uuid,
    pub expected_snapshot_token: String,
    pub expected_stock_unit: String,
    pub quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct IssueDischargeSupplyRequest {
    pub client_request_id: Uuid,
    pub location_id: Uuid,
    pub order_id: Uuid,
    pub expected_stock_unit: String,
    pub quantity: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeSupplyOrderReceipt {
    pub id: Uuid,
    pub prescription_id: Uuid,
    pub client_request_id: Uuid,
    pub quantity: i64,
    pub stock_unit: String,
    pub ordered_at: DateTime<Utc>,
    pub replayed: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeSupplyIssueReceipt {
    pub id: Uuid,
    pub client_request_id: Uuid,
    pub order_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
    pub stock_unit: String,
    pub issued_at: DateTime<Utc>,
    pub replayed: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeSupplyOriginalIssue {
    pub discharge_case_id: Uuid,
    pub prescription_id: Uuid,
    pub issued_by_user_id: Uuid,
    #[serde(flatten)]
    pub receipt: DischargeSupplyIssueReceipt,
}
