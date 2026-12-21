use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WardStatus {
    Active,
    Inactive,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BedStatus {
    Available,
    Reserved,
    Occupied,
    Cleaning,
    Closed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AdmissionStatus {
    ReadyForActivation,
    Admitted,
    DischargePending,
    Discharged,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DischargeStatus {
    Requested,
    Completed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DischargeBlockerKind {
    DischargeSummary,
    NursingRelease,
    PharmacyClearance,
    BillingClearance,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DischargeBlockerStatus {
    Pending,
    Completed,
    Held,
    Overridden,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeBlocker {
    pub id: String,
    pub blocker_type: DischargeBlockerKind,
    pub status: DischargeBlockerStatus,
    pub blocking: bool,
    pub workflow_label: String,
    pub workflow_path: String,
    pub hold_reason: Option<String>,
    pub override_reason: Option<String>,
    pub completed_at: Option<DateTime<Utc>>,
    pub requires_reauth_for_override: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeInvoiceSummary {
    pub invoice_count: i64,
    pub patient_balance_due: String,
    pub patient_balance_due_minor: Option<i64>,
    pub currency: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeWorkflowAction {
    pub label: String,
    pub path: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NursingTaskType {
    WardRound,
    Observation,
    Medication,
    Handoff,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NursingTaskStatus {
    Open,
    Completed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MedicationAdministrationStatus {
    Scheduled,
    Administered,
    Missed,
    Refused,
    Held,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MedicationAdministrationOutcome {
    Administered,
    Missed,
    Refused,
    Held,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum HandoffStatus {
    Draft,
    Completed,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TreatmentSheetStatus {
    Active,
    Closed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NursingAlertSeverity {
    Low,
    Medium,
    High,
    Critical,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NursingAlertStatus {
    Open,
    Acknowledged,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MonitoringEventKind {
    Observation,
    Escalation,
    Rounding,
    DeviceCheck,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WardStockRequestStatus {
    Requested,
    Approved,
    Fulfilled,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardListItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub status: WardStatus,
    pub active_bed_count: i64,
    pub available_bed_count: i64,
    pub occupied_bed_count: i64,
    pub reserved_bed_count: i64,
    pub cleaning_bed_count: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateWardRequest {
    pub code: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct UpdateWardRequest {
    pub code: Option<String>,
    pub name: Option<String>,
    pub status: Option<WardStatus>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardSectionListItem {
    pub id: Uuid,
    pub ward_id: Uuid,
    pub code: String,
    pub name: String,
    pub status: WardStatus,
    pub active_bed_count: i64,
    pub available_bed_count: i64,
    pub occupied_bed_count: i64,
    pub reserved_bed_count: i64,
    pub cleaning_bed_count: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct BedListItem {
    pub id: Uuid,
    pub ward_id: Uuid,
    pub section_id: Option<Uuid>,
    pub bed_code: String,
    pub status: BedStatus,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardBedMapResponse {
    pub ward_id: Uuid,
    pub totals: WardBedMapTotals,
    pub sections: Vec<WardBedMapSection>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, ToSchema)]
pub struct WardBedMapTotals {
    pub total_bed_count: i64,
    pub available_bed_count: i64,
    pub occupied_bed_count: i64,
    pub reserved_bed_count: i64,
    pub cleaning_bed_count: i64,
    pub blocked_bed_count: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardBedMapSection {
    pub id: Option<Uuid>,
    pub code: Option<String>,
    pub name: String,
    pub status: Option<WardStatus>,
    pub totals: WardBedMapTotals,
    pub beds: Vec<WardBedMapBed>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardBedMapBed {
    pub id: Uuid,
    pub ward_id: Uuid,
    pub section_id: Option<Uuid>,
    pub bed_code: String,
    pub status: BedStatus,
    pub occupied_since: Option<DateTime<Utc>>,
    /// First observation of current occupancy, including an unknown legacy prefix.
    pub occupancy_observed_at: Option<DateTime<Utc>>,
    /// Whether occupied_since is an actual placement start rather than rollout observation.
    pub occupancy_start_known: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateWardSectionRequest {
    pub code: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct UpdateWardSectionRequest {
    pub code: Option<String>,
    pub name: Option<String>,
    pub status: Option<WardStatus>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateBedRequest {
    pub section_id: Option<Uuid>,
    pub bed_code: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct UpdateBedRequest {
    pub section_id: Option<Uuid>,
    pub bed_code: Option<String>,
    pub status: Option<BedStatus>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardBoardItem {
    pub admission_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub bed_id: Option<Uuid>,
    pub bed_code: Option<String>,
    pub admission_status: AdmissionStatus,
    pub placement_revision: i64,
    pub admitted_at: DateTime<Utc>,
    pub open_nursing_task_count: i64,
    pub overdue_nursing_task_count: i64,
    pub next_nursing_task_due_at: Option<DateTime<Utc>>,
    pub due_medication_count: i64,
    pub next_due_medication_at: Option<DateTime<Utc>>,
    pub active_alert_count: i64,
    pub critical_alert_count: i64,
    pub fluid_condition_count: i64,
    pub fluid_critical_count: i64,
    pub fluid_assessment_status: crate::fluid::FluidAssessmentStatus,
    pub last_vitals_recorded_at: Option<DateTime<Utc>>,
    pub unverified_result_count: i64,
    pub critical_unverified_result_count: i64,
    pub pending_lab_order_count: i64,
    pub discharge_case_id: Option<Uuid>,
    pub discharge_status: Option<DischargeStatus>,
    pub open_discharge_blocker_count: i64,
    pub last_activity_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WardBoardMonitoringFilter {
    NeedsAttention,
    Critical,
    Alerts,
    Tasks,
    Results,
    Discharge,
    DueWork,
    MyWork,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WardBoardSort {
    Admitted,
    Attention,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardAnalyticsQuery {
    pub ward_id: Option<Uuid>,
    pub start_date: Option<NaiveDate>,
    pub end_date: Option<NaiveDate>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardAnalyticsMeta {
    pub mode: String,
    /// Fixed database snapshot cutoff; open occupancy never projects beyond it.
    pub observed_through: DateTime<Utc>,
    pub unavailable_metrics: Vec<String>,
    pub occupancy_basis: String,
    pub capacity_basis: String,
    pub placement_attribution: String,
    pub partial_metrics: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardEpisodeTotals {
    pub admissions: Option<i64>,
    pub discharges: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardAnalyticsResponse {
    pub meta: WardAnalyticsMeta,
    /// Canonical episode counts only when the request has no ward filter.
    pub facility_episode_totals: Option<WardEpisodeTotals>,
    pub occupancy_trends: Vec<WardOccupancyTrendPoint>,
    pub length_of_stay: Vec<WardLengthOfStayBucket>,
    pub ward_utilization: Vec<WardUtilizationMetric>,
    pub admissions_by_ward: Vec<WardAdmissionMetric>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardOccupancyTrendPoint {
    pub date: NaiveDate,
    pub ward_id: Uuid,
    pub ward: String,
    pub occupancy_rate: Option<f64>,
    pub occupied_bed_days: f64,
    pub total_beds: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardLengthOfStayBucket {
    pub range: String,
    pub count: Option<i64>,
    pub percentage: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardUtilizationMetric {
    pub ward_id: Uuid,
    pub ward: String,
    pub occupancy_rate: Option<f64>,
    pub occupied_beds_count: i64,
    pub total_beds: i64,
    pub turnover_rate: Option<f64>,
    pub avg_los: Option<f64>,
    pub bed_days: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardAdmissionMetric {
    pub ward_id: Uuid,
    pub ward: String,
    pub admissions: Option<i64>,
    pub discharges: Option<i64>,
    pub transfers: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardBoardQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub ward_id: Option<Uuid>,
    pub patient_id: Option<Uuid>,
    pub search: Option<String>,
    pub monitoring_filter: Option<WardBoardMonitoringFilter>,
    pub sort: Option<WardBoardSort>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardBoardGetQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub ward_id: Option<Uuid>,
    pub patient_id: Option<Uuid>,
    pub search: Option<String>,
    pub monitoring_filter: Option<WardBoardMonitoringFilter>,
    pub sort: Option<WardBoardSort>,
}

impl From<WardBoardGetQuery> for WardBoardQuery {
    fn from(value: WardBoardGetQuery) -> Self {
        Self {
            cursor: value.cursor,
            limit: value.limit,
            ward_id: value.ward_id,
            patient_id: value.patient_id,
            search: value.search,
            monitoring_filter: value.monitoring_filter,
            sort: value.sort,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WardStaffRoleCategory {
    Nursing,
    Medical,
    Allied,
    Operational,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardStaffRoleListQuery {
    pub category: Option<WardStaffRoleCategory>,
    pub show_inactive: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardStaffRoleItem {
    pub id: String,
    pub code: String,
    pub name: String,
    pub category: WardStaffRoleCategory,
    pub description: Option<String>,
    pub is_active: bool,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardStaffListQuery {
    pub category: Option<WardStaffRoleCategory>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardStaffListItem {
    pub id: Uuid,
    pub practitioner_id: Uuid,
    pub user_id: Uuid,
    pub full_name: String,
    pub role_name: String,
    pub role_category: WardStaffRoleCategory,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardStaffAssignmentListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    #[serde(alias = "ward")]
    pub ward_id: Option<Uuid>,
    #[serde(alias = "practitioner")]
    pub practitioner_id: Option<Uuid>,
    pub category: Option<WardStaffRoleCategory>,
    pub show_inactive: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct WardStaffAssignmentByPractitionerQuery {
    pub practitioner_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardStaffAssignmentListItem {
    pub id: Uuid,
    pub ward_id: Uuid,
    pub ward: Uuid,
    pub ward_name: String,
    pub practitioner_id: Uuid,
    pub practitioner: Uuid,
    pub practitioner_name: String,
    pub user_id: Uuid,
    pub role_code: String,
    pub role: String,
    pub role_name: String,
    pub role_category: WardStaffRoleCategory,
    pub is_active: bool,
    pub is_primary: bool,
    pub assigned_at: DateTime<Utc>,
    pub assigned_by_user_id: Option<Uuid>,
    pub assigned_by_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateWardStaffAssignmentRequest {
    #[serde(alias = "ward")]
    pub ward_id: Uuid,
    #[serde(alias = "practitioner")]
    pub practitioner_id: Uuid,
    #[serde(alias = "role")]
    pub role_code: String,
    pub is_active: Option<bool>,
    pub is_primary: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct UpdateWardStaffAssignmentRequest {
    #[serde(alias = "ward")]
    pub ward_id: Option<Uuid>,
    #[serde(alias = "practitioner")]
    pub practitioner_id: Option<Uuid>,
    #[serde(alias = "role")]
    pub role_code: Option<String>,
    pub is_active: Option<bool>,
    pub is_primary: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct MyWardBoardAssignment {
    pub assignment_id: Uuid,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub role_name: String,
    pub role_category: WardStaffRoleCategory,
    pub is_primary: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct MyWardBoardContextResponse {
    pub assigned_wards: Vec<MyWardBoardAssignment>,
    pub primary_ward_id: Option<Uuid>,
    pub default_ward_id: Option<Uuid>,
    pub can_view_all_wards: bool,
    pub default_route: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AdmissionCaseListItem {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub patient_code: String,
    pub patient_display_name: String,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub bed_id: Option<Uuid>,
    pub bed_code: Option<String>,
    pub status: AdmissionStatus,
    pub placement_revision: i64,
    pub created_at: DateTime<Utc>,
    pub admitted_at: Option<DateTime<Utc>>,
    pub discharged_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AdmitPatientRequest {
    pub patient_id: Uuid,
    pub ward_id: Uuid,
    pub bed_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateAdmissionCaseRequest {
    pub patient_id: Uuid,
    pub ward_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ReserveAdmissionBedRequest {
    pub bed_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateDischargeRequest {
    pub admission_case_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CancelDischargeRequest {
    pub reason: Option<String>,
    pub expected_cancellation_revision: Option<i64>,
    pub expected_placement_revision: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct CompleteDischargeQuery {
    pub expected_cancellation_revision: Option<i64>,
    pub expected_placement_revision: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeCancellationDetail {
    pub discharge_case_id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub ward_id: Uuid,
    pub status: DischargeStatus,
    pub can_cancel: bool,
    pub cancellation_revision: i64,
    pub placement_revision: i64,
    pub evidence: Option<DischargeCancellationEvidence>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeCancellationEvidence {
    pub id: Uuid,
    pub cancelled_at: DateTime<Utc>,
    pub cancelled_by_user_id: Uuid,
    pub cancelled_by_current_user: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RecordNursingReleaseRequest {
    pub education: String,
    pub instructions: String,
    pub expected_ward_id: Option<Uuid>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DischargeNursingReleaseStatus {
    NotRecorded,
    Recorded,
    Incomplete,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeNursingRelease {
    pub discharge_case_id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub ward_id: Uuid,
    pub discharge_status: DischargeStatus,
    pub release_status: DischargeNursingReleaseStatus,
    pub can_record: bool,
    pub recorded_at: Option<DateTime<Utc>>,
    pub recorded_by_current_user: bool,
    pub education: Option<String>,
    pub instructions: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeBlockerActionRequest {
    pub blocker_type: DischargeBlockerKind,
    pub reason: String,
    pub expected_billing_revision: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeCaseListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub patient_code: String,
    pub patient_display_name: String,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub status: DischargeStatus,
    pub requested_at: DateTime<Utc>,
    pub discharged_at: Option<DateTime<Utc>>,
    pub blockers: Vec<DischargeBlocker>,
    pub invoice_summary: DischargeInvoiceSummary,
    pub schedule_follow_up_action: DischargeWorkflowAction,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct DischargeCaseDetail {
    #[serde(flatten)]
    pub case: DischargeCaseListItem,
    pub cancellation_revision: i64,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct NursingTaskListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    /// The effective service ward responsible for the task.
    pub ward_id: Option<Uuid>,
    pub task_type: Option<NursingTaskType>,
    pub status: Option<NursingTaskStatus>,
    pub due_from: Option<DateTime<Utc>>,
    pub due_before: Option<DateTime<Utc>>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct NursingTaskListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub task_type: NursingTaskType,
    pub title: Option<String>,
    pub instruction: Option<String>,
    pub status: NursingTaskStatus,
    pub due_at: DateTime<Utc>,
    pub assigned_to_user_id: Option<Uuid>,
    pub ward_id: Uuid,
    /// Current responsibility; ward_id remains the immutable origin.
    pub service_ward_id: Uuid,
    pub route_version: i64,
    pub completed_at: Option<DateTime<Utc>>,
    pub completed_by_user_id: Option<Uuid>,
    pub cancelled_at: Option<DateTime<Utc>>,
    pub cancelled_by_user_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateNursingTaskRequest {
    /// When known, bind the reviewed patient to the selected admission before persistence.
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Uuid,
    pub task_type: NursingTaskType,
    pub due_at: DateTime<Utc>,
    pub assigned_to_user_id: Option<Uuid>,
    pub title: Option<String>,
    pub instruction: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct MedicationAdministrationListItem {
    pub scheduled_stock_policy: Option<crate::clinical::ScheduledStockPolicy>,
    pub dispensed_stock_quantity: Option<i64>,
    pub dispensed_stock_unit: Option<String>,
    pub prn_indication: Option<String>,
    pub prn_request_id: Option<Uuid>,
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub prescription_id: Option<Uuid>,
    pub medication_course_id: Option<Uuid>,
    pub pharmacy_fulfillment_id: Option<Uuid>,
    pub patient_code: String,
    pub patient_display_name: String,
    pub medication_name: String,
    pub dose: Option<String>,
    pub route: Option<String>,
    pub frequency: Option<String>,
    pub dose_sequence: Option<i32>,
    pub scheduled_at: DateTime<Utc>,
    pub administered_at: Option<DateTime<Utc>>,
    pub is_dispensed: bool,
    pub dispensed_at: Option<DateTime<Utc>>,
    pub status: MedicationAdministrationStatus,
    pub prescription_held: bool,
    pub reason_not_given: Option<String>,
    pub administration_notes: Option<String>,
    pub outcome_recorded_at: Option<DateTime<Utc>>,
    pub outcome_recorded_by_user_id: Option<Uuid>,
    pub outcome_recorded_by_display_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct MedicationAdministrationListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub scheduled_from: Option<DateTime<Utc>>,
    pub scheduled_before: Option<DateTime<Utc>>,
    pub status: Option<MedicationAdministrationStatus>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ScheduleMedicationAdministrationRequest {
    pub admission_case_id: Uuid,
    pub medication_name: String,
    pub dose: Option<String>,
    pub route: Option<String>,
    pub frequency: Option<String>,
    pub scheduled_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AdministerMedicationRequest {
    pub witness_user_id: Option<Uuid>,
    pub status: Option<MedicationAdministrationOutcome>,
    pub reason_not_given: Option<String>,
    pub administration_notes: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RecordMedicationOutcomeRequest {
    pub status: MedicationAdministrationOutcome,
    pub witness_user_id: Option<Uuid>,
    pub reason_not_given: Option<String>,
    pub administration_notes: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct HandoffListItem {
    pub id: Uuid,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub from_user_id: Uuid,
    pub to_user_id: Uuid,
    pub shift_label: String,
    pub status: HandoffStatus,
    pub created_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Default, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct HandoffListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub ward_id: Option<Uuid>,
    pub shift_label: Option<String>,
    pub status: Option<HandoffStatus>,
    pub created_from: Option<DateTime<Utc>>,
    pub created_before: Option<DateTime<Utc>>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateHandoffRequest {
    pub ward_id: Uuid,
    pub to_user_id: Uuid,
    pub shift_label: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct TreatmentSheetListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub sheet_date: NaiveDate,
    pub status: TreatmentSheetStatus,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Default, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct TreatmentSheetListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub id: Option<Uuid>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub ward_id: Option<Uuid>,
    pub sheet_date: Option<NaiveDate>,
    pub status: Option<TreatmentSheetStatus>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTreatmentSheetRequest {
    pub admission_case_id: Uuid,
    pub sheet_date: NaiveDate,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PatientVitalsListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub recorded_at: DateTime<Utc>,
    pub temperature_c: Option<f32>,
    pub systolic_bp: Option<i32>,
    pub diastolic_bp: Option<i32>,
    pub pulse: Option<i32>,
    pub respiratory_rate: Option<i32>,
    pub oxygen_saturation: Option<i32>,
    /// Optional contextual measurements. Included in the write receipt only.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schema(max_items = 7)]
    pub additional_observations: Vec<crate::clinical::ObservationReading>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct PatientVitalsListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub hours: Option<u16>,
    /// Current admission ward; these historical records have no ward snapshot.
    pub ward_id: Option<Uuid>,
    pub recorded_from: Option<DateTime<Utc>>,
    pub recorded_before: Option<DateTime<Utc>>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreatePatientVitalsRequest {
    /// When known, bind the reviewed patient to the selected admission before persistence.
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Uuid,
    pub recorded_at: DateTime<Utc>,
    pub temperature_c: Option<f32>,
    pub systolic_bp: Option<i32>,
    pub diastolic_bp: Option<i32>,
    pub pulse: Option<i32>,
    pub respiratory_rate: Option<i32>,
    pub oxygen_saturation: Option<i32>,
    /// Optional contextual measurements. Included in the write receipt only.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schema(max_items = 7)]
    pub additional_observations: Vec<crate::clinical::ObservationReading>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct NursingAlertListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub severity: NursingAlertSeverity,
    pub title: String,
    pub status: NursingAlertStatus,
    pub created_at: DateTime<Utc>,
    pub acknowledged_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Default, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct NursingAlertListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub ward_id: Option<Uuid>,
    pub status: Option<NursingAlertStatus>,
    pub severity: Option<NursingAlertSeverity>,
    /// Restrict the bounded page to high or critical alerts.
    pub critical_only: Option<bool>,
    pub created_from: Option<DateTime<Utc>>,
    pub created_before: Option<DateTime<Utc>>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateNursingAlertRequest {
    pub admission_case_id: Uuid,
    pub severity: NursingAlertSeverity,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct MonitoringEventListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub event_kind: MonitoringEventKind,
    pub summary: String,
    pub recorded_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Default, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MonitoringEventListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    /// Current admission ward; monitoring events have no historical ward snapshot.
    pub ward_id: Option<Uuid>,
    pub event_kind: Option<MonitoringEventKind>,
    pub recorded_from: Option<DateTime<Utc>>,
    pub recorded_before: Option<DateTime<Utc>>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateMonitoringEventRequest {
    pub admission_case_id: Uuid,
    pub event_kind: MonitoringEventKind,
    pub summary: String,
    pub recorded_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct FluidBalanceListItem {
    pub id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub recorded_at: DateTime<Utc>,
    pub intake_ml: i32,
    pub output_ml: i32,
    pub net_ml: i32,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct FluidBalanceListQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub recorded_from: Option<DateTime<Utc>>,
    pub recorded_before: Option<DateTime<Utc>>,
    pub descending: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct FluidBalanceSummaryQuery {
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub recorded_from: Option<DateTime<Utc>>,
    pub recorded_before: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct FluidBalanceSummary {
    pub entry_count: i64,
    pub total_intake_ml: i64,
    pub total_output_ml: i64,
    pub net_ml: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct FluidBalanceTrendPoint {
    pub date: NaiveDate,
    pub entry_count: i64,
    pub total_intake_ml: i64,
    pub total_output_ml: i64,
    pub net_ml: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateFluidBalanceEntryRequest {
    pub patient_id: Option<Uuid>,
    pub admission_case_id: Uuid,
    pub recorded_at: DateTime<Utc>,
    pub intake_ml: i32,
    pub output_ml: i32,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct WardStockRequestListItem {
    pub id: Uuid,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub requested_item: String,
    pub quantity_requested: i32,
    pub status: WardStockRequestStatus,
    pub requested_at: DateTime<Utc>,
    pub approved_at: Option<DateTime<Utc>>,
    pub fulfilled_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct CreateWardStockRequestRequest {
    pub ward_id: Uuid,
    pub requested_item: String,
    pub quantity_requested: i32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ward_board_get_query_preserves_patient_and_search_filters() {
        let ward_id = Uuid::from_u128(0x300);
        let patient_id = Uuid::from_u128(0x301);
        let query = WardBoardQuery::from(WardBoardGetQuery {
            cursor: None,
            limit: Some(10),
            ward_id: Some(ward_id),
            patient_id: Some(patient_id),
            search: Some("monitor".to_owned()),
            monitoring_filter: Some(WardBoardMonitoringFilter::Alerts),
            sort: Some(WardBoardSort::Attention),
        });

        assert_eq!(query.ward_id, Some(ward_id));
        assert_eq!(query.patient_id, Some(patient_id));
        assert_eq!(query.search.as_deref(), Some("monitor"));
        assert!(matches!(
            query.monitoring_filter,
            Some(WardBoardMonitoringFilter::Alerts)
        ));
        assert_eq!(query.sort, Some(WardBoardSort::Attention));
    }
}

/// One source-linked, explicitly indicated PRN dose, using a stable retry key.
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RequestPrnDoseRequest {
    pub prescription_id: Uuid,
    pub admission_case_id: Uuid,
    pub client_request_id: Uuid,
    pub indication: String,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct PrnOrdersQuery {
    pub admission_case_id: Uuid,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PrnOrderListItem {
    pub prescription_id: Uuid,
    pub patient_id: Uuid,
    pub medication_name: String,
    pub dose: String,
    pub route: String,
    pub prescribed_at: DateTime<Utc>,
    pub prn_policy: Option<crate::clinical::PrnPolicy>,
    pub pending_medication_administration_id: Option<Uuid>,
    pub pending_is_dispensed: Option<bool>,
    pub administered_in_last_24_hours: i64,
    pub last_administered_at: Option<DateTime<Utc>>,
    pub next_eligible_at: Option<DateTime<Utc>>,
    pub unavailable_reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PrnDoseRequestResult {
    pub prescription_id: Uuid,
    pub admission_case_id: Uuid,
    pub medication_administration_id: Uuid,
    pub pharmacy_fulfillment_id: Uuid,
    pub client_request_id: Uuid,
    pub created: bool,
}
