//! A reviewed full replacement of one panel's unordered test membership.
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

pub const MAX_PANEL_MEMBERS: usize = 500;

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum LaboratoryPanelMembershipPreviewRequest {
    Current,
    Proposed {
        expected_panel_version: String,
        expected_membership_generation: String,
        desired_test_ids: Vec<Uuid>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMembershipPanel {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub is_active: bool,
    pub is_system_default: bool,
    pub is_facility_modified: bool,
    pub version: String,
    pub membership_generation: String,
    pub updated_at: DateTime<Utc>,
    pub catalog_changed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMemberFacts {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub category: Option<String>,
    pub specimen_type: String,
    pub result_unit: Option<String>,
    pub is_active: bool,
    pub version: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMemberObservation {
    pub facts: LaboratoryPanelMemberFacts,
    pub facts_digest: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMembershipPreview {
    pub schema_version: u8,
    pub panel: LaboratoryPanelMembershipPanel,
    pub baseline_test_ids: Vec<Uuid>,
    pub desired_test_ids: Vec<Uuid>,
    pub added_test_ids: Vec<Uuid>,
    pub removed_test_ids: Vec<Uuid>,
    pub retained_test_ids: Vec<Uuid>,
    pub members: Vec<LaboratoryPanelMemberObservation>,
    pub review_digest: String,
    pub observed_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMemberFence {
    pub id: Uuid,
    pub version: String,
    pub facts_digest: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CorrectLaboratoryPanelMembershipRequest {
    pub client_request_id: Uuid,
    pub expected_panel_version: String,
    pub expected_membership_generation: String,
    pub baseline_test_ids: Vec<Uuid>,
    pub desired_test_ids: Vec<Uuid>,
    pub member_fences: Vec<LaboratoryPanelMemberFence>,
    pub review_digest: String,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMembershipRevision {
    pub id: Uuid,
    pub reviewed: LaboratoryPanelMembershipPreview,
    pub resulting_panel: LaboratoryPanelMembershipPanel,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by_user_id: Uuid,
    pub changed: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryPanelMembershipCommandReceipt {
    pub client_request_id: Uuid,
    pub input_digest: String,
    pub reviewed_input: CorrectLaboratoryPanelMembershipRequest,
    pub revision: LaboratoryPanelMembershipRevision,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct LaboratoryPanelMembershipHistoryItem {
    pub id: Uuid,
    pub recorded_at: DateTime<Utc>,
    pub before_version: String,
    pub after_version: String,
    pub added_count: i32,
    pub removed_count: i32,
    pub changed: bool,
}
