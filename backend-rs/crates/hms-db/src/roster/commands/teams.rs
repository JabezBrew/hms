mod amendments;
mod plan;
mod supersession;

pub use amendments::{amend_team_coverage, team_coverage};
pub use supersession::{cancel_team_draft, team_draft};

use super::{valid_text, valid_version, write_error, Command, RosterError};
use crate::auth::{assurance::BusinessFactorActor, WebAuthnActor};
use crate::roster::{access, Cursor, Tx};
use crate::{codec, PgPool};
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::roster::{
    AddRosterMembership, ApplyRosterTeamPlan, CreateRosterTeam, EndRosterMembership,
    RosterCommandReceipt, RosterCommandResult, RosterMembership, RosterSource, RosterTeam,
    RosterTeamPlan, RosterTeamPreview, MAX_PUBLISH_ENTRIES, MAX_ROSTER_CSV_BYTES,
};
use uuid::Uuid;

type TeamRow = (Uuid, Uuid, String, String, DateTime<Utc>);
type MembershipRow = (
    Uuid,
    Uuid,
    Option<Uuid>,
    Uuid,
    String,
    NaiveDate,
    Option<NaiveDate>,
    i64,
    DateTime<Utc>,
);

const MEMBERSHIP_SELECT: &str = r#"
    SELECT m.id,m.department_id,m.team_id,m.practitioner_id,u.display_name,
           m.effective_from,m.effective_through,m.version,m.created_at
    FROM department_roster_memberships m
    JOIN practitioner_profiles p ON (p.facility_id,p.id)=(m.facility_id,m.practitioner_id)
    JOIN staff_profiles s ON (s.facility_id,s.id)=(p.facility_id,p.staff_id)
    JOIN users u ON (u.facility_id,u.id)=(s.facility_id,s.user_id)
    WHERE m.facility_id=$1 AND m.department_id=$2
"#;

fn team((id, department_id, code, name, created_at): TeamRow) -> RosterTeam {
    RosterTeam {
        id,
        department_id,
        code,
        name,
        created_at,
    }
}

fn membership(
    (
        id,
        department_id,
        team_id,
        practitioner_id,
        practitioner_name,
        effective_from,
        effective_through,
        version,
        created_at,
    ): MembershipRow,
) -> RosterMembership {
    RosterMembership {
        id,
        department_id,
        team_id,
        practitioner_id,
        practitioner_name,
        effective_from,
        effective_through,
        version,
        created_at,
    }
}

fn cursor(cursor: Cursor, limit: i64) -> anyhow::Result<(Option<DateTime<Utc>>, Option<Uuid>)> {
    if !(1..=101).contains(&limit) {
        return Err(RosterError::Invalid.into());
    }
    Ok(cursor.map_or((None, None), |(at, id)| (Some(at), Some(id))))
}

pub async fn teams(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    page: Cursor,
    limit: i64,
) -> anyhow::Result<Vec<RosterTeam>> {
    let (at, id) = cursor(page, limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), false).await?;
    let rows = sqlx::query_as::<_, TeamRow>(
        "SELECT id,department_id,code,name,created_at FROM department_roster_teams
         WHERE facility_id=$1 AND department_id=$2
         AND ($3::timestamptz IS NULL OR (created_at,id)>($3,$4))
         ORDER BY created_at,id LIMIT $5",
    )
    .bind(actor.facility_id)
    .bind(department)
    .bind(at)
    .bind(id)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    access::finish_read(&mut tx, &actor, Some(department), false).await?;
    tx.commit().await?;
    Ok(rows.into_iter().map(team).collect())
}

