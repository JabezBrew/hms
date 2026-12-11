use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PharmacyFulfillmentStatus {
    Pending,
    PartiallyDispensed,
    Dispensed,
    Rejected,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct PharmacyQueueQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub status: Option<PharmacyFulfillmentStatus>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct PharmacyDispensingLocationsQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PharmacyDispensingLocation {
    pub id: Uuid,
    pub code: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PharmacyQueueItem {
    pub scheduled_stock_policy: Option<crate::clinical::ScheduledStockPolicy>,
    pub prn_policy: Option<crate::clinical::PrnPolicy>,
    pub id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub admission_case_id: Uuid,
    pub prescription_id: Uuid,
    pub medication_course_id: Uuid,
    pub medication_name: String,
    pub dose: String,
    pub route: String,
    pub frequency: String,
    pub status: PharmacyFulfillmentStatus,
    pub coverage_start: DateTime<Utc>,
    pub coverage_end: DateTime<Utc>,
    pub next_due_at: Option<DateTime<Utc>>,
    pub overdue_count: i64,
    pub requested_dose_count: i64,
    pub dispensed_dose_count: i64,
    pub inventory_item_id: Option<Uuid>,
    pub inventory_item_name: Option<String>,
    pub inventory_item_code: Option<String>,
    pub inventory_item_unit: Option<String>,
    pub dispensing_location_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DispensePharmacyFulfillmentRequest {
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
    pub client_request_id: Option<Uuid>,
    pub reviewed_stock_policy: Option<crate::clinical::ScheduledStockPolicy>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
pub struct PharmacyIssuedLot {
    pub batch_id: Uuid,
    pub batch_number: String,
    pub expires_on: Option<NaiveDate>,
    pub quantity: i64,
    pub balance_after: i64,
    pub stock_movement_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
pub struct PharmacyIssueReceipt {
    pub issue_id: Uuid,
    pub client_request_id: Uuid,
    pub location_id: Uuid,
    pub recorded_at: DateTime<Utc>,
    pub lots: Vec<PharmacyIssuedLot>,
    pub replayed: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PharmacyIssueReviewedInput {
    pub fulfillment_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub quantity: i64,
    pub client_request_id: Uuid,
    pub reviewed_stock_policy: crate::clinical::ScheduledStockPolicy,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PharmacyIssueRecovery {
    pub receipt: PharmacyIssueReceipt,
    pub reviewed_input: PharmacyIssueReviewedInput,
    pub recorded_by_user_id: Uuid,
    pub issued_stock_quantity: i64,
    pub issued_stock_unit: String,
    pub dispensed_dose_count: i64,
    pub remaining_dose_count: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PharmacyFulfillmentDispenseResult {
    pub issued_stock_quantity: i64,
    pub issued_stock_unit: String,
    pub fulfillment: PharmacyQueueItem,
    pub dispensed_dose_count: i64,
    pub remaining_dose_count: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue_receipt: Option<PharmacyIssueReceipt>,
}
