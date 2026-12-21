use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LabPriority {
    Routine,
    Urgent,
    Stat,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LabOrderStatus {
    Ordered,
    SpecimenCollected,
    ResultEntered,
    Verified,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SpecimenStatus {
    Collected,
    Received,
    Rejected,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LabResultStatus {
    Entered,
    Verified,
}

/// An observation recorded when this exact order/test binding was published.
/// It is informational and supplies neither CAS authority nor an as-of revision.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LabOrderedDefinitionState {
    LegacyUnknown,
    Captured,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LabOrderedDefinition {
    pub state: LabOrderedDefinitionState,
    #[schema(required = true)]
    pub catalog_version: Option<String>,
    #[schema(required = true)]
    pub captured_at: Option<DateTime<Utc>>,
    #[schema(required = true)]
    pub code: Option<String>,
    #[schema(required = true)]
    pub name: Option<String>,
    #[schema(required = true)]
    pub category: Option<String>,
    #[schema(required = true)]
    pub specimen_type: Option<String>,
    #[schema(required = true)]
    pub result_unit: Option<String>,
}

impl<'de> Deserialize<'de> for LabOrderedDefinition {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Wire {
            state: LabOrderedDefinitionState,
            catalog_version: Option<String>,
            captured_at: Option<DateTime<Utc>>,
            code: Option<String>,
            name: Option<String>,
            category: Option<String>,
            specimen_type: Option<String>,
            result_unit: Option<String>,
        }
        let value = serde_json::Value::deserialize(deserializer)?;
        if value.as_object().map(|object| object.len()) != Some(8) {
            return Err(<D::Error as serde::de::Error>::custom(
                "invalid ordered definition",
            ));
        }
        let wire: Wire = serde_json::from_value(value)
            .map_err(|_| <D::Error as serde::de::Error>::custom("invalid ordered definition"))?;
        let valid = match wire.state {
            LabOrderedDefinitionState::LegacyUnknown => {
                wire.catalog_version.is_none()
                    && wire.captured_at.is_none()
                    && wire.code.is_none()
                    && wire.name.is_none()
                    && wire.category.is_none()
                    && wire.specimen_type.is_none()
                    && wire.result_unit.is_none()
            }
            LabOrderedDefinitionState::Captured => {
                wire.catalog_version
                    .as_deref()
                    .and_then(|value| {
                        value
                            .parse::<i64>()
                            .ok()
                            .filter(|number| *number > 0 && number.to_string() == value)
                    })
                    .is_some()
                    && wire.captured_at.is_some()
                    && wire.code.is_some()
                    && wire.name.is_some()
                    && wire.specimen_type.is_some()
            }
        };
        if !valid {
            return Err(<D::Error as serde::de::Error>::custom(
                "invalid ordered definition",
            ));
        }
        Ok(Self {
            state: wire.state,
            catalog_version: wire.catalog_version,
            captured_at: wire.captured_at,
            code: wire.code,
            name: wire.name,
            category: wire.category,
            specimen_type: wire.specimen_type,
            result_unit: wire.result_unit,
        })
    }
}

/// Observed verification rule only; never command authorization or clock proof.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LabResultVerificationEligibility {
    Eligible,
    OwnEntry,
    AlreadyVerified,
    Unavailable,
}

/// Whole-order pending candidate rule, independent of visible-page membership.
/// NoPendingResults does not claim all required tests have results or are complete.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LabOrderVerificationEligibility {
    Eligible,
    OwnEntry,
    NoPendingResults,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabTestCatalogItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub category: Option<String>,
    pub specimen_type: String,
    pub result_unit: Option<String>,
    pub is_active: bool,
    pub is_system_default: bool,
    pub is_facility_modified: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabPanelListItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub is_active: bool,
    pub is_system_default: bool,
    pub is_facility_modified: bool,
    pub test_count: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabOrderListItem {
    pub order_verification_eligibility: LabOrderVerificationEligibility,
    pub id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub patient_code: String,
    pub priority: LabPriority,
    pub status: LabOrderStatus,
    pub ordered_at: DateTime<Utc>,
    pub test_count: i64,
    pub order_tests: Vec<LabOrderTestItem>,
    pub specimens: Vec<SpecimenListItem>,
}

#[derive(Clone, Deserialize, Serialize, ToSchema)]
pub struct LabOrderDetail {
    #[serde(flatten)]
    pub order: LabOrderListItem,
    /// Clinical indication or notes, available only with current laboratory or full clinical visibility.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clinical_notes: Option<String>,
    /// Available only with current laboratory or full clinical visibility.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_panels: Option<LabOrderPanelSelection>,
    /// Available only with current laboratory or full clinical visibility and demographics.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patient_context: Option<LabPatientContext>,
}

#[derive(Clone, Deserialize, Serialize, ToSchema)]
pub struct LabPatientContext {
    pub patient_name: String,
    pub date_of_birth: NaiveDate,
    pub sex: String,
    pub ward_name: Option<String>,
    pub bed_number: Option<String>,
    pub clinic_name: Option<String>,
    pub ordering_clinician: Option<String>,
    /// Latest observation verified before this order for each matching test.
    pub prior_results: Vec<LabPriorResult>,
}

#[derive(Clone, Deserialize, Serialize, ToSchema)]
pub struct LabPriorResult {
    pub test_id: Uuid,
    pub value: String,
    pub unit: Option<String>,
    pub verified_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum LabOrderPanelSelection {
    LegacyUnknown,
    Captured {
        /// Shared dictionary of tests expanded from the selected panels.
        test_ids: Vec<Uuid>,
        panels: Vec<LabOrderSelectedPanel>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabOrderSelectedPanel {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub catalog_version: String,
    pub membership_generation: String,
    /// One ASCII bit per entry in the shared test dictionary, in the same order.
    pub member_bits: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabOrderTestItem {
    pub id: Uuid,
    pub test_id: Uuid,
    pub test: LabOrderTestSummary,
    pub result: Option<LabOrderTestResultSummary>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabOrderTestSummary {
    pub ordered_definition: LabOrderedDefinition,
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub short_name: String,
    pub specimen_type: String,
    pub unit: Option<String>,
    pub result_unit: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabOrderTestResultSummary {
    pub id: Uuid,
    pub value: String,
    pub unit: Option<String>,
    pub status: LabResultStatus,
    pub verified_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Deserialize, Serialize, ToSchema)]
pub struct CreateLabOrderRequest {
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    #[serde(default)]
    pub test_ids: Vec<Uuid>,
    #[serde(default)]
    pub panel_ids: Vec<Uuid>,
    pub priority: LabPriority,
    /// Optional order-relevant clinical indication or notes, up to 4,000 UTF-8 bytes.
    pub clinical_notes: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CancelLabOrderRequest {
    pub cancellation_reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct SpecimenListItem {
    pub id: Uuid,
    pub order_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub specimen_type: String,
    pub status: SpecimenStatus,
    pub collected_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateSpecimenRequest {
    pub order_id: Uuid,
    pub specimen_type: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RejectLaboratorySpecimenRequest {
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LabResultListItem {
    pub ordered_definition: LabOrderedDefinition,
    pub verification_eligibility: LabResultVerificationEligibility,
    pub order_verification_eligibility: LabOrderVerificationEligibility,
    pub id: Uuid,
    pub order_id: Uuid,
    pub specimen_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub test_id: Uuid,
    pub test_name: String,
    pub value: String,
    pub unit: Option<String>,
    pub status: LabResultStatus,
    pub is_critical: bool,
    pub entered_at: DateTime<Utc>,
    pub verified_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateLabResultRequest {
    pub specimen_id: Uuid,
    pub test_id: Uuid,
    pub value: String,
    pub unit: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct BulkCreateLabResultsRequest {
    pub order_id: Uuid,
    pub specimen_id: Uuid,
    pub results: Vec<BulkCreateLabResultItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct BulkCreateLabResultItem {
    pub order_test_id: Option<Uuid>,
    pub test_id: Option<Uuid>,
    pub value: String,
    pub unit: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct BulkCreateLabResultsResponse {
    pub created_count: i64,
    pub message: String,
    pub results: Vec<LabResultListItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct BulkVerifyLabResultsRequest {
    pub order_id: Option<Uuid>,
    #[serde(default)]
    pub result_ids: Vec<Uuid>,
    pub verification_notes: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct BulkVerifyLabResultsResponse {
    pub verified_count: i64,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct LaboratoryListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct LaboratoryCatalogQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub category: Option<String>,
    pub is_active: Option<bool>,
    pub is_system_default: Option<bool>,
    pub is_facility_modified: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct LaboratoryOrderListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub status: Option<LabOrderStatus>,
    pub search: Option<String>,
    pub priority: Option<LabPriority>,
    pub ordering_provider: Option<Uuid>,
    pub my_orders: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct LaboratoryOrderListGetQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub status: Option<LabOrderStatus>,
    pub priority: Option<LabPriority>,
    pub ordering_provider: Option<Uuid>,
    pub my_orders: Option<bool>,
}

impl From<LaboratoryOrderListGetQuery> for LaboratoryOrderListQuery {
    fn from(value: LaboratoryOrderListGetQuery) -> Self {
        Self {
            cursor: value.cursor,
            limit: value.limit,
            status: value.status,
            search: None,
            priority: value.priority,
            ordering_provider: value.ordering_provider,
            my_orders: value.my_orders,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct LaboratoryResultListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub status: Option<LabResultStatus>,
    pub is_verified: Option<bool>,
    pub search: Option<String>,
    pub critical_only: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams, ToSchema)]
pub struct LaboratoryResultListGetQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub status: Option<LabResultStatus>,
    pub is_verified: Option<bool>,
    pub critical_only: Option<bool>,
}

impl From<LaboratoryResultListGetQuery> for LaboratoryResultListQuery {
    fn from(value: LaboratoryResultListGetQuery) -> Self {
        Self {
            cursor: value.cursor,
            limit: value.limit,
            status: value.status,
            is_verified: value.is_verified,
            search: None,
            critical_only: value.critical_only,
        }
    }
}
