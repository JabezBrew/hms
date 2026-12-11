use super::{RosterEntry, RosterEntryVersion};
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

pub const MAX_ROSTER_CSV_BYTES: usize = 16_384;
pub const MAX_TEAM_MEMBERS: i64 = 25;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct RosterTeam {
    pub id: Uuid,
    pub department_id: Uuid,
    pub code: String,
    pub name: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct RosterMembership {
    pub id: Uuid,
    pub department_id: Uuid,
    pub team_id: Option<Uuid>,
    pub practitioner_id: Uuid,
    pub practitioner_name: String,
    pub effective_from: NaiveDate,
    pub effective_through: Option<NaiveDate>,
    pub version: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct RosterTeamShift {
    pub id: Uuid,
    pub team_id: Uuid,
    pub team_name: String,
    pub roster_date: NaiveDate,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateRosterTeam {
    pub client_request_id: Uuid,
    pub code: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AddRosterMembership {
    pub client_request_id: Uuid,
    pub team_id: Option<Uuid>,
    pub practitioner_id: Uuid,
    pub effective_from: NaiveDate,
    pub effective_through: Option<NaiveDate>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EndRosterMembership {
    pub client_request_id: Uuid,
    pub expected_version: i64,
    pub effective_through: NaiveDate,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterLocalHours {
    pub starts_local: NaiveTime,
    pub ends_local: NaiveTime,
    pub is_24_hour: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterWeeklyTeam {
    /// Monday is zero, Sunday is six.
    pub weekday: u8,
    pub team_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "rule", rename_all = "snake_case", deny_unknown_fields)]
pub enum RosterRotation {
    Sequential {
        team_ids: Vec<Uuid>,
        weekdays: Vec<u8>,
    },
    FixedWeekly {
        assignments: Vec<RosterWeeklyTeam>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterCsvDutyHours {
    pub duty_type_id: Uuid,
    pub hours: RosterLocalHours,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum RosterTeamPlan {
    Rotation {
        duty_type_id: Uuid,
        from: NaiveDate,
        through: NaiveDate,
        utc_offset_minutes: i16,
        hours: RosterLocalHours,
        rotation: RosterRotation,
    },
    Csv {
        csv: String,
        utc_offset_minutes: i16,
        duty_hours: Vec<RosterCsvDutyHours>,
        skip_existing: bool,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterTeamDraftMember {
    pub membership_id: Uuid,
    pub practitioner_id: Uuid,
    pub practitioner_name: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterTeamDraftSlot {
    pub team_id: Uuid,
    pub team_name: String,
    pub duty_type_id: Uuid,
    pub duty_type_name: String,
    pub roster_date: NaiveDate,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub members: Vec<RosterTeamDraftMember>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterTeamDraftSkip {
    pub duty_type_id: Uuid,
    pub roster_date: NaiveDate,
    /// Rows from an uploaded CSV carry their one-based source line.
    pub line: Option<u16>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterTeamPreview {
    pub slots: Vec<RosterTeamDraftSlot>,
    pub skipped: Vec<RosterTeamDraftSkip>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ApplyRosterTeamPlan {
    pub client_request_id: Uuid,
    pub plan: RosterTeamPlan,
    pub reviewed: RosterTeamPreview,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RosterTeamDraft {
    pub team_shift_id: Uuid,
    pub entries: Vec<RosterEntry>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CancelRosterTeamDraft {
    pub client_request_id: Uuid,
    pub reason: String,
    pub entries: Vec<RosterEntryVersion>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RosterTeamReplacement {
    pub team_id: Uuid,
    pub team_name: String,
    pub members: Vec<RosterTeamDraftMember>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RosterTeamCoverageReview {
    pub team_shift_id: Uuid,
    pub revision: i64,
    pub entries: Vec<RosterEntry>,
    pub replacement: Option<RosterTeamReplacement>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AmendRosterTeamCoverage {
    pub client_request_id: Uuid,
    pub expected_revision: i64,
    pub replacement_team_id: Uuid,
    pub members: Vec<RosterTeamDraftMember>,
    pub reason: String,
}
