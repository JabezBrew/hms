use super::{access, valid_text, valid_version, write_error, Command, RosterError};
use crate::auth::{assurance::BusinessFactorActor, WebAuthnActor};
use crate::roster::{EntryRow, Tx, ENTRY_SELECT};
use crate::PgPool;
use chrono::NaiveDate;
use hms_domain::roster::{
    CancelRosterTeamDraft, RosterCommandReceipt, RosterCommandResult, RosterEntry, RosterStatus,
    RosterTeamDraft, MAX_TEAM_MEMBERS,
};
use sqlx::types::Json;
use std::time::Duration;
use uuid::Uuid;

pub async fn team_draft(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    team_shift: Uuid,
) -> anyhow::Result<RosterTeamDraft> {
    tokio::time::timeout(Duration::from_millis(1500), async {
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT set_config('lock_timeout','100ms',true),set_config('statement_timeout','1000ms',true)")
            .execute(&mut *tx).await?;
        access::begin_read(&mut tx, &mut actor, Some(department), true).await?;
        let entries = draft_entries(&mut tx, actor.facility_id, department, team_shift).await?;
        access::finish_read(&mut tx, &actor, Some(department), true).await?;
        tx.commit().await?;
        Ok(RosterTeamDraft { team_shift_id: team_shift, entries })
    }).await?
}

pub async fn cancel_team_draft(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    team_shift: Uuid,
    mut input: CancelRosterTeamDraft,
) -> anyhow::Result<RosterCommandReceipt> {
    if team_shift.is_nil()
        || !valid_text(&input.reason, 255)
        || !(1..=MAX_TEAM_MEMBERS as usize).contains(&input.entries.len())
        || input
            .entries
            .iter()
            .any(|entry| entry.id.is_nil() || !valid_version(entry.version))
    {
        return Err(RosterError::Invalid.into());
    }
    input.entries.sort_unstable_by_key(|entry| entry.id);
    if input
        .entries
        .windows(2)
        .any(|pair| pair[0].id == pair[1].id)
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        input.client_request_id,
        ("cancel_team_draft", department, team_shift, &input),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let facility = command.actor.identity.facility_id;
    let (duty, roster_date): (Uuid, NaiveDate) = sqlx::query_as(
        "SELECT duty_type_id,roster_date FROM department_roster_team_shift_claims
         WHERE facility_id=$1 AND department_id=$2 AND team_shift_id=$3 FOR UPDATE NOWAIT",
    )
    .bind(facility)
    .bind(department)
    .bind(team_shift)
    .fetch_optional(&mut *command.tx)
    .await
    .map_err(write_error)?
    .ok_or(RosterError::NotFound)?;
    let review = sqlx::query_as::<_, (Uuid, i64, String)>(
        "SELECT id,version,status FROM department_roster_entries
         WHERE facility_id=$1 AND department_id=$2 AND team_shift_id=$3
         ORDER BY id LIMIT $4 FOR UPDATE NOWAIT",
    )
    .bind(facility)
    .bind(department)
    .bind(team_shift)
    .bind(MAX_TEAM_MEMBERS + 1)
    .fetch_all(&mut *command.tx)
    .await
    .map_err(write_error)?;
    if review.len() != input.entries.len()
        || review
            .iter()
            .zip(&input.entries)
            .any(|((id, version, status), expected)| {
                *id != expected.id || *version != expected.version || status != "draft"
            })
    {
        return Err(RosterError::Stale.into());
    }
    let ids: Vec<_> = review.into_iter().map(|(id, _, _)| id).collect();
    let entries = command.load_entries(&ids).await?;
    if entries.len() != ids.len() {
        return Err(RosterError::Stale.into());
    }
    sqlx::query("INSERT INTO department_roster_team_draft_cancellations(team_shift_id,facility_id,department_id,duty_type_id,
        roster_date,client_request_id,actor_user_id,reviewed_entries,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(team_shift).bind(facility).bind(department).bind(duty).bind(roster_date)
        .bind(input.client_request_id).bind(command.actor.identity.user_id).bind(Json(&input.entries)).bind(input.reason)
        .execute(&mut *command.tx).await.map_err(write_error)?;
    let removed = sqlx::query(
        "DELETE FROM department_roster_entries WHERE facility_id=$1 AND department_id=$2
        AND team_shift_id=$3 AND status='draft' AND id=ANY($4)",
    )
    .bind(facility)
    .bind(department)
    .bind(team_shift)
    .bind(ids.as_slice())
    .execute(&mut *command.tx)
    .await
    .map_err(write_error)?;
    if removed.rows_affected() != ids.len() as u64 {
        return Err(RosterError::Stale.into());
    }
    sqlx::query("DELETE FROM department_roster_team_shift_claims WHERE facility_id=$1 AND department_id=$2 AND team_shift_id=$3")
        .bind(facility).bind(department).bind(team_shift).execute(&mut *command.tx).await.map_err(write_error)?;
    command
        .record(RosterCommandResult::CancelTeamDraft {
            team_shift_id: team_shift,
            entries,
        })
        .await
}

async fn draft_entries(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    team_shift: Uuid,
) -> anyhow::Result<Vec<RosterEntry>> {
    let statement=format!(
        "{ENTRY_SELECT} AND e.team_shift_id=$3
            AND EXISTS(SELECT 1 FROM department_roster_team_shift_claims c
                WHERE (c.facility_id,c.department_id,c.team_shift_id)=(e.facility_id,e.department_id,e.team_shift_id))
         ORDER BY e.id LIMIT $4"
    );
    let rows: Vec<RosterEntry> = sqlx::query_as::<_, EntryRow>(&statement)
        .bind(facility)
        .bind(department)
        .bind(team_shift)
        .bind(MAX_TEAM_MEMBERS + 1)
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .map(TryInto::try_into)
        .collect::<anyhow::Result<_>>()?;
    if rows.is_empty()
        || rows.len() > MAX_TEAM_MEMBERS as usize
        || rows.iter().any(|entry| entry.status != RosterStatus::Draft)
    {
        return Err(RosterError::NotFound.into());
    }
    Ok(rows)
}
