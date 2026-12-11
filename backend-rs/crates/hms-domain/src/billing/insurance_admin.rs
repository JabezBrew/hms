use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InsuranceRecordKind {
    Provider,
    Plan,
    PatientPolicy,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum InsuranceRecordFields {
    Provider {
        code: String,
        name: String,
        payer_type: String,
    },
    Plan {
        provider_id: Uuid,
        code: String,
        name: String,
        coverage_percentage: i32,
    },
    PatientPolicy {
        patient_id: Uuid,
        plan_id: Uuid,
        policy_number: String,
        member_id: Option<String>,
        subscriber_number: Option<String>,
        valid_from: NaiveDate,
        valid_until: Option<NaiveDate>,
    },
}

impl InsuranceRecordFields {
    pub fn kind(&self) -> InsuranceRecordKind {
        match self {
            Self::Provider { .. } => InsuranceRecordKind::Provider,
            Self::Plan { .. } => InsuranceRecordKind::Plan,
            Self::PatientPolicy { .. } => InsuranceRecordKind::PatientPolicy,
        }
    }

    pub fn patient_id(&self) -> Option<Uuid> {
        match self {
            Self::PatientPolicy { patient_id, .. } => Some(*patient_id),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InsuranceRecord {
    pub id: Uuid,
    pub version: i32,
    pub is_active: bool,
    pub fields: InsuranceRecordFields,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RecordInsuranceChangeRequest {
    pub client_request_id: Uuid,
    pub id: Option<Uuid>,
    pub expected_version: Option<i32>,
    pub is_active: bool,
    pub fields: InsuranceRecordFields,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct InsuranceChangeReceipt {
    pub client_request_id: Uuid,
    pub recorded_by_user_id: Uuid,
    pub reviewed_input: RecordInsuranceChangeRequest,
    pub result: InsuranceRecord,
}
