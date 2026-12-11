//! Department duty coverage. A roster entry records a named practitioner's
//! shift independently of appointment availability and patient access.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

mod teams;
pub use teams::*;

pub const MAX_PUBLISH_ENTRIES: usize = 100;
pub const MAX_WINDOW_DAYS: i64 = 31;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RosterDutyCategory {
    Clinic,
    Ward,
    OnCall,
    Theatre,
    Admin,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RosterStatus {
    Draft,
    Published,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RosterSource {
    Manual,
    Override,
    Generated,
    Imported,
    Amendment,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct RosterDutyType {
    pub id: Uuid,
    pub department_id: Uuid,
    pub code: String,
    pub name: String,
    pub category: RosterDutyCategory,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RosterUnit {
    pub id: Uuid,
    pub name: String,
    pub created_at: DateTime<Utc>,
    pub can_view: bool,
    pub can_manage: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RosterPractitioner {
    pub id: Uuid,
    pub display_name: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct RosterEntry {
    pub id: Uuid,
    pub department_id: Uuid,
    pub duty_type_id: Uuid,
    pub duty_type_name: String,
    pub duty_type_category: RosterDutyCategory,
    pub practitioner_id: Uuid,
    pub practitioner_name: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub status: RosterStatus,
    pub version: i64,
    pub published_at: Option<DateTime<Utc>>,
    pub source: RosterSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_shift: Option<RosterTeamShift>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateRosterDutyType {
    pub client_request_id: Uuid,
    pub code: String,
    pub name: String,
    pub category: RosterDutyCategory,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveRosterEntry {
    pub client_request_id: Uuid,
    pub duty_type_id: Uuid,
    pub practitioner_id: Uuid,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RosterEntryVersion {
    pub id: Uuid,
    pub version: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PublishRoster {
    pub client_request_id: Uuid,
    /// Every item is a reviewed draft version. A stale item rejects the whole command.
    pub entries: Vec<RosterEntryVersion>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OverrideRosterEntry {
    pub client_request_id: Uuid,
    pub expected_version: i64,
    pub practitioner_id: Uuid,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum RosterCommandResult {
    CreateDutyType {
        duty_type: RosterDutyType,
    },
    CreateEntry {
        entry: RosterEntry,
    },
    Publish {
        entries: Vec<RosterEntry>,
    },
    OverrideEntry {
        entry: RosterEntry,
    },
    CreateTeam {
        team: RosterTeam,
    },
    AddMembership {
        membership: RosterMembership,
    },
    EndMembership {
        membership: RosterMembership,
    },
    AmendTeamCoverage {
        team_shift_id: Uuid,
        revision: i64,
        effective_at: DateTime<Utc>,
        entries: Vec<RosterEntry>,
    },
    CancelTeamDraft {
        team_shift_id: Uuid,
        entries: Vec<RosterEntry>,
    },
    ApplyTeamPlan {
        entries: Vec<RosterEntry>,
        skipped: Vec<RosterTeamDraftSkip>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RosterCommandReceipt {
    pub client_request_id: Uuid,
    pub department_id: Uuid,
    pub recorded_at: DateTime<Utc>,
    pub result: RosterCommandResult,
}
