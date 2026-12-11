//! Exact whole-team changes to the unserved part of a published shift.
use super::{access, valid_text, write_error, Command, RosterError};
use crate::auth::{assurance::BusinessFactorActor, WebAuthnActor};
use crate::roster::{EntryRow, Tx, ENTRY_SELECT};
use crate::PgPool;
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::roster::{
    AmendRosterTeamCoverage, RosterCommandReceipt, RosterCommandResult, RosterEntry,
    RosterTeamCoverageReview, RosterTeamDraftMember, RosterTeamReplacement, MAX_TEAM_MEMBERS,
};
use sqlx::FromRow;
use std::time::Duration;
use uuid::Uuid;

#[derive(FromRow)]
struct PublishedShift {
    duty_type_id: Uuid,
    roster_date: NaiveDate,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    revision: i64,
    current_team_id: Uuid,
}

pub async fn team_coverage(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    shift_id: Uuid,
    replacement_team_id: Option<Uuid>,
) -> anyhow::Result<RosterTeamCoverageReview> {
    tokio::time::timeout(Duration::from_millis(1500), async {
        let mut tx = pool.begin().await?;
        access::begin_read(&mut tx, &mut actor, Some(department), true).await?;
        lock_claim(&mut tx, actor.facility_id, department, shift_id, false).await?;
        let shift = published_shift(&mut tx, actor.facility_id, department, shift_id).await?;
        let open: bool = sqlx::query_scalar("SELECT clock_timestamp()<$1")
            .bind(shift.ends_at)
            .fetch_one(&mut *tx)
            .await?;
        if !open {
            return Err(RosterError::Stale.into());
        }
        let entries = current_coverage(
            &mut tx,
            actor.facility_id,
            department,
            shift_id,
            shift.ends_at,
        )
        .await?;
        let replacement = match replacement_team_id {
            Some(team) => Some(
                replacement(
                    &mut tx,
                    actor.facility_id,
                    department,
                    team,
                    shift.roster_date,
                    false,
                )
                .await?,
            ),
            None => None,
        };
        access::finish_read(&mut tx, &actor, Some(department), true).await?;
        tx.commit().await?;
        Ok(RosterTeamCoverageReview {
            team_shift_id: shift_id,
            revision: shift.revision,
            entries,
            replacement,
        })
    })
    .await?
}

