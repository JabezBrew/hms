use super::{access, Cursor, DutyTypeRow, EntryRow, RosterError, ENTRY_SELECT};
use crate::auth::WebAuthnActor;
use crate::{codec, PgPool};
use chrono::{DateTime, Duration, Utc};
use hms_domain::roster::{
    RosterDutyType, RosterEntry, RosterPractitioner, RosterStatus, RosterUnit, MAX_WINDOW_DAYS,
};
use uuid::Uuid;

fn page(cursor: Cursor, fetch_limit: i64) -> anyhow::Result<(Option<DateTime<Utc>>, Option<Uuid>)> {
    if !(1..=101).contains(&fetch_limit) {
        return Err(RosterError::Invalid.into());
    }
    Ok(cursor.map_or((None, None), |(at, id)| (Some(at), Some(id))))
}

pub async fn units(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    manage_only: bool,
    cursor: Cursor,
    fetch_limit: i64,
) -> anyhow::Result<Vec<RosterUnit>> {
    let (at, id) = page(cursor, fetch_limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, None, manage_only).await?;
    let statement = format!(
        "{} SELECT d.id,d.name,d.created_at,scope.can_manage FROM organization_units d
         CROSS JOIN LATERAL (
             SELECT count(*) > 0 AS can_view,
                    COALESCE(bool_or(g.permission_code='roster.manage'),false) AS can_manage
             FROM roster_grants g WHERE g.department_id IS NULL OR g.department_id=d.id
         ) scope
         WHERE d.facility_id=$1 AND d.unit_type='department' AND d.is_active AND scope.can_view
           AND (NOT $3 OR scope.can_manage) AND ($4::timestamptz IS NULL OR (d.created_at,d.id)>($4,$5))
         ORDER BY d.created_at,d.id LIMIT $6",
        access::GRANTS
    );
    let rows: Vec<(Uuid, String, DateTime<Utc>, bool)> = sqlx::query_as(&statement)
        .bind(actor.facility_id)
        .bind(actor.user_id)
        .bind(manage_only)
        .bind(at)
        .bind(id)
        .bind(fetch_limit)
        .fetch_all(&mut *tx)
        .await?;
    access::finish_units(&mut tx, &actor, &rows, manage_only).await?;
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, created_at, can_manage)| RosterUnit {
            id,
            name,
            created_at,
            can_view: true,
            can_manage,
        })
        .collect())
}

pub async fn practitioners(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    search: Option<&str>,
    cursor: Cursor,
    fetch_limit: i64,
) -> anyhow::Result<Vec<RosterPractitioner>> {
    let search = search.map(str::trim).filter(|s| !s.is_empty());
    if search.is_some_and(|s| s.chars().count() > 80 || s.chars().any(char::is_control)) {
        return Err(RosterError::Invalid.into());
    }
    let pattern = search.map(|s| {
        format!(
            "%{}%",
            s.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        )
    });
    let (at, id) = page(cursor, fetch_limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), true).await?;
    let rows: Vec<(Uuid, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT p.id,u.display_name,p.created_at FROM practitioner_profiles p
         JOIN staff_profiles s ON (s.facility_id,s.id)=(p.facility_id,p.staff_id)
         JOIN users u ON (u.facility_id,u.id)=(s.facility_id,s.user_id) AND u.is_active
         WHERE p.facility_id=$1 AND ($2::text IS NULL OR u.display_name ILIKE $2)
           AND ($3::timestamptz IS NULL OR (p.created_at,p.id)>($3,$4))
         ORDER BY p.created_at,p.id LIMIT $5",
    )
    .bind(actor.facility_id)
    .bind(pattern)
    .bind(at)
    .bind(id)
    .bind(fetch_limit)
    .fetch_all(&mut *tx)
    .await?;
    access::finish_read(&mut tx, &actor, Some(department), true).await?;
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|(id, display_name, created_at)| RosterPractitioner {
            id,
            display_name,
            created_at,
        })
        .collect())
}

pub async fn duty_types(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    cursor: Cursor,
    fetch_limit: i64,
) -> anyhow::Result<Vec<RosterDutyType>> {
    let (at, id) = page(cursor, fetch_limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), false).await?;
    let rows = sqlx::query_as::<_, DutyTypeRow>(
        "SELECT id,department_id,code,name,category,created_at FROM department_roster_duty_types
         WHERE facility_id=$1 AND department_id=$2
           AND ($3::timestamptz IS NULL OR (created_at,id)>($3,$4))
         ORDER BY created_at,id LIMIT $5",
    )
    .bind(actor.facility_id)
    .bind(department)
    .bind(at)
    .bind(id)
    .bind(fetch_limit)
    .fetch_all(&mut *tx)
    .await?;
    access::finish_read(&mut tx, &actor, Some(department), false).await?;
    tx.commit().await?;
    rows.into_iter().map(TryInto::try_into).collect()
}

