//! Facility-scoped department roster persistence and command receipts.

mod access;
mod commands;
mod reads;

pub use commands::teams::{
    add_membership, amend_team_coverage, apply_team_plan, cancel_team_draft, create_team,
    end_membership, memberships, preview_team_plan, team_coverage, team_draft, teams,
};
pub use commands::{create_duty_type, create_entry, override_entry, publish, receipt};
pub use reads::{duty_types, entries, entry, on_duty, practitioners, units};

use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::roster::{RosterDutyType, RosterEntry, RosterTeamShift};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::codec;

type Tx<'a> = Transaction<'a, Postgres>;
type Cursor = Option<(DateTime<Utc>, Uuid)>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RosterError {
    Invalid,
    Denied,
    NotFound,
    Conflict,
    Stale,
    Overlap,
}

impl std::fmt::Display for RosterError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Invalid => "The reviewed roster input is invalid.",
            Self::Denied => "Current department roster authority is required.",
            Self::NotFound => "The department roster record is unavailable.",
            Self::Conflict => "The roster conflicts with an existing record or command.",
            Self::Stale => "The reviewed roster entry has changed.",
            Self::Overlap => {
                "Published duty windows cannot overlap for the same duty or practitioner."
            }
        })
    }
}

impl std::error::Error for RosterError {}

fn write_error(error: sqlx::Error) -> anyhow::Error {
    let database = error.as_database_error();
    let code = database.and_then(|database| database.code().map(|code| code.into_owned()));
    let exact_start = database.and_then(|database| database.constraint())
        == Some("department_roster_distinct_duty_start_excl");
    match code.as_deref() {
        Some("23P01") if exact_start => RosterError::Conflict.into(),
        Some("23P01") => RosterError::Overlap.into(),
        Some("23505" | "40P01" | "55P03") => RosterError::Conflict.into(),
        _ => error.into(),
    }
}

const ENTRY_SELECT: &str = r#"
    SELECT e.id,e.department_id,e.duty_type_id,d.name AS duty_type_name,
        d.category AS duty_type_category,e.practitioner_id,u.display_name AS practitioner_name,
        e.starts_at,e.ends_at,e.status,e.version,e.published_at,e.source,
        g.id AS team_shift_id,COALESCE(e.amendment_team_id,g.team_id) AS team_id,t.name AS team_name,g.roster_date
    FROM department_roster_projected_entries e
    JOIN department_roster_duty_types d ON (d.facility_id,d.department_id,d.id) =
        (e.facility_id,e.department_id,e.duty_type_id)
    JOIN practitioner_profiles p ON (p.facility_id,p.id) = (e.facility_id,e.practitioner_id)
    JOIN staff_profiles s ON (s.facility_id,s.id) = (p.facility_id,p.staff_id)
    JOIN users u ON (u.facility_id,u.id) = (s.facility_id,s.user_id)
    LEFT JOIN department_roster_team_shifts g ON (g.facility_id,g.department_id,g.id)=
        (e.facility_id,e.department_id,e.team_shift_id)
    LEFT JOIN department_roster_teams t ON (t.facility_id,t.department_id,t.id)=
        (g.facility_id,g.department_id,COALESCE(e.amendment_team_id,g.team_id))
    WHERE e.facility_id=$1 AND e.department_id=$2
"#;

#[derive(FromRow)]
struct EntryRow {
    id: Uuid,
    department_id: Uuid,
    duty_type_id: Uuid,
    duty_type_name: String,
    duty_type_category: String,
    practitioner_id: Uuid,
    practitioner_name: String,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    status: String,
    version: i64,
    published_at: Option<DateTime<Utc>>,
    source: String,
    team_shift_id: Option<Uuid>,
    team_id: Option<Uuid>,
    team_name: Option<String>,
    roster_date: Option<NaiveDate>,
}

impl TryFrom<EntryRow> for RosterEntry {
    type Error = anyhow::Error;

    fn try_from(row: EntryRow) -> anyhow::Result<Self> {
        let team_shift = match (
            row.team_shift_id,
            row.team_id,
            row.team_name,
            row.roster_date,
        ) {
            (Some(id), Some(team_id), Some(team_name), Some(roster_date)) => {
                Some(RosterTeamShift {
                    id,
                    team_id,
                    team_name,
                    roster_date,
                })
            }
            (None, None, None, None) => None,
            _ => return Err(RosterError::Conflict.into()),
        };
        Ok(Self {
            id: row.id,
            department_id: row.department_id,
            duty_type_id: row.duty_type_id,
            duty_type_name: row.duty_type_name,
            duty_type_category: codec::decode(&row.duty_type_category)?,
            practitioner_id: row.practitioner_id,
            practitioner_name: row.practitioner_name,
            starts_at: row.starts_at,
            ends_at: row.ends_at,
            status: codec::decode(&row.status)?,
            version: row.version,
            published_at: row.published_at,
            source: codec::decode(&row.source)?,
            team_shift,
        })
    }
}

#[derive(FromRow)]
struct DutyTypeRow {
    id: Uuid,
    department_id: Uuid,
    code: String,
    name: String,
    category: String,
    created_at: DateTime<Utc>,
}

impl TryFrom<DutyTypeRow> for RosterDutyType {
    type Error = anyhow::Error;

    fn try_from(row: DutyTypeRow) -> anyhow::Result<Self> {
        Ok(Self {
            id: row.id,
            department_id: row.department_id,
            code: row.code,
            name: row.name,
            category: codec::decode(&row.category)?,
            created_at: row.created_at,
        })
    }
}