pub async fn amend_team_coverage(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    shift_id: Uuid,
    mut input: AmendRosterTeamCoverage,
) -> anyhow::Result<RosterCommandReceipt> {
    if shift_id.is_nil()
        || input.replacement_team_id.is_nil()
        || !(0..super::super::MAX_SAFE_VERSION).contains(&input.expected_revision)
        || !(1..=MAX_TEAM_MEMBERS as usize).contains(&input.members.len())
        || input.members.iter().any(|member| {
            member.membership_id.is_nil()
                || member.practitioner_id.is_nil()
                || !valid_text(&member.practitioner_name, 160)
        })
        || !valid_text(&input.reason, 255)
    {
        return Err(RosterError::Invalid.into());
    }
    input
        .members
        .sort_unstable_by_key(|member| member.practitioner_id);
    if input
        .members
        .windows(2)
        .any(|pair| pair[0].practitioner_id == pair[1].practitioner_id)
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin_with_budget(
        pool,
        actor,
        department,
        input.client_request_id,
        ("amend_team_coverage", department, shift_id, &input),
        true,
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let facility = command.actor.identity.facility_id;
    let actor_id = command.actor.identity.user_id;
    lock_claim(&mut command.tx, facility, department, shift_id, true).await?;
    let shift = published_shift(&mut command.tx, facility, department, shift_id).await?;
    if shift.revision != input.expected_revision {
        return Err(RosterError::Stale.into());
    }
    let ids = input
        .members
        .iter()
        .map(|member| member.practitioner_id)
        .collect::<Vec<_>>();
    let proposed = replacement(
        &mut command.tx,
        facility,
        department,
        input.replacement_team_id,
        shift.roster_date,
        true,
    )
    .await?;
    if proposed.members != input.members {
        return Err(RosterError::Stale.into());
    }
    let prior = current_coverage(
        &mut command.tx,
        facility,
        department,
        shift_id,
        shift.ends_at,
    )
    .await?;
    if shift.current_team_id == proposed.team_id
        && prior.len() == ids.len()
        && prior
            .iter()
            .all(|entry| ids.binary_search(&entry.practitioner_id).is_ok())
    {
        return Err(RosterError::Invalid.into());
    }
    let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *command.tx)
        .await?;
    let effective_at = now.max(shift.starts_at);
    if effective_at >= shift.ends_at || prior.iter().any(|entry| entry.starts_at > effective_at) {
        return Err(RosterError::Stale.into());
    }
    let revision = shift.revision + 1;
    let amendment = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO department_roster_team_amendments(id,facility_id,department_id,team_shift_id,replacement_team_id,
            revision,effective_at,recorded_at,actor_user_id,client_request_id,reason)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)"
    ).bind(amendment).bind(facility).bind(department).bind(shift_id).bind(proposed.team_id)
        .bind(revision).bind(effective_at).bind(now).bind(actor_id).bind(input.client_request_id)
        .bind(input.reason).execute(&mut *command.tx).await.map_err(write_error)?;
    let removed = sqlx::query(
        "DELETE FROM department_roster_practitioner_windows
        WHERE facility_id=$1 AND department_id=$2 AND team_shift_id=$3 AND starts_at>=$4",
    )
    .bind(facility)
    .bind(department)
    .bind(shift_id)
    .bind(effective_at)
    .execute(&mut *command.tx)
    .await
    .map_err(write_error)?;
    let shortened = sqlx::query("UPDATE department_roster_practitioner_windows SET ends_at=$4
        WHERE facility_id=$1 AND department_id=$2 AND team_shift_id=$3 AND starts_at<$4 AND ends_at>$4")
        .bind(facility).bind(department).bind(shift_id).bind(effective_at)
        .execute(&mut *command.tx).await.map_err(write_error)?;
    if removed.rows_affected() + shortened.rows_affected() != prior.len() as u64 {
        return Err(RosterError::Stale.into());
    }
    let memberships = proposed
        .members
        .iter()
        .map(|m| m.membership_id)
        .collect::<Vec<_>>();
    let projected = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO department_roster_team_amendment_members
            (id,facility_id,department_id,amendment_id,roster_membership_id,practitioner_id)
         SELECT gen_random_uuid(),$1,$2,$3,source.membership_id,source.practitioner_id
         FROM unnest($4::uuid[],$5::uuid[]) source(membership_id,practitioner_id) RETURNING id",
    )
    .bind(facility)
    .bind(department)
    .bind(amendment)
    .bind(memberships)
    .bind(ids)
    .fetch_all(&mut *command.tx)
    .await
    .map_err(write_error)?;
    let inserted = sqlx::query(
        "INSERT INTO department_roster_practitioner_windows
            (id,facility_id,department_id,duty_type_id,practitioner_id,team_shift_id,amendment_member_id,starts_at,ends_at)
         SELECT m.id,$1,$2,$4,m.practitioner_id,$5,m.id,$6,$7
         FROM department_roster_team_amendment_members m WHERE (m.facility_id,m.department_id,m.amendment_id)=($1,$2,$3)"
    ).bind(facility).bind(department).bind(amendment).bind(shift.duty_type_id).bind(shift_id)
        .bind(effective_at).bind(shift.ends_at).execute(&mut *command.tx).await.map_err(write_error)?;
    if inserted.rows_affected() != projected.len() as u64 {
        return Err(RosterError::Conflict.into());
    }
    let entries = command.load_entries(&projected).await?;
    if entries.len() != projected.len() {
        return Err(RosterError::Stale.into());
    }
    command
        .record(RosterCommandResult::AmendTeamCoverage {
            team_shift_id: shift_id,
            revision,
            effective_at,
            entries,
        })
        .await
}

async fn lock_claim(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    id: Uuid,
    write: bool,
) -> anyhow::Result<()> {
    let sql = if write {
        "SELECT team_shift_id FROM department_roster_team_shift_claims WHERE facility_id=$1
            AND department_id=$2 AND team_shift_id=$3 FOR UPDATE NOWAIT"
    } else {
        "SELECT team_shift_id FROM department_roster_team_shift_claims WHERE facility_id=$1
            AND department_id=$2 AND team_shift_id=$3 FOR SHARE NOWAIT"
    };
    sqlx::query_scalar::<_, Uuid>(sql)
        .bind(facility)
        .bind(department)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(write_error)?
        .ok_or(RosterError::NotFound)?;
    Ok(())
}

