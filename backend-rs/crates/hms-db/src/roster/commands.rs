pub mod teams;

use super::{access, write_error, DutyTypeRow, EntryRow, RosterError, Tx, ENTRY_SELECT};
use crate::auth::assurance::BusinessFactorActor;
use crate::{codec, PgPool};
use chrono::Duration;
use hms_domain::roster::{
    CreateRosterDutyType, OverrideRosterEntry, PublishRoster, RosterCommandReceipt,
    RosterCommandResult, RosterEntry, SaveRosterEntry, MAX_PUBLISH_ENTRIES,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::types::Json;
use uuid::Uuid;

const MAX_SAFE_VERSION: i64 = 9_007_199_254_740_991;

struct Command {
    tx: Tx<'static>,
    actor: BusinessFactorActor,
    department: Uuid,
    request: Uuid,
    digest: Vec<u8>,
}

impl Command {
    async fn begin(
        pool: &PgPool,
        actor: BusinessFactorActor,
        department: Uuid,
        request: Uuid,
        reviewed: impl Serialize,
    ) -> anyhow::Result<Self> {
        Self::begin_with_budget(pool, actor, department, request, reviewed, false).await
    }

    async fn begin_with_budget(
        pool: &PgPool,
        mut actor: BusinessFactorActor,
        department: Uuid,
        request: Uuid,
        reviewed: impl Serialize,
        bounded: bool,
    ) -> anyhow::Result<Self> {
        if request.is_nil() || department.is_nil() {
            return Err(RosterError::Invalid.into());
        }
        let digest = Sha256::digest(serde_json::to_vec(&serde_json::to_value(reviewed)?)?).to_vec();
        let mut tx = pool.begin().await?;
        if bounded {
            crate::laboratory_catalog::budget(&mut tx).await?;
        }
        access::begin_write(&mut tx, &mut actor, department).await?;
        let department_locked: bool = sqlx::query_scalar(
            "SELECT pg_try_advisory_xact_lock(hashtextextended(
                'department-roster-write:' || $1::uuid::text || ':' || $2::uuid::text,0))",
        )
        .bind(actor.identity.facility_id)
        .bind(department)
        .fetch_one(&mut *tx)
        .await?;
        if !department_locked {
            return Err(RosterError::Conflict.into());
        }
        let locked = sqlx::query_scalar::<_, bool>(
            "SELECT pg_try_advisory_xact_lock(hashtextextended(
              'department-roster-command:' || $1::uuid::text || ':' || $2::uuid::text,0))",
        )
        .bind(actor.identity.facility_id)
        .bind(request)
        .fetch_one(&mut *tx)
        .await?;
        if !locked {
            return Err(RosterError::Conflict.into());
        }
        Ok(Self {
            tx,
            actor,
            department,
            request,
            digest,
        })
    }

    async fn replay(&mut self) -> anyhow::Result<Option<RosterCommandReceipt>> {
        let receipt = sqlx::query_as::<_, (Uuid, Uuid, Vec<u8>, Json<RosterCommandReceipt>)>(
            "SELECT actor_user_id,department_id,digest,receipt FROM department_roster_commands
             WHERE facility_id=$1 AND client_request_id=$2",
        )
        .bind(self.actor.identity.facility_id)
        .bind(self.request)
        .fetch_optional(&mut *self.tx)
        .await?;
        match receipt {
            None => Ok(None),
            Some((actor, department, digest, receipt))
                if actor == self.actor.identity.user_id
                    && department == self.department
                    && digest == self.digest =>
            {
                Ok(Some(receipt.0))
            }
            Some(_) => Err(RosterError::Conflict.into()),
        }
    }

    async fn finish(
        mut self,
        receipt: RosterCommandReceipt,
    ) -> anyhow::Result<RosterCommandReceipt> {
        access::finish_write(&mut self.tx, &self.actor, self.department).await?;
        self.tx.commit().await.map_err(write_error)?;
        Ok(receipt)
    }

    async fn record(mut self, result: RosterCommandResult) -> anyhow::Result<RosterCommandReceipt> {
        let event = match &result {
            RosterCommandResult::CreateDutyType { .. } => "roster.duty_type.create",
            RosterCommandResult::CreateEntry { .. } => "roster.entry.create",
            RosterCommandResult::Publish { .. } => "roster.publish",
            RosterCommandResult::OverrideEntry { .. } => "roster.entry.override",
            RosterCommandResult::CreateTeam { .. } => "roster.team.create",
            RosterCommandResult::AddMembership { .. } => "roster.membership.add",
            RosterCommandResult::EndMembership { .. } => "roster.membership.end",
            RosterCommandResult::ApplyTeamPlan { .. } => "roster.team_plan.apply",
            RosterCommandResult::CancelTeamDraft { .. } => "roster.team_draft.cancel",
            RosterCommandResult::AmendTeamCoverage { .. } => "roster.team_coverage.amend",
        };
        let recorded_at = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&mut *self.tx)
            .await?;
        let receipt = RosterCommandReceipt {
            client_request_id: self.request,
            department_id: self.department,
            recorded_at,
            result,
        };
        sqlx::query(
            "INSERT INTO department_roster_commands(facility_id,department_id,client_request_id,
                actor_user_id,digest,receipt,recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        )
        .bind(self.actor.identity.facility_id)
        .bind(self.department)
        .bind(self.request)
        .bind(self.actor.identity.user_id)
        .bind(&self.digest)
        .bind(Json(&receipt))
        .bind(recorded_at)
        .execute(&mut *self.tx)
        .await
        .map_err(write_error)?;
        sqlx::query(
            "INSERT INTO audit_events(id,facility_id,actor_user_id,request_id,event_type,
               resource_type,resource_id,metadata)
             VALUES (gen_random_uuid(),$1,$2,$3,$4,'department_roster',$5,'{}'::jsonb)",
        )
        .bind(self.actor.identity.facility_id)
        .bind(self.actor.identity.user_id)
        .bind(&self.actor.identity.request_id)
        .bind(event)
        .bind(self.department)
        .execute(&mut *self.tx)
        .await?;
        self.finish(receipt).await
    }

    async fn retain_practitioners(&mut self, practitioner_ids: &[Uuid]) -> anyhow::Result<()> {
        // Avoid waiting on other user/source writers with live authority and
        // network locks already retained. A conflicted command may be retried.
        let found = sqlx::query_scalar::<_, Uuid>(
            "SELECT p.id FROM practitioner_profiles p
             JOIN staff_profiles s ON (s.facility_id,s.id)=(p.facility_id,p.staff_id)
             JOIN users u ON (u.facility_id,u.id)=(s.facility_id,s.user_id) AND u.is_active
             WHERE p.facility_id=$1 AND p.id=ANY($2) ORDER BY p.id FOR SHARE OF p,s,u NOWAIT",
        )
        .bind(self.actor.identity.facility_id)
        .bind(practitioner_ids)
        .fetch_all(&mut *self.tx)
        .await
        .map_err(write_error)?;
        if found.len() != practitioner_ids.len() {
            return Err(RosterError::NotFound.into());
        }
        Ok(())
    }

    async fn load_entries(&mut self, ids: &[Uuid]) -> anyhow::Result<Vec<RosterEntry>> {
        sqlx::query_as::<_, EntryRow>(&format!(
            "{ENTRY_SELECT} AND e.id=ANY($3) ORDER BY e.starts_at,e.id"
        ))
        .bind(self.actor.identity.facility_id)
        .bind(self.department)
        .bind(ids)
        .fetch_all(&mut *self.tx)
        .await?
        .into_iter()
        .map(TryInto::try_into)
        .collect()
    }
}

