use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::patient_handover::{
    HandoverNarrative, HandoverShift, PatientHandoverRevision, PatientHandoverStatus,
};

#[derive(Clone, Copy, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct OutpatientHandoverScope {
    pub patient_id: Uuid,
    pub visit_id: Uuid,
    pub encounter_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct OutpatientHandoverPageQuery {
    pub patient_id: Uuid,
    pub visit_id: Uuid,
    pub encounter_id: Uuid,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub include_voided: Option<bool>,
}

impl OutpatientHandoverPageQuery {
    pub fn scope(&self) -> OutpatientHandoverScope {
        OutpatientHandoverScope {
            patient_id: self.patient_id,
            visit_id: self.visit_id,
            encounter_id: self.encounter_id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RecordOutpatientHandoverRequest {
    pub client_request_id: Uuid,
    pub shift_date: NaiveDate,
    pub shift_type: HandoverShift,
    pub intended_recipient_user_id: Option<Uuid>,
    pub narrative: HandoverNarrative,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct OutpatientHandoverListItem {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub visit_id: Uuid,
    pub encounter_id: Uuid,
    pub author_user_id: Uuid,
    pub author_display_name: String,
    pub shift_date: NaiveDate,
    pub shift_type: HandoverShift,
    pub intended_recipient_user_id: Option<Uuid>,
    pub intended_recipient_display_name: Option<String>,
    pub status: PatientHandoverStatus,
    pub revision: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct OutpatientHandoverDetail {
    #[serde(flatten)]
    pub header: OutpatientHandoverListItem,
    pub current: PatientHandoverRevision,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct OutpatientHandoverReceipt {
    pub client_request_id: Uuid,
    pub handover: OutpatientHandoverDetail,
    pub replayed: bool,
}