async fn published_shift(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    id: Uuid,
) -> anyhow::Result<PublishedShift> {
    sqlx::query_as(
        "SELECT g.duty_type_id,g.roster_date,g.starts_at,g.ends_at,
                COALESCE(last.revision,0) AS revision,COALESCE(last.replacement_team_id,g.team_id) AS current_team_id
         FROM department_roster_team_shifts g
         LEFT JOIN LATERAL (
             SELECT a.revision,a.replacement_team_id FROM department_roster_team_amendments a
             WHERE (a.facility_id,a.department_id,a.team_shift_id)=(g.facility_id,g.department_id,g.id)
             ORDER BY a.revision DESC LIMIT 1
         ) last ON TRUE
         WHERE (g.facility_id,g.department_id,g.id)=($1,$2,$3)
           AND EXISTS(SELECT 1 FROM department_roster_entries e WHERE e.team_shift_id=g.id AND e.status='published')"
    ).bind(facility).bind(department).bind(id).fetch_optional(&mut **tx).await?
        .ok_or_else(|| RosterError::NotFound.into())
}

async fn current_coverage(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    id: Uuid,
    end: DateTime<Utc>,
) -> anyhow::Result<Vec<RosterEntry>> {
    let sql=format!("{ENTRY_SELECT} AND e.team_shift_id=$3 AND e.status='published' AND e.ends_at=$4 ORDER BY e.id LIMIT $5");
    let rows = sqlx::query_as::<_, EntryRow>(&sql)
        .bind(facility)
        .bind(department)
        .bind(id)
        .bind(end)
        .bind(MAX_TEAM_MEMBERS + 1)
        .fetch_all(&mut **tx)
        .await?;
    if rows.is_empty() || rows.len() > MAX_TEAM_MEMBERS as usize {
        return Err(RosterError::Conflict.into());
    }
    rows.into_iter().map(TryInto::try_into).collect()
}

async fn replacement(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    team_id: Uuid,
    date: NaiveDate,
    retain: bool,
) -> anyhow::Result<RosterTeamReplacement> {
    let locking = if retain {
        " FOR SHARE OF m,p,s,u NOWAIT"
    } else {
        ""
    };
    let statement = format!(
        "SELECT t.name,m.id,m.practitioner_id,u.display_name,u.is_active
         FROM department_roster_teams t
         JOIN department_roster_memberships m ON (m.facility_id,m.department_id,m.team_id)=(t.facility_id,t.department_id,t.id)
         JOIN practitioner_profiles p ON (p.facility_id,p.id)=(m.facility_id,m.practitioner_id)
         JOIN staff_profiles s ON (s.facility_id,s.id)=(p.facility_id,p.staff_id)
         JOIN users u ON (u.facility_id,u.id)=(s.facility_id,s.user_id)
         WHERE (t.facility_id,t.department_id,t.id)=($1,$2,$3)
           AND m.effective_from<=$4 AND (m.effective_through IS NULL OR m.effective_through>=$4)
         ORDER BY m.practitioner_id,m.id LIMIT 101{locking}"
    );
    let rows = sqlx::query_as::<_, (String, Uuid, Uuid, String, bool)>(&statement)
        .bind(facility)
        .bind(department)
        .bind(team_id)
        .bind(date)
        .fetch_all(&mut **tx)
        .await
        .map_err(write_error)?;
    if rows.len() == 101 {
        return Err(RosterError::Invalid.into());
    }
    let team_name = rows
        .first()
        .map(|row| row.0.clone())
        .ok_or(RosterError::NotFound)?;
    let members: Vec<_> = rows
        .into_iter()
        .filter(|row| row.4)
        .map(
            |(_, membership_id, practitioner_id, practitioner_name, _)| RosterTeamDraftMember {
                membership_id,
                practitioner_id,
                practitioner_name,
            },
        )
        .collect();
    if members.is_empty() {
        return Err(RosterError::NotFound.into());
    }
    if members.len() > MAX_TEAM_MEMBERS as usize {
        return Err(RosterError::Invalid.into());
    }
    Ok(RosterTeamReplacement {
        team_id,
        team_name,
        members,
    })
}