pub async fn memberships(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    candidate_team: Option<Uuid>,
    page: Cursor,
    limit: i64,
) -> anyhow::Result<Vec<RosterMembership>> {
    let (at, id) = cursor(page, limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), true).await?;
    if let Some(id) = candidate_team {
        require_team(&mut tx, actor.facility_id, department, id).await?;
    }
    let rows = sqlx::query_as::<_, MembershipRow>(&format!(
        "{MEMBERSHIP_SELECT}
        AND ($3::uuid IS NULL OR m.team_id=$3)
        AND ($4::timestamptz IS NULL OR (m.created_at,m.id)>($4,$5))
        ORDER BY m.created_at,m.id LIMIT $6"
    ))
    .bind(actor.facility_id)
    .bind(department)
    .bind(candidate_team)
    .bind(at)
    .bind(id)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    access::finish_read(&mut tx, &actor, Some(department), true).await?;
    tx.commit().await?;
    Ok(rows.into_iter().map(membership).collect())
}

pub async fn create_team(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    body: CreateRosterTeam,
) -> anyhow::Result<RosterCommandReceipt> {
    if !valid_code(&body.code) || !valid_text(&body.name, 120) {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        body.client_request_id,
        ("create_team", department, &body),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let row=sqlx::query_as::<_,TeamRow>(
        "INSERT INTO department_roster_teams(id,facility_id,department_id,code,name,created_by_user_id)
         VALUES(gen_random_uuid(),$1,$2,$3,$4,$5) RETURNING id,department_id,code,name,created_at"
    ).bind(command.actor.identity.facility_id).bind(department).bind(body.code).bind(body.name)
        .bind(command.actor.identity.user_id).fetch_one(&mut *command.tx).await.map_err(write_error)?;
    command
        .record(RosterCommandResult::CreateTeam { team: team(row) })
        .await
}

pub async fn add_membership(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    body: AddRosterMembership,
) -> anyhow::Result<RosterCommandReceipt> {
    if body.practitioner_id.is_nil()
        || body
            .effective_through
            .is_some_and(|end| end < body.effective_from)
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        body.client_request_id,
        ("add_membership", department, &body),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let facility = command.actor.identity.facility_id;
    if let Some(id) = body.team_id {
        require_team(&mut command.tx, facility, department, id).await?;
    }
    command
        .retain_practitioners(&[body.practitioner_id])
        .await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO department_roster_memberships(id,facility_id,department_id,team_id,practitioner_id,
        effective_from,effective_through,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(id).bind(facility).bind(department).bind(body.team_id).bind(body.practitioner_id)
        .bind(body.effective_from).bind(body.effective_through).bind(command.actor.identity.user_id)
        .execute(&mut *command.tx).await.map_err(write_error)?;
    let row = load_membership(&mut command.tx, facility, department, id).await?;
    command
        .record(RosterCommandResult::AddMembership { membership: row })
        .await
}

pub async fn end_membership(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    membership_id: Uuid,
    body: EndRosterMembership,
) -> anyhow::Result<RosterCommandReceipt> {
    if membership_id.is_nil() || !valid_version(body.expected_version) {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        body.client_request_id,
        ("end_membership", department, membership_id, &body),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let facility = command.actor.identity.facility_id;
    let affected = sqlx::query(
        "UPDATE department_roster_memberships SET effective_through=$5,version=version+1
        WHERE facility_id=$1 AND department_id=$2 AND id=$3 AND version=$4
          AND effective_from<=$5 AND (effective_through IS NULL OR effective_through>$5)",
    )
    .bind(facility)
    .bind(department)
    .bind(membership_id)
    .bind(body.expected_version)
    .bind(body.effective_through)
    .execute(&mut *command.tx)
    .await
    .map_err(write_error)?;
    if affected.rows_affected() != 1 {
        return Err(RosterError::Stale.into());
    }
    let row = load_membership(&mut command.tx, facility, department, membership_id).await?;
    command
        .record(RosterCommandResult::EndMembership { membership: row })
        .await
}

async fn require_team(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    id: Uuid,
) -> anyhow::Result<()> {
    let found=sqlx::query_scalar::<_,Uuid>("SELECT id FROM department_roster_teams WHERE facility_id=$1 AND department_id=$2 AND id=$3 FOR SHARE NOWAIT")
        .bind(facility).bind(department).bind(id).fetch_optional(&mut **tx).await.map_err(write_error)?;
    found
        .ok_or(RosterError::NotFound)
        .map(|_| ())
        .map_err(Into::into)
}

async fn load_membership(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    id: Uuid,
) -> anyhow::Result<RosterMembership> {
    let row = sqlx::query_as::<_, MembershipRow>(&format!("{MEMBERSHIP_SELECT} AND m.id=$3"))
        .bind(facility)
        .bind(department)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(RosterError::NotFound)?;
    Ok(membership(row))
}

pub async fn preview_team_plan(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    body: RosterTeamPlan,
) -> anyhow::Result<RosterTeamPreview> {
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), true).await?;
    let preview = plan::resolve(&mut tx, actor.facility_id, department, &body).await?;
    access::finish_read(&mut tx, &actor, Some(department), true).await?;
    tx.commit().await?;
    Ok(preview)
}

pub async fn apply_team_plan(
    pool: &PgPool,
    actor: BusinessFactorActor,
    department: Uuid,
    body: ApplyRosterTeamPlan,
) -> anyhow::Result<RosterCommandReceipt> {
    let population = body
        .reviewed
        .slots
        .iter()
        .try_fold(0usize, |n, slot| n.checked_add(slot.members.len()));
    if !(1..=MAX_PUBLISH_ENTRIES).contains(&body.reviewed.slots.len())
        || body.reviewed.skipped.len() > MAX_PUBLISH_ENTRIES
        || !population.is_some_and(|n| (1..=MAX_PUBLISH_ENTRIES).contains(&n))
        || matches!(&body.plan, RosterTeamPlan::Csv{csv,..} if csv.len()>MAX_ROSTER_CSV_BYTES)
    {
        return Err(RosterError::Invalid.into());
    }
    let mut command = Command::begin(
        pool,
        actor,
        department,
        body.client_request_id,
        ("apply_team_plan", department, &body),
    )
    .await?;
    if let Some(saved) = command.replay().await? {
        return command.finish(saved).await;
    }
    let facility = command.actor.identity.facility_id;
    let user = command.actor.identity.user_id;
    let mut people = body
        .reviewed
        .slots
        .iter()
        .flat_map(|slot| slot.members.iter().map(|m| m.practitioner_id))
        .collect::<Vec<_>>();
    people.sort_unstable();
    people.dedup();
    command.retain_practitioners(&people).await?;
    let preview = plan::resolve(&mut command.tx, facility, department, &body.plan).await?;
    if preview != body.reviewed || preview.slots.is_empty() {
        return Err(RosterError::Stale.into());
    }
    let (source, offset) = match body.plan {
        RosterTeamPlan::Rotation {
            utc_offset_minutes, ..
        } => (RosterSource::Generated, utc_offset_minutes),
        RosterTeamPlan::Csv {
            utc_offset_minutes, ..
        } => (RosterSource::Imported, utc_offset_minutes),
    };
    let source = codec::encode(source)?;
    let mut entries = Vec::new();
    for slot in &preview.slots {
        let group = Uuid::new_v4();
        sqlx::query("INSERT INTO department_roster_team_shifts(id,facility_id,department_id,team_id,duty_type_id,
            roster_date,utc_offset_minutes,starts_at,ends_at,source,created_by_user_id)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)")
            .bind(group).bind(facility).bind(department).bind(slot.team_id).bind(slot.duty_type_id)
            .bind(slot.roster_date).bind(offset).bind(slot.starts_at).bind(slot.ends_at).bind(&source).bind(user)
            .execute(&mut *command.tx).await.map_err(write_error)?;
        let (members, practitioners): (Vec<_>, Vec<_>) = slot
            .members
            .iter()
            .map(|m| (m.membership_id, m.practitioner_id))
            .unzip();
        let ids=sqlx::query_scalar::<_,Uuid>("INSERT INTO department_roster_entries(id,facility_id,department_id,duty_type_id,
            practitioner_id,starts_at,ends_at,created_by_user_id,source,team_shift_id,roster_membership_id)
            SELECT gen_random_uuid(),$1,$2,$3,person.practitioner_id,$4,$5,$6,$7,$8,person.membership_id
            FROM unnest($9::uuid[],$10::uuid[]) AS person(membership_id,practitioner_id) RETURNING id")
            .bind(facility).bind(department).bind(slot.duty_type_id).bind(slot.starts_at).bind(slot.ends_at).bind(user)
            .bind(&source).bind(group).bind(members).bind(practitioners)
            .fetch_all(&mut *command.tx).await.map_err(write_error)?;
        entries.extend(ids);
    }
    let entries = command.load_entries(&entries).await?;
    command
        .record(RosterCommandResult::ApplyTeamPlan {
            entries,
            skipped: preview.skipped,
        })
        .await
}