pub async fn create_duty_type(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    input: CreateRosterDutyType,
) -> anyhow::Result<RosterCommandReceipt> {
    if input.code.is_empty()
        || input.code.len() > 40
        || !input
            .code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
        || !valid_text(&input.name, 120)
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        input.client_request_id,
        ("create_duty_type", department, &input),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let row = sqlx::query_as::<_, DutyTypeRow>(
        "INSERT INTO department_roster_duty_types(id,facility_id,department_id,code,name,category,created_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,department_id,code,name,category,created_at",
    )
    .bind(Uuid::new_v4())
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(input.code)
    .bind(input.name)
    .bind(codec::encode(input.category)?)
    .bind(command.actor.identity.user_id)
    .fetch_one(&mut *command.tx)
    .await
    .map_err(write_error)?;
    command
        .record(RosterCommandResult::CreateDutyType {
            duty_type: row.try_into()?,
        })
        .await
}

pub async fn create_entry(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    input: SaveRosterEntry,
) -> anyhow::Result<RosterCommandReceipt> {
    if input.duty_type_id.is_nil()
        || input.practitioner_id.is_nil()
        || input.ends_at <= input.starts_at
        || input.ends_at - input.starts_at > Duration::hours(26)
        || input.starts_at.timestamp_subsec_nanos() % 1000 != 0
        || input.ends_at.timestamp_subsec_nanos() % 1000 != 0
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        input.client_request_id,
        ("create_entry", department, &input),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    command
        .retain_practitioners(&[input.practitioner_id])
        .await?;
    let entry_id = Uuid::new_v4();
    let inserted = sqlx::query(
        "INSERT INTO department_roster_entries(id,facility_id,department_id,duty_type_id,
             practitioner_id,starts_at,ends_at,created_by_user_id)
         SELECT $1,d.facility_id,d.department_id,d.id,$5,$6,$7,$8
         FROM department_roster_duty_types d WHERE (d.facility_id,d.department_id,d.id)=($2,$3,$4)",
    )
    .bind(entry_id)
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(input.duty_type_id)
    .bind(input.practitioner_id)
    .bind(input.starts_at)
    .bind(input.ends_at)
    .bind(command.actor.identity.user_id)
    .execute(&mut *command.tx)
    .await
    .map_err(write_error)?;
    if inserted.rows_affected() != 1 {
        return Err(RosterError::NotFound.into());
    }
    let entry = command
        .load_entries(&[entry_id])
        .await?
        .pop()
        .ok_or(RosterError::NotFound)?;
    command
        .record(RosterCommandResult::CreateEntry { entry })
        .await
}

