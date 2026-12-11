use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ConsentScope {
    InternalCareTeam,
    ReferralCoordination,
    BillingDisclosure,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ConsentGrantStatus {
    Active,
    Revoked,
    Expired,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ConsentGrantListItem {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub scope: ConsentScope,
    pub purpose: String,
    pub status: ConsentGrantStatus,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateConsentGrantRequest {
    pub patient_id: Uuid,
    pub scope: ConsentScope,
    pub purpose: String,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PatientConsentGrant {
    pub id: Uuid,
    pub scope: ConsentScope,
    pub purpose: String,
    pub status: ConsentGrantStatus,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreatePatientConsentGrantRequest {
    pub request_id: Uuid,
    pub scope: ConsentScope,
    #[schema(min_length = 1, max_length = 500)]
    pub purpose: String,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RevokePatientConsentGrantRequest {
    pub request_id: Uuid,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ConsentCommandKind {
    Grant,
    Revoke,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PatientConsentCommandReceipt {
    pub request_id: Uuid,
    pub kind: ConsentCommandKind,
    /// Whether this command created the grant or changed its revocation status.
    pub applied: bool,
    pub grant: PatientConsentGrant,
}