#[allow(clippy::too_many_arguments)]
pub async fn entries(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    status: Option<RosterStatus>,
    cursor: Cursor,
    fetch_limit: i64,
) -> anyhow::Result<Vec<RosterEntry>> {
    if to <= from || to - from > Duration::days(MAX_WINDOW_DAYS) {
        return Err(RosterError::Invalid.into());
    }
    let manage = status != Some(RosterStatus::Published);
    let status = status.map(codec::encode).transpose()?;
    let (at, id) = page(cursor, fetch_limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), manage).await?;
    let statement = format!(
        "{ENTRY_SELECT} AND e.starts_at>$3-INTERVAL '26 hours' AND e.starts_at<$4 AND e.ends_at>$3
         AND ($5::text IS NULL OR e.status=$5)
         AND ($6::timestamptz IS NULL OR (e.starts_at,e.id)>($6,$7))
         ORDER BY e.starts_at,e.id LIMIT $8"
    );
    let rows = sqlx::query_as::<_, EntryRow>(&statement)
        .bind(actor.facility_id)
        .bind(department)
        .bind(from)
        .bind(to)
        .bind(status)
        .bind(at)
        .bind(id)
        .bind(fetch_limit)
        .fetch_all(&mut *tx)
        .await?;
    access::finish_read(&mut tx, &actor, Some(department), manage).await?;
    tx.commit().await?;
    rows.into_iter().map(TryInto::try_into).collect()
}

pub async fn entry(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    entry_id: Uuid,
) -> anyhow::Result<RosterEntry> {
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), false).await?;
    let can_manage = access::can_manage(&mut tx, &actor, department).await?;
    let current = sqlx::query_as::<_, EntryRow>(&format!(
        "{ENTRY_SELECT} AND e.id=$3 AND ($4 OR e.status='published')"
    ))
    .bind(actor.facility_id)
    .bind(department)
    .bind(entry_id)
    .bind(can_manage)
    .fetch_optional(&mut *tx)
    .await?;
    let row: RosterEntry = match current {
        Some(row) => row,
        None => {
            let history = ENTRY_SELECT.replace(
                "FROM department_roster_projected_entries e",
                "FROM department_roster_historical_entries e",
            );
            sqlx::query_as::<_, EntryRow>(&format!("{history} AND e.id=$3"))
                .bind(actor.facility_id)
                .bind(department)
                .bind(entry_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or(RosterError::NotFound)?
        }
    }
    .try_into()?;
    access::finish_read(
        &mut tx,
        &actor,
        Some(department),
        row.status == RosterStatus::Draft,
    )
    .await?;
    tx.commit().await?;
    Ok(row)
}

pub async fn on_duty(
    pool: &PgPool,
    mut actor: WebAuthnActor,
    department: Uuid,
    at: Option<DateTime<Utc>>,
    cursor: Cursor,
    fetch_limit: i64,
) -> anyhow::Result<Vec<RosterEntry>> {
    let (cursor_at, id) = page(cursor, fetch_limit)?;
    let mut tx = pool.begin().await?;
    access::begin_read(&mut tx, &mut actor, Some(department), false).await?;
    let at = match at {
        Some(at) => at,
        None => {
            sqlx::query_scalar("SELECT clock_timestamp()")
                .fetch_one(&mut *tx)
                .await?
        }
    };
    let statement = format!(
        "{ENTRY_SELECT} AND e.status='published' AND u.is_active
         AND e.starts_at>$3-INTERVAL '26 hours' AND e.starts_at<=$3 AND e.ends_at>$3
         AND ($4::timestamptz IS NULL OR (e.starts_at,e.id)>($4,$5))
         ORDER BY e.starts_at,e.id LIMIT $6"
    );
    let rows = sqlx::query_as::<_, EntryRow>(&statement)
        .bind(actor.facility_id)
        .bind(department)
        .bind(at)
        .bind(cursor_at)
        .bind(id)
        .bind(fetch_limit)
        .fetch_all(&mut *tx)
        .await?;
    access::finish_read(&mut tx, &actor, Some(department), false).await?;
    tx.commit().await?;
    rows.into_iter().map(TryInto::try_into).collect()
}