pub async fn publish(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    input: PublishRoster,
) -> anyhow::Result<RosterCommandReceipt> {
    if input.entries.is_empty()
        || input.entries.len() > MAX_PUBLISH_ENTRIES
        || input
            .entries
            .iter()
            .any(|entry| entry.id.is_nil() || !valid_version(entry.version))
    {
        return Err(RosterError::Invalid.into());
    }
    let mut reviewed = input.entries.clone();
    reviewed.sort_unstable_by_key(|entry| entry.id);
    if reviewed.windows(2).any(|pair| pair[0].id == pair[1].id) {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        input.client_request_id,
        ("publish", department, &input),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let ids: Vec<Uuid> = reviewed.iter().map(|entry| entry.id).collect();
    let rows = sqlx::query_as::<_, (Uuid, i64, Uuid)>(
        "SELECT id,version,practitioner_id FROM department_roster_entries
         WHERE facility_id=$1 AND department_id=$2 AND id=ANY($3) AND status='draft'
         ORDER BY id FOR UPDATE NOWAIT",
    )
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(&ids)
    .fetch_all(&mut *command.tx)
    .await
    .map_err(write_error)?;
    if rows.len() != reviewed.len()
        || rows
            .iter()
            .zip(&reviewed)
            .any(|((id, version, _), expected)| (*id, *version) != (expected.id, expected.version))
    {
        return Err(RosterError::Stale.into());
    }
    teams::validate_published_membership(&mut command, &ids).await?;
    let mut practitioners: Vec<Uuid> = rows
        .into_iter()
        .map(|(_, _, practitioner)| practitioner)
        .collect();
    practitioners.sort_unstable();
    practitioners.dedup();
    command.retain_practitioners(&practitioners).await?;
    sqlx::query(
        "UPDATE department_roster_entries SET status='published',version=version+1,
            published_by_user_id=$4,published_at=statement_timestamp()
         WHERE facility_id=$1 AND department_id=$2 AND id=ANY($3) AND status='draft'",
    )
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(&ids)
    .bind(command.actor.identity.user_id)
    .execute(&mut *command.tx)
    .await
    .map_err(write_error)?;
    let entries = command.load_entries(&ids).await?;
    command
        .record(RosterCommandResult::Publish { entries })
        .await
}

pub async fn override_entry(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    entry_id: Uuid,
    input: OverrideRosterEntry,
) -> anyhow::Result<RosterCommandReceipt> {
    if entry_id.is_nil()
        || input.practitioner_id.is_nil()
        || !valid_version(input.expected_version)
        || !valid_text(&input.reason, 255)
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        input.client_request_id,
        ("override_entry", department, entry_id, &input),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let (version, previous, team_shift) = sqlx::query_as::<_, (i64, Uuid, Option<Uuid>)>(
        "SELECT version,practitioner_id,team_shift_id FROM department_roster_entries
         WHERE facility_id=$1 AND department_id=$2 AND id=$3 FOR UPDATE NOWAIT",
    )
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(entry_id)
    .fetch_optional(&mut *command.tx)
    .await
    .map_err(write_error)?
    .ok_or(RosterError::NotFound)?;
    if version != input.expected_version {
        return Err(RosterError::Stale.into());
    }
    if team_shift.is_some() || previous == input.practitioner_id {
        return Err(RosterError::Invalid.into());
    }
    command
        .retain_practitioners(&[input.practitioner_id])
        .await?;
    let new_version: i64 = sqlx::query_scalar(
        "UPDATE department_roster_entries SET practitioner_id=$4,source='override',version=version+1
         WHERE facility_id=$1 AND department_id=$2 AND id=$3 RETURNING version",
    )
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(entry_id)
    .bind(input.practitioner_id)
    .fetch_one(&mut *command.tx)
    .await
    .map_err(write_error)?;
    sqlx::query(
        "INSERT INTO department_roster_overrides(facility_id,department_id,entry_id,entry_version,
           previous_practitioner_id,replacement_practitioner_id,changed_by_user_id,reason,changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp())",
    )
    .bind(command.actor.identity.facility_id)
    .bind(department)
    .bind(entry_id)
    .bind(new_version)
    .bind(previous)
    .bind(input.practitioner_id)
    .bind(command.actor.identity.user_id)
    .bind(input.reason)
    .execute(&mut *command.tx)
    .await
    .map_err(write_error)?;
    let entry = command
        .load_entries(&[entry_id])
        .await?
        .pop()
        .ok_or(RosterError::NotFound)?;
    command
        .record(RosterCommandResult::OverrideEntry { entry })
        .await
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    department: Uuid,
    request_id: Uuid,
) -> anyhow::Result<RosterCommandReceipt> {
    let mut tx = pool.begin().await?;
    crate::laboratory_catalog::budget(&mut tx).await?;
    access::begin_authority(&mut tx, &mut actor.identity, Some(department), true).await?;
    let receipt = sqlx::query_scalar::<_, Json<RosterCommandReceipt>>(
        "SELECT receipt FROM department_roster_commands
         WHERE facility_id=$1 AND department_id=$2 AND client_request_id=$3 AND actor_user_id=$4",
    )
    .bind(actor.identity.facility_id)
    .bind(department)
    .bind(request_id)
    .bind(actor.identity.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(RosterError::NotFound)?;
    access::finish_read(&mut tx, &actor.identity, Some(department), true).await?;
    tx.commit().await?;
    Ok(receipt.0)
}

fn valid_text(value: &str, max_chars: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= max_chars
        && !value.chars().any(char::is_control)
}

fn valid_version(version: i64) -> bool {
    (1..MAX_SAFE_VERSION).contains(&version)
}