/// Membership is recomputed for the shift's reviewed local day. Reject partial
/// team selection and members added, ended, or deactivated since draft creation.
pub(super) async fn validate_published_membership(
    command: &mut Command,
    ids: &[Uuid],
) -> anyhow::Result<()> {
    let valid:bool=sqlx::query_scalar(r#"
        WITH groups AS MATERIALIZED (
            SELECT DISTINCT s.id,s.team_id,s.roster_date
            FROM department_roster_entries r
            JOIN department_roster_team_shifts s ON s.id=r.team_shift_id
                AND s.facility_id=r.facility_id AND s.department_id=r.department_id
            WHERE r.facility_id=$1 AND r.department_id=$2 AND r.id=ANY($3)
        ),
        selected AS (
            SELECT r.team_shift_id,r.roster_membership_id,r.practitioner_id
            FROM department_roster_entries r JOIN groups g ON r.team_shift_id=g.id
            WHERE r.facility_id=$1 AND r.department_id=$2 AND r.id=ANY($3)
        ),
        candidates AS MATERIALIZED (
            SELECT g.id AS group_id,m.id AS membership_id,m.practitioner_id,u.is_active FROM groups g
            JOIN department_roster_memberships m ON m.facility_id=$1 AND m.department_id=$2
                AND m.team_id=g.team_id AND m.effective_from<=g.roster_date
                AND (m.effective_through IS NULL OR m.effective_through>=g.roster_date)
            JOIN practitioner_profiles p ON (p.facility_id,p.id)=(m.facility_id,m.practitioner_id)
            JOIN staff_profiles st ON (st.facility_id,st.id)=(p.facility_id,p.staff_id)
            JOIN users u ON (u.facility_id,u.id)=(st.facility_id,st.user_id)
            ORDER BY g.id,m.id LIMIT 2501 FOR SHARE OF m,p,st,u NOWAIT
        ),
        effective AS (
            SELECT group_id,membership_id,practitioner_id FROM candidates WHERE is_active
        )
        SELECT (SELECT count(*) FROM candidates)<=2500 AND NOT EXISTS (
            SELECT 1 FROM department_roster_entries e JOIN groups g ON e.team_shift_id=g.id
            WHERE e.facility_id=$1 AND e.department_id=$2 AND NOT (e.id=ANY($3))
        ) AND NOT EXISTS (TABLE selected EXCEPT TABLE effective)
          AND NOT EXISTS (TABLE effective EXCEPT TABLE selected)
    "#).bind(command.actor.identity.facility_id).bind(command.department).bind(ids)
        .fetch_one(&mut *command.tx).await.map_err(write_error)?;
    if !valid {
        return Err(RosterError::Stale.into());
    }
    Ok(())
}

fn valid_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 40
        && code.bytes().all(|byte| {
            byte.is_ascii_uppercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
        })
}
