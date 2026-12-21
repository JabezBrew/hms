use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, Utc};
use hms_domain::care::{AppointmentListItem, AppointmentStatus};
use hms_domain::scheduling::{
    AvailabilitySlot, BookableServiceListItem, BookableSessionListItem, BookableSessionMode,
    BookableSessionTemplateListItem, BookableUnitType, GenerateBookableSessionsResponse,
    SchedulingExceptionItem, SlotCapacity,
};
use sqlx::postgres::types::PgRange;
use sqlx::{FromRow, Postgres, QueryBuilder};
use std::collections::{BTreeMap, HashMap};
use std::ops::Bound;
use uuid::Uuid;

use crate::codec;
use crate::PgPool;

#[derive(Clone, Debug)]
pub struct SchedulingCursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Clone, Debug, Default)]
pub struct SessionFilters {
    pub date: Option<NaiveDate>,
    pub clinic_id: Option<Uuid>,
    pub service_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct TemplateFilters {
    pub clinic_id: Option<Uuid>,
    pub service_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct GenerateSessionFilters {
    pub template_id: Option<Uuid>,
    pub clinic_id: Option<Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct AvailabilityFilters {
    pub starts_at: DateTime<Utc>,
    pub ends_before: DateTime<Utc>,
    pub clinic_id: Option<Uuid>,
    pub service_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub limit: i64,
}

#[derive(Clone, Debug, Default)]
pub struct ExceptionFilters {
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_before: Option<DateTime<Utc>>,
    pub session_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
}

#[derive(Clone, Debug)]
pub struct NewBookableService {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub code: String,
    pub name: String,
    pub default_duration_minutes: i32,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewBookableSession {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub source_template_id: Option<Uuid>,
    pub clinic_id: Option<Uuid>,
    pub service_code: Option<String>,
    pub practitioner_user_id: Option<Uuid>,
    pub owner_type: BookableUnitType,
    pub owner_id: Option<Uuid>,
    pub name: String,
    pub mode: BookableSessionMode,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub slot_minutes: Option<i32>,
    pub capacity: i32,
    pub allow_overbooking: bool,
    pub overbook_limit: i32,
    pub created_by_user_id: Uuid,
    pub allowed_service_ids: Vec<Uuid>,
}

#[derive(Clone, Debug)]
pub struct NewBookableSessionTemplate {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub clinic_id: Option<Uuid>,
    pub service_code: Option<String>,
    pub practitioner_user_id: Option<Uuid>,
    pub owner_type: BookableUnitType,
    pub owner_id: Option<Uuid>,
    pub name: String,
    pub mode: BookableSessionMode,
    pub weekdays: Vec<i16>,
    pub starts_on: NaiveDate,
    pub ends_on: Option<NaiveDate>,
    pub start_time: NaiveTime,
    pub end_time: NaiveTime,
    pub slot_minutes: Option<i32>,
    pub capacity: i32,
    pub allow_overbooking: bool,
    pub overbook_limit: i32,
    pub created_by_user_id: Uuid,
    pub allowed_service_ids: Vec<Uuid>,
}

#[derive(Clone, Debug)]
pub struct NewSchedulingException {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub session_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub reason: String,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug, FromRow)]
struct BookableServiceRow {
    id: Uuid,
    code: String,
    name: String,
    default_duration_minutes: i32,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct BookableSessionRow {
    id: Uuid,
    source_template_id: Option<Uuid>,
    clinic_id: Option<Uuid>,
    service_code: Option<String>,
    practitioner_user_id: Option<Uuid>,
    owner_type: String,
    owner_id: Option<Uuid>,
    name: String,
    mode: String,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    slot_minutes: Option<i32>,
    capacity: i32,
    bookings: Vec<PgRange<DateTime<Utc>>>,
    blocks: Vec<PgRange<DateTime<Utc>>>,
    allow_overbooking: bool,
    overbook_limit: i32,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct BookableSessionTemplateRow {
    id: Uuid,
    clinic_id: Option<Uuid>,
    service_code: Option<String>,
    practitioner_user_id: Option<Uuid>,
    owner_type: String,
    owner_id: Option<Uuid>,
    name: String,
    mode: String,
    weekdays: Vec<i16>,
    starts_on: NaiveDate,
    ends_on: Option<NaiveDate>,
    start_time: NaiveTime,
    end_time: NaiveTime,
    slot_minutes: Option<i32>,
    capacity: i32,
    allow_overbooking: bool,
    overbook_limit: i32,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ExceptionWindowRow {
    id: Uuid,
    clinic_session_id: Option<Uuid>,
    practitioner_user_id: Option<Uuid>,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    reason: String,
    created_at: DateTime<Utc>,
}

pub async fn list_bookable_services(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<SchedulingCursor>,
    limit: i64,
) -> anyhow::Result<Vec<BookableServiceListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT id,
               code,
               name,
               default_duration_minutes,
               is_active,
               created_at
        FROM appointment_types
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND is_active = TRUE");

    if let Some(cursor) = cursor {
        query.push(" AND (created_at, id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY created_at ASC, id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query
        .build_query_as::<BookableServiceRow>()
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(bookable_service_from_row).collect())
}

pub async fn create_bookable_service(
    pool: &PgPool,
    service: NewBookableService,
) -> anyhow::Result<BookableServiceListItem> {
    if service.default_duration_minutes < 1 {
        anyhow::bail!("service default duration must be positive");
    }

    let row = sqlx::query_as::<_, BookableServiceRow>(
        r#"
        INSERT INTO appointment_types (
            id,
            facility_id,
            code,
            name,
            default_duration_minutes,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id,
                  code,
                  name,
                  default_duration_minutes,
                  is_active,
                  created_at
        "#,
    )
    .bind(service.id)
    .bind(service.facility_id)
    .bind(service.code)
    .bind(service.name)
    .bind(service.default_duration_minutes)
    .bind(service.created_by_user_id)
    .fetch_one(pool)
    .await?;

    Ok(bookable_service_from_row(row))
}

// Keep the list, availability and newly created session responses on one
// snapshot and the same rules. Like care::reserve_booking_time, an active
// booking in another session (or manually booked) occupies its practitioner.
// Return only intervals to this repository, never patient or exception detail.
macro_rules! session_projection {
    () => {
        r#"
        clinic_sessions.id,
        clinic_sessions.source_template_id,
        clinic_sessions.clinic_id,
        clinic_sessions.service_code,
        clinic_sessions.practitioner_user_id,
        clinic_sessions.owner_type,
        clinic_sessions.owner_id,
        clinic_sessions.name,
        clinic_sessions.mode,
        clinic_sessions.starts_at,
        clinic_sessions.ends_at,
        clinic_sessions.slot_minutes,
        clinic_sessions.capacity,
        ARRAY(
            SELECT tstzrange(a.starts_at, a.ends_at, '[)')
            FROM appointments a
            WHERE a.facility_id = clinic_sessions.facility_id
              AND a.clinic_session_id = clinic_sessions.id
              AND a.status IN ('scheduled', 'checked_in')
        ) AS bookings,
        ARRAY(
            SELECT tstzrange(b.starts_at, b.ends_at, '[)')
            FROM appointment_blocked_times b
            WHERE b.facility_id = clinic_sessions.facility_id
              AND b.starts_at < clinic_sessions.ends_at
              AND b.ends_at > clinic_sessions.starts_at
              AND (b.clinic_session_id = clinic_sessions.id
                   OR b.practitioner_user_id = clinic_sessions.practitioner_user_id)
            UNION ALL
            SELECT tstzrange(elsewhere.starts_at, elsewhere.ends_at, '[)')
            FROM appointments elsewhere
            WHERE elsewhere.facility_id = clinic_sessions.facility_id
              AND elsewhere.practitioner_user_id = clinic_sessions.practitioner_user_id
              AND elsewhere.clinic_session_id IS DISTINCT FROM clinic_sessions.id
              AND elsewhere.status IN ('scheduled', 'checked_in')
              AND elsewhere.starts_at < clinic_sessions.ends_at
              AND elsewhere.ends_at > clinic_sessions.starts_at
        ) AS blocks,
        clinic_sessions.allow_overbooking,
        clinic_sessions.overbook_limit,
        clinic_sessions.is_active,
        clinic_sessions.created_at
        "#
    };
}

pub async fn list_bookable_sessions(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<SchedulingCursor>,
    filters: SessionFilters,
    limit: i64,
) -> anyhow::Result<Vec<BookableSessionListItem>> {
    let mut query = bookable_session_query();
    query.push(" WHERE clinic_sessions.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND clinic_sessions.is_active = TRUE");
    apply_session_filters(&mut query, facility_id, filters);

    if let Some(cursor) = cursor {
        query.push(" AND (clinic_sessions.starts_at, clinic_sessions.id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY clinic_sessions.starts_at ASC, clinic_sessions.id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query
        .build_query_as::<BookableSessionRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(bookable_session_from_row).collect()
}

pub async fn create_bookable_session(
    pool: &PgPool,
    session: NewBookableSession,
) -> anyhow::Result<BookableSessionListItem> {
    if session.ends_at <= session.starts_at {
        anyhow::bail!("session end time must be after start time");
    }
    if session.capacity < 1 {
        anyhow::bail!("session capacity must be positive");
    }
    if let Some(slot_minutes) = session.slot_minutes {
        if slot_minutes < 1 {
            anyhow::bail!("slot duration must be positive");
        }
    }
    if session.overbook_limit < 0 {
        anyhow::bail!("overbook limit cannot be negative");
    }
    if matches!(session.mode, BookableSessionMode::FixedSlot) && session.slot_minutes.is_none() {
        anyhow::bail!("fixed-slot sessions require slot_minutes");
    }

    let mut transaction = pool.begin().await?;
    let mut types = session.allowed_service_ids.clone();
    if matches!(session.owner_type, BookableUnitType::Service) {
        types.push(
            session
                .owner_id
                .ok_or_else(|| anyhow::anyhow!("appointment_type_reference_unavailable"))?,
        );
    }
    crate::appointment_types::retain_active_types_tx(&mut transaction, session.facility_id, &types)
        .await?;
    let row = sqlx::query_as::<_, BookableSessionRow>(concat!(
        r#"
        INSERT INTO clinic_sessions (
            id,
            facility_id,
            source_template_id,
            clinic_id,
            service_code,
            practitioner_user_id,
            owner_type,
            owner_id,
            name,
            mode,
            starts_at,
            ends_at,
            slot_minutes,
            capacity,
            allow_overbooking,
            overbook_limit,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        RETURNING "#,
        session_projection!()
    ))
    .bind(session.id)
    .bind(session.facility_id)
    .bind(session.source_template_id)
    .bind(session.clinic_id)
    .bind(session.service_code)
    .bind(session.practitioner_user_id)
    .bind(codec::encode(session.owner_type)?)
    .bind(session.owner_id)
    .bind(session.name)
    .bind(codec::encode(session.mode)?)
    .bind(session.starts_at)
    .bind(session.ends_at)
    .bind(session.slot_minutes)
    .bind(session.capacity)
    .bind(session.allow_overbooking)
    .bind(session.overbook_limit)
    .bind(session.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    insert_session_allowed_services(
        &mut transaction,
        session.facility_id,
        session.id,
        &session.allowed_service_ids,
    )
    .await?;

    transaction.commit().await?;
    bookable_session_from_row(row)
}

pub async fn list_bookable_session_templates(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<SchedulingCursor>,
    filters: TemplateFilters,
    limit: i64,
) -> anyhow::Result<Vec<BookableSessionTemplateListItem>> {
    let mut query = bookable_session_template_query();
    query.push(" WHERE clinic_session_templates.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND clinic_session_templates.is_active = TRUE");
    apply_template_filters(&mut query, facility_id, filters);

    if let Some(cursor) = cursor {
        query.push(" AND (clinic_session_templates.created_at, clinic_session_templates.id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(
        " ORDER BY clinic_session_templates.created_at ASC, clinic_session_templates.id ASC LIMIT ",
    );
    query.push_bind(limit);

    let rows = query
        .build_query_as::<BookableSessionTemplateRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter()
        .map(bookable_session_template_from_row)
        .collect()
}

pub async fn create_bookable_session_template(
    pool: &PgPool,
    template: NewBookableSessionTemplate,
) -> anyhow::Result<BookableSessionTemplateListItem> {
    validate_template_shape(&template)?;

    let mut transaction = pool.begin().await?;
    let mut types = template.allowed_service_ids.clone();
    if matches!(template.owner_type, BookableUnitType::Service) {
        types.push(
            template
                .owner_id
                .ok_or_else(|| anyhow::anyhow!("appointment_type_reference_unavailable"))?,
        );
    }
    crate::appointment_types::retain_active_types_tx(
        &mut transaction,
        template.facility_id,
        &types,
    )
    .await?;
    let row = sqlx::query_as::<_, BookableSessionTemplateRow>(
        r#"
        INSERT INTO clinic_session_templates (
            id,
            facility_id,
            clinic_id,
            service_code,
            practitioner_user_id,
            owner_type,
            owner_id,
            name,
            mode,
            weekdays,
            starts_on,
            ends_on,
            start_time,
            end_time,
            slot_minutes,
            capacity,
            allow_overbooking,
            overbook_limit,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
        RETURNING id,
                  clinic_id,
                  service_code,
                  practitioner_user_id,
                  owner_type,
                  owner_id,
                  name,
                  mode,
                  weekdays,
                  starts_on,
                  ends_on,
                  start_time,
                  end_time,
                  slot_minutes,
                  capacity,
                  allow_overbooking,
                  overbook_limit,
                  is_active,
                  created_at
        "#,
    )
    .bind(template.id)
    .bind(template.facility_id)
    .bind(template.clinic_id)
    .bind(template.service_code)
    .bind(template.practitioner_user_id)
    .bind(codec::encode(template.owner_type)?)
    .bind(template.owner_id)
    .bind(template.name)
    .bind(codec::encode(template.mode)?)
    .bind(&template.weekdays)
    .bind(template.starts_on)
    .bind(template.ends_on)
    .bind(template.start_time)
    .bind(template.end_time)
    .bind(template.slot_minutes)
    .bind(template.capacity)
    .bind(template.allow_overbooking)
    .bind(template.overbook_limit)
    .bind(template.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    insert_template_allowed_services(
        &mut transaction,
        template.facility_id,
        template.id,
        &template.allowed_service_ids,
    )
    .await?;

    transaction.commit().await?;
    bookable_session_template_from_row(row)
}

pub async fn generate_bookable_sessions(
    pool: &PgPool,
    facility_id: Uuid,
    start_date: NaiveDate,
    end_date: NaiveDate,
    filters: GenerateSessionFilters,
    actor_user_id: Uuid,
) -> anyhow::Result<GenerateBookableSessionsResponse> {
    let mut transaction = pool.begin().await?;
    let templates =
        generation_templates(&mut transaction, facility_id, start_date, end_date, filters).await?;
    if templates.is_empty() {
        return Ok(GenerateBookableSessionsResponse {
            generated_count: 0,
            skipped_count: 0,
            sessions: Vec::new(),
        });
    }

    let template_ids: Vec<Uuid> = templates.iter().map(|template| template.id).collect();
    let allowed_services =
        template_allowed_services(&mut transaction, facility_id, &template_ids).await?;
    let mut types: Vec<Uuid> = allowed_services.values().flatten().copied().collect();
    for template in &templates {
        if matches!(template.owner_type, BookableUnitType::Service) {
            types.push(
                template
                    .owner_id
                    .ok_or_else(|| anyhow::anyhow!("appointment_type_reference_unavailable"))?,
            );
        }
    }
    crate::appointment_types::retain_active_types_tx(&mut transaction, facility_id, &types).await?;
    let mut generated = Vec::new();
    let mut skipped_count = 0_i64;

    for template in templates {
        let service_ids = allowed_services
            .get(&template.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let mut date = start_date;
        while date <= end_date {
            if template_applies_on(&template, date) {
                match insert_generated_session(
                    &mut transaction,
                    facility_id,
                    &template,
                    date,
                    service_ids,
                    actor_user_id,
                )
                .await?
                {
                    Some(session) => generated.push(session),
                    None => skipped_count += 1,
                }
            }
            let Some(next_date) = date.checked_add_days(Days::new(1)) else {
                break;
            };
            date = next_date;
        }
    }

    transaction.commit().await?;
    Ok(GenerateBookableSessionsResponse {
        generated_count: generated.len() as i64,
        skipped_count,
        sessions: generated,
    })
}

pub async fn cancel_bookable_session(
    pool: &PgPool,
    facility_id: Uuid,
    session_id: Uuid,
    actor_user_id: Uuid,
    reason: &str,
) -> anyhow::Result<Option<BookableSessionListItem>> {
    let reason = reason.trim();
    if reason.is_empty() {
        anyhow::bail!("session cancellation reason is required");
    }

    let mut transaction = pool.begin().await?;
    let row = sqlx::query_as::<_, BookableSessionRow>(
        r#"
        WITH updated AS (
            UPDATE clinic_sessions
            SET is_active = false,
                updated_at = now()
            WHERE facility_id = $1
              AND id = $2
              AND is_active = true
            RETURNING id,
                      source_template_id,
                      clinic_id,
                      service_code,
                      practitioner_user_id,
                      owner_type,
                      owner_id,
                      name,
                      mode,
                      starts_at,
                      ends_at,
                      slot_minutes,
                      capacity,
                      allow_overbooking,
                      overbook_limit,
                      is_active,
                      created_at
        )
        SELECT updated.id,
               updated.source_template_id,
               updated.clinic_id,
               updated.service_code,
               updated.practitioner_user_id,
               updated.owner_type,
               updated.owner_id,
               updated.name,
               updated.mode,
               updated.starts_at,
               updated.ends_at,
               updated.slot_minutes,
               updated.capacity,
               ARRAY[]::tstzrange[] AS bookings,
               ARRAY[]::tstzrange[] AS blocks,
               updated.allow_overbooking,
               updated.overbook_limit,
               updated.is_active,
               updated.created_at
        FROM updated
        "#,
    )
    .bind(facility_id)
    .bind(session_id)
    .fetch_optional(&mut *transaction)
    .await?;

    if row.is_some() {
        sqlx::query(
            r#"
            WITH cancelled AS (
                UPDATE appointments
                SET status = $3,
                    cancellation_reason = $4,
                    cancelled_at = now(),
                    cancelled_by_user_id = $5,
                    updated_at = now()
                WHERE facility_id = $1
                  AND clinic_session_id = $2
                  AND status = 'scheduled'
                RETURNING id
            )
            INSERT INTO appointment_history (
                id,
                facility_id,
                appointment_id,
                event_type,
                actor_user_id,
                reason
            )
            SELECT gen_random_uuid(),
                   $1,
                   cancelled.id,
                   'cancelled',
                   $5,
                   $4
            FROM cancelled
            "#,
        )
        .bind(facility_id)
        .bind(session_id)
        .bind(codec::encode(AppointmentStatus::Cancelled)?)
        .bind(reason)
        .bind(actor_user_id)
        .execute(&mut *transaction)
        .await?;
    }

    transaction.commit().await?;
    row.map(bookable_session_from_row).transpose()
}

pub async fn list_availability(
    pool: &PgPool,
    facility_id: Uuid,
    filters: AvailabilityFilters,
) -> anyhow::Result<Vec<AvailabilitySlot>> {
    let rows = availability_sessions(pool, facility_id, &filters).await?;
    build_availability_slots(rows, &filters)
}

pub async fn create_exception(
    pool: &PgPool,
    exception: NewSchedulingException,
) -> anyhow::Result<SchedulingExceptionItem> {
    if exception.ends_at <= exception.starts_at {
        anyhow::bail!("exception end time must be after start time");
    }
    let reason = exception.reason.trim();
    if reason.is_empty() {
        anyhow::bail!("exception reason is required");
    }
    let scope = match (exception.session_id, exception.practitioner_user_id) {
        (Some(_), None) => "session",
        (None, Some(_)) => "practitioner",
        _ => anyhow::bail!("exception must target exactly one session or practitioner"),
    };

    let mut transaction = pool.begin().await?;
    match (exception.session_id, exception.practitioner_user_id) {
        (Some(session), None) => {
            crate::care::load_clinic_session_for_update(
                &mut transaction,
                exception.facility_id,
                session,
            )
            .await?;
        }
        (None, Some(practitioner)) => {
            let active: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM users WHERE facility_id=$1 AND id=$2 AND is_active FOR UPDATE",
            )
            .bind(exception.facility_id)
            .bind(practitioner)
            .fetch_optional(&mut *transaction)
            .await?;
            if active.is_none() {
                anyhow::bail!("exception practitioner is not active in facility");
            }
        }
        _ => unreachable!("exception target validated above"),
    }
    let row = sqlx::query_as::<_, ExceptionWindowRow>(
        r#"
        INSERT INTO appointment_blocked_times (
            id,
            facility_id,
            scope,
            clinic_session_id,
            practitioner_user_id,
            starts_at,
            ends_at,
            reason,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id,
                  clinic_session_id,
                  practitioner_user_id,
                  starts_at,
                  ends_at,
                  reason,
                  created_at
        "#,
    )
    .bind(exception.id)
    .bind(exception.facility_id)
    .bind(scope)
    .bind(exception.session_id)
    .bind(exception.practitioner_user_id)
    .bind(exception.starts_at)
    .bind(exception.ends_at)
    .bind(reason)
    .bind(exception.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    transaction.commit().await?;
    Ok(exception_from_row(row))
}

pub async fn list_exceptions(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<SchedulingCursor>,
    filters: ExceptionFilters,
    limit: i64,
) -> anyhow::Result<Vec<SchedulingExceptionItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT id,
               clinic_session_id,
               practitioner_user_id,
               starts_at,
               ends_at,
               reason,
               created_at
        FROM appointment_blocked_times
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);

    if let Some(starts_at) = filters.starts_at {
        query.push(" AND ends_at > ");
        query.push_bind(starts_at);
    }
    if let Some(ends_before) = filters.ends_before {
        query.push(" AND starts_at < ");
        query.push_bind(ends_before);
    }
    if let Some(session_id) = filters.session_id {
        query.push(" AND clinic_session_id = ");
        query.push_bind(session_id);
    }
    if let Some(practitioner_user_id) = filters.practitioner_user_id {
        query.push(" AND practitioner_user_id = ");
        query.push_bind(practitioner_user_id);
    }
    if let Some(cursor) = cursor {
        query.push(" AND (starts_at, id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY starts_at ASC, id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query
        .build_query_as::<ExceptionWindowRow>()
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(exception_from_row).collect())
}

pub async fn bookable_service_exists(
    pool: &PgPool,
    facility_id: Uuid,
    service_id: Uuid,
) -> anyhow::Result<bool> {
    let exists: bool = hms_observability::observe_db_query(
        "scheduling.service.scalar_validation",
        sqlx::query_scalar(
            r#"
        SELECT EXISTS (
            SELECT 1
            FROM appointment_types
            WHERE facility_id = $1
              AND id = $2
              AND is_active = TRUE
        )
        "#,
        )
        .bind(facility_id)
        .bind(service_id)
        .fetch_one(pool),
    )
    .await?;
    Ok(exists)
}

/// Exact active/local set validation; duplicates and an explicit empty set keep
/// their existing meaning. Never publish a filtered subset of requested IDs.
pub async fn bookable_services_exist(
    pool: &PgPool,
    facility_id: Uuid,
    service_ids: &[Uuid],
) -> anyhow::Result<bool> {
    if service_ids.is_empty() {
        return Ok(true);
    }
    Ok(hms_observability::observe_db_query(
        "scheduling.services.exact_validation",
        sqlx::query_scalar(
            r#"
 SELECT count(*)=(SELECT count(DISTINCT requested.id) FROM unnest($2::uuid[])requested(id))
 FROM appointment_types WHERE facility_id=$1 AND id=ANY($2::uuid[]) AND is_active
 "#,
        )
        .bind(facility_id)
        .bind(service_ids)
        .fetch_one(pool),
    )
    .await?)
}

pub async fn bookable_session_exists(
    pool: &PgPool,
    facility_id: Uuid,
    session_id: Uuid,
) -> anyhow::Result<bool> {
    let exists: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM clinic_sessions
            WHERE facility_id = $1
              AND id = $2
              AND is_active = TRUE
        )
        "#,
    )
    .bind(facility_id)
    .bind(session_id)
    .fetch_one(pool)
    .await?;
    Ok(exists)
}

pub async fn active_organization_unit_exists(
    pool: &PgPool,
    facility_id: Uuid,
    unit_id: Uuid,
    unit_type: &str,
) -> anyhow::Result<bool> {
    let exists = sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM organization_units
            WHERE facility_id = $1
              AND id = $2
              AND unit_type = $3
              AND is_active = TRUE
        )
        "#,
    )
    .bind(facility_id)
    .bind(unit_id)
    .bind(unit_type)
    .fetch_one(pool)
    .await?;
    Ok(exists)
}

pub async fn record_manual_booking_history(
    pool: &PgPool,
    facility_id: Uuid,
    appointment_id: Uuid,
    actor_user_id: Uuid,
    reason: &str,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        INSERT INTO appointment_history (
            id,
            facility_id,
            appointment_id,
            event_type,
            actor_user_id,
            reason,
            new_starts_at,
            new_ends_at
        )
        VALUES ($1, $2, $3, 'manual_booked', $4, $5, $6, $7)
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(facility_id)
    .bind(appointment_id)
    .bind(actor_user_id)
    .bind(reason)
    .bind(starts_at)
    .bind(ends_at)
    .execute(pool)
    .await?;

    Ok(())
}

fn bookable_session_query() -> QueryBuilder<'static, Postgres> {
    QueryBuilder::new(concat!(
        "SELECT ",
        session_projection!(),
        " FROM clinic_sessions"
    ))
}

fn bookable_session_template_query() -> QueryBuilder<'static, Postgres> {
    QueryBuilder::new(
        r#"
        SELECT clinic_session_templates.id,
               clinic_session_templates.clinic_id,
               clinic_session_templates.service_code,
               clinic_session_templates.practitioner_user_id,
               clinic_session_templates.owner_type,
               clinic_session_templates.owner_id,
               clinic_session_templates.name,
               clinic_session_templates.mode,
               clinic_session_templates.weekdays,
               clinic_session_templates.starts_on,
               clinic_session_templates.ends_on,
               clinic_session_templates.start_time,
               clinic_session_templates.end_time,
               clinic_session_templates.slot_minutes,
               clinic_session_templates.capacity,
               clinic_session_templates.allow_overbooking,
               clinic_session_templates.overbook_limit,
               clinic_session_templates.is_active,
               clinic_session_templates.created_at
        FROM clinic_session_templates
        "#,
    )
}

fn apply_session_filters(
    query: &mut QueryBuilder<'static, Postgres>,
    facility_id: Uuid,
    filters: SessionFilters,
) {
    if let Some(date) = filters.date {
        let starts_at = date
            .and_hms_opt(0, 0, 0)
            .expect("valid midnight for schedule date")
            .and_utc();
        let ends_before = date
            .succ_opt()
            .and_then(|next_date| next_date.and_hms_opt(0, 0, 0))
            .expect("valid next-day midnight for schedule date")
            .and_utc();
        query.push(" AND clinic_sessions.starts_at < ");
        query.push_bind(ends_before);
        query.push(" AND clinic_sessions.ends_at > ");
        query.push_bind(starts_at);
    }
    if let Some(clinic_id) = filters.clinic_id {
        query.push(" AND clinic_sessions.clinic_id = ");
        query.push_bind(clinic_id);
    }
    if let Some(practitioner_user_id) = filters.practitioner_user_id {
        query.push(" AND clinic_sessions.practitioner_user_id = ");
        query.push_bind(practitioner_user_id);
    }
    if let Some(service_id) = filters.service_id {
        apply_service_filter(query, facility_id, service_id);
    }
}

fn apply_template_filters(
    query: &mut QueryBuilder<'static, Postgres>,
    facility_id: Uuid,
    filters: TemplateFilters,
) {
    if let Some(clinic_id) = filters.clinic_id {
        query.push(" AND clinic_session_templates.clinic_id = ");
        query.push_bind(clinic_id);
    }
    if let Some(practitioner_user_id) = filters.practitioner_user_id {
        query.push(" AND clinic_session_templates.practitioner_user_id = ");
        query.push_bind(practitioner_user_id);
    }
    if let Some(service_id) = filters.service_id {
        apply_template_service_filter(query, facility_id, service_id);
    }
}

fn apply_template_service_filter(
    query: &mut QueryBuilder<'static, Postgres>,
    facility_id: Uuid,
    service_id: Uuid,
) {
    query.push(
        r#" AND (
            NOT EXISTS (
                SELECT 1
                FROM clinic_session_template_appointment_types constraints
                WHERE constraints.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push(
        r#"
                  AND constraints.clinic_session_template_id = clinic_session_templates.id
            )
            OR EXISTS (
                SELECT 1
                FROM clinic_session_template_appointment_types constraints
                WHERE constraints.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push(
        r#"
                  AND constraints.clinic_session_template_id = clinic_session_templates.id
                  AND constraints.appointment_type_id = "#,
    );
    query.push_bind(service_id);
    query.push("))");
}

fn apply_service_filter(
    query: &mut QueryBuilder<'static, Postgres>,
    facility_id: Uuid,
    service_id: Uuid,
) {
    query.push(
        r#" AND (
            NOT EXISTS (
                SELECT 1
                FROM clinic_session_appointment_types constraints
                WHERE constraints.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push(
        r#"
                  AND constraints.clinic_session_id = clinic_sessions.id
            )
            OR EXISTS (
                SELECT 1
                FROM clinic_session_appointment_types constraints
                WHERE constraints.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push(
        r#"
                  AND constraints.clinic_session_id = clinic_sessions.id
                  AND constraints.appointment_type_id = "#,
    );
    query.push_bind(service_id);
    query.push("))");
}

async fn generation_templates(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    start_date: NaiveDate,
    end_date: NaiveDate,
    filters: GenerateSessionFilters,
) -> anyhow::Result<Vec<BookableSessionTemplateListItem>> {
    let mut query = bookable_session_template_query();
    query.push(" WHERE clinic_session_templates.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND clinic_session_templates.is_active = TRUE");
    query.push(" AND clinic_session_templates.starts_on <= ");
    query.push_bind(end_date);
    query.push(
        " AND (clinic_session_templates.ends_on IS NULL OR clinic_session_templates.ends_on >= ",
    );
    query.push_bind(start_date);
    query.push(")");
    if let Some(template_id) = filters.template_id {
        query.push(" AND clinic_session_templates.id = ");
        query.push_bind(template_id);
    }
    if let Some(clinic_id) = filters.clinic_id {
        query.push(" AND clinic_session_templates.clinic_id = ");
        query.push_bind(clinic_id);
    }
    query
        .push(" ORDER BY clinic_session_templates.created_at ASC, clinic_session_templates.id ASC");

    query.push(" FOR SHARE OF clinic_session_templates NOWAIT");
    let rows = query
        .build_query_as::<BookableSessionTemplateRow>()
        .fetch_all(&mut **transaction)
        .await?;
    rows.into_iter()
        .map(bookable_session_template_from_row)
        .collect()
}

async fn template_allowed_services(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    template_ids: &[Uuid],
) -> anyhow::Result<HashMap<Uuid, Vec<Uuid>>> {
    if template_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query_as::<_, (Uuid, Uuid, Uuid, Option<Uuid>)>(
        r#"
        SELECT allowed.clinic_session_template_id,
               allowed.facility_id,
               allowed.appointment_type_id,
               typ.facility_id
        FROM clinic_session_template_appointment_types allowed
        LEFT JOIN appointment_types typ ON typ.id=allowed.appointment_type_id
        WHERE allowed.clinic_session_template_id = ANY($1)
        "#,
    )
    .bind(template_ids)
    .fetch_all(&mut **transaction)
    .await?;

    let mut services = HashMap::new();
    for (template_id, child_facility_id, service_id, type_facility_id) in rows {
        if child_facility_id != facility_id || type_facility_id != Some(facility_id) {
            anyhow::bail!("appointment_type_reference_unavailable");
        }
        services
            .entry(template_id)
            .or_insert_with(Vec::new)
            .push(service_id);
    }
    Ok(services)
}

fn template_applies_on(template: &BookableSessionTemplateListItem, date: NaiveDate) -> bool {
    if date < template.starts_on || template.ends_on.is_some_and(|ends_on| date > ends_on) {
        return false;
    }
    let weekday = date.weekday().number_from_monday() as u8;
    template.weekdays.contains(&weekday)
}

async fn insert_generated_session(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    template: &BookableSessionTemplateListItem,
    date: NaiveDate,
    allowed_service_ids: &[Uuid],
    actor_user_id: Uuid,
) -> anyhow::Result<Option<BookableSessionListItem>> {
    let session_id = Uuid::new_v4();
    let starts_at = date.and_time(template.start_time).and_utc();
    let ends_at = date.and_time(template.end_time).and_utc();
    let row = sqlx::query_as::<_, BookableSessionRow>(concat!(
        r#"
        INSERT INTO clinic_sessions (
            id,
            facility_id,
            source_template_id,
            clinic_id,
            service_code,
            practitioner_user_id,
            owner_type,
            owner_id,
            name,
            mode,
            starts_at,
            ends_at,
            slot_minutes,
            capacity,
            allow_overbooking,
            overbook_limit,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        ON CONFLICT (facility_id, source_template_id, starts_at)
        WHERE source_template_id IS NOT NULL
        DO NOTHING
        RETURNING "#,
        session_projection!()
    ))
    .bind(session_id)
    .bind(facility_id)
    .bind(template.id)
    .bind(template.clinic_id)
    .bind(template.service_code.as_deref())
    .bind(template.practitioner_user_id)
    .bind(codec::encode(template.owner_type)?)
    .bind(template.owner_id)
    .bind(&template.name)
    .bind(codec::encode(template.mode)?)
    .bind(starts_at)
    .bind(ends_at)
    .bind(template.slot_minutes)
    .bind(template.capacity)
    .bind(template.allow_overbooking)
    .bind(template.overbook_limit)
    .bind(actor_user_id)
    .fetch_optional(&mut **transaction)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };
    insert_session_allowed_services(transaction, facility_id, session_id, allowed_service_ids)
        .await?;
    bookable_session_from_row(row).map(Some)
}

async fn availability_sessions(
    pool: &PgPool,
    facility_id: Uuid,
    filters: &AvailabilityFilters,
) -> anyhow::Result<Vec<BookableSessionRow>> {
    let mut query = bookable_session_query();
    query.push(" WHERE clinic_sessions.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND clinic_sessions.is_active = TRUE");
    query.push(" AND (clinic_sessions.owner_type <> 'service' OR EXISTS(SELECT 1 FROM appointment_types owner_service WHERE owner_service.facility_id=clinic_sessions.facility_id AND owner_service.id=clinic_sessions.owner_id AND owner_service.is_active))");
    query.push(" AND clinic_sessions.starts_at < ");
    query.push_bind(filters.ends_before);
    query.push(" AND clinic_sessions.ends_at > ");
    query.push_bind(filters.starts_at);

    if let Some(clinic_id) = filters.clinic_id {
        query.push(" AND clinic_sessions.clinic_id = ");
        query.push_bind(clinic_id);
    }
    if let Some(practitioner_user_id) = filters.practitioner_user_id {
        query.push(" AND clinic_sessions.practitioner_user_id = ");
        query.push_bind(practitioner_user_id);
    }
    if let Some(service_id) = filters.service_id {
        query.push(" AND EXISTS(SELECT 1 FROM appointment_types selected_service WHERE selected_service.facility_id=");
        query
            .push_bind(facility_id)
            .push(" AND selected_service.id=")
            .push_bind(service_id)
            .push(" AND selected_service.is_active)");
        apply_service_filter(&mut query, facility_id, service_id);
    }

    query.push(" ORDER BY clinic_sessions.starts_at ASC, clinic_sessions.id ASC LIMIT ");
    query.push_bind(filters.limit);

    Ok(query
        .build_query_as::<BookableSessionRow>()
        .fetch_all(pool)
        .await?)
}

struct SlotRun {
    first: i64,
    end: i64,
    blocked: bool,
    capacity: SlotCapacity,
}

// Capacity blocks have one shared allowance. Fixed sessions have one allowance
// per slot. Work from changes in occupancy so the Today list never materializes
// thousands of empty slots just to sum them. Both reads use this same schedule.
fn slot_runs(
    row: &BookableSessionRow,
    mode: BookableSessionMode,
) -> anyhow::Result<(i64, Vec<SlotRun>)> {
    let origin = row.starts_at.timestamp_micros();
    let duration = row
        .ends_at
        .timestamp_micros()
        .checked_sub(origin)
        .ok_or_else(|| anyhow::anyhow!("session window is too large"))?;
    let step = match mode {
        BookableSessionMode::CapacityBlock => duration,
        BookableSessionMode::FixedSlot => i64::from(row.slot_minutes.unwrap_or(30)) * 60_000_000,
    };
    anyhow::ensure!(duration > 0 && step > 0, "invalid session window");
    let count = (duration - 1) / step + 1;
    let mut changes = BTreeMap::<i64, (i64, i64)>::new();
    changes.insert(0, (0, 0));
    changes.insert(count, (0, 0));
    for (windows, booking, block) in [(&row.bookings, 1, 0), (&row.blocks, 0, 1)] {
        for window in windows {
            let (Bound::Included(start), Bound::Excluded(end)) = (window.start, window.end) else {
                anyhow::bail!("invalid booking window");
            };
            let start = start.clamp(row.starts_at, row.ends_at).timestamp_micros() - origin;
            let end = end.clamp(row.starts_at, row.ends_at).timestamp_micros() - origin;
            if start >= end {
                continue;
            }
            // The end is exclusive, so a booking ending exactly at a boundary
            // never consumes the next slot. Count every slot a long visit spans.
            let open = changes.entry(start / step).or_default();
            open.0 += booking;
            open.1 += block;
            let close = changes.entry((end - 1) / step + 1).or_default();
            close.0 -= booking;
            close.1 -= block;
        }
    }
    let (mut first, mut booked, mut blocked) = (0, 0, 0);
    let mut runs = Vec::with_capacity(changes.len() - 1);
    for (end, (bookings, blocks)) in changes {
        if first < end {
            let mut capacity = capacity_for(
                row.capacity,
                row.overbook_limit,
                row.allow_overbooking,
                booked,
            );
            if blocked > 0 || !row.is_active {
                capacity.remaining = 0;
                capacity.overbook_remaining = 0;
            }
            runs.push(SlotRun {
                first,
                end,
                blocked: blocked > 0,
                capacity,
            });
        }
        booked += bookings;
        blocked += blocks;
        first = end;
    }
    Ok((step, runs))
}

fn build_availability_slots(
    sessions: Vec<BookableSessionRow>,
    filters: &AvailabilityFilters,
) -> anyhow::Result<Vec<AvailabilitySlot>> {
    let mut slots = Vec::new();
    for session in sessions {
        let mode = codec::decode(&session.mode)?;
        let owner_type = codec::decode(&session.owner_type)?;
        let (step, runs) = slot_runs(&session, mode)?;
        let origin = session.starts_at.timestamp_micros();
        let first = (filters.starts_at.max(session.starts_at).timestamp_micros() - origin) / step;
        for run in runs {
            for index in first.max(run.first)..run.end {
                if slots.len() as i64 >= filters.limit {
                    return Ok(slots);
                }
                let start = session.starts_at + chrono::Duration::microseconds(index * step);
                if start >= filters.ends_before {
                    break;
                }
                let end = start
                    .checked_add_signed(chrono::Duration::microseconds(step))
                    .unwrap_or(session.ends_at)
                    .min(session.ends_at);
                slots.push(AvailabilitySlot {
                    id: format!("{}:{}", session.id, start.timestamp_micros()),
                    session_id: session.id,
                    session_name: session.name.clone(),
                    clinic_id: session.clinic_id,
                    service_code: session.service_code.clone(),
                    practitioner_user_id: session.practitioner_user_id,
                    owner_type,
                    owner_id: session.owner_id,
                    mode,
                    start,
                    end,
                    status: slot_status(run.blocked, &run.capacity),
                    capacity: run.capacity.clone(),
                });
            }
        }
    }
    Ok(slots)
}

fn capacity_for(
    max: i32,
    overbook_limit: i32,
    allow_overbooking: bool,
    booked: i64,
) -> SlotCapacity {
    let max_i64 = i64::from(max);
    let remaining = (max_i64 - booked).max(0);
    let overbook_remaining = if allow_overbooking {
        (i64::from(max) + i64::from(overbook_limit) - booked).max(0)
    } else {
        0
    };
    SlotCapacity {
        max,
        booked,
        remaining,
        overbook_remaining,
    }
}

fn slot_status(blocked: bool, capacity: &SlotCapacity) -> String {
    if blocked {
        "busy-unavailable".to_owned()
    } else if capacity.remaining > 0 {
        "free".to_owned()
    } else if capacity.overbook_remaining > 0 {
        "overbook_available".to_owned()
    } else {
        "busy".to_owned()
    }
}

fn validate_template_shape(template: &NewBookableSessionTemplate) -> anyhow::Result<()> {
    if template.end_time <= template.start_time {
        anyhow::bail!("template end time must be after start time");
    }
    if let Some(ends_on) = template.ends_on {
        if ends_on < template.starts_on {
            anyhow::bail!("template end date cannot be before start date");
        }
    }
    if template.capacity < 1 {
        anyhow::bail!("template capacity must be positive");
    }
    if let Some(slot_minutes) = template.slot_minutes {
        if slot_minutes < 1 {
            anyhow::bail!("slot duration must be positive");
        }
    }
    if template.overbook_limit < 0 {
        anyhow::bail!("overbook limit cannot be negative");
    }
    if matches!(template.mode, BookableSessionMode::FixedSlot) && template.slot_minutes.is_none() {
        anyhow::bail!("fixed-slot templates require slot_minutes");
    }
    if template.weekdays.is_empty()
        || template.weekdays.len() > 7
        || template
            .weekdays
            .iter()
            .any(|weekday| !(1..=7).contains(weekday))
    {
        anyhow::bail!("template weekdays must be between 1 and 7");
    }
    Ok(())
}

async fn insert_session_allowed_services(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    session_id: Uuid,
    allowed_service_ids: &[Uuid],
) -> anyhow::Result<()> {
    let mut exact = allowed_service_ids.to_vec();
    exact.sort_unstable();
    exact.dedup();
    if exact.is_empty() {
        return Ok(());
    }
    let result = hms_observability::observe_db_query(
        "scheduling.allowed_type.publish",
        sqlx::query(
            r#"
 INSERT INTO clinic_session_appointment_types(facility_id,clinic_session_id,appointment_type_id)
 SELECT $1,$2,t.id FROM appointment_types t
 WHERE t.facility_id=$1 AND t.id=ANY($3::uuid[]) AND t.is_active ORDER BY t.id
 ON CONFLICT(clinic_session_id,appointment_type_id)DO NOTHING
 "#,
        )
        .bind(facility_id)
        .bind(session_id)
        .bind(&exact)
        .execute(&mut **transaction),
    )
    .await?;
    if result.rows_affected() != exact.len() as u64 {
        anyhow::bail!("allowed service is not active in facility");
    }
    Ok(())
}
async fn insert_template_allowed_services(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    template_id: Uuid,
    allowed_service_ids: &[Uuid],
) -> anyhow::Result<()> {
    let mut exact = allowed_service_ids.to_vec();
    exact.sort_unstable();
    exact.dedup();
    if exact.is_empty() {
        return Ok(());
    }
    let result=hms_observability::observe_db_query("scheduling.allowed_type.publish",sqlx::query(r#"
 INSERT INTO clinic_session_template_appointment_types(facility_id,clinic_session_template_id,appointment_type_id)
 SELECT $1,$2,t.id FROM appointment_types t
 WHERE t.facility_id=$1 AND t.id=ANY($3::uuid[]) AND t.is_active ORDER BY t.id
 ON CONFLICT(clinic_session_template_id,appointment_type_id)DO NOTHING
 "#).bind(facility_id).bind(template_id).bind(&exact).execute(&mut **transaction)).await?;
    if result.rows_affected() != exact.len() as u64 {
        anyhow::bail!("allowed service is not active in facility");
    }
    Ok(())
}

fn bookable_service_from_row(row: BookableServiceRow) -> BookableServiceListItem {
    BookableServiceListItem {
        id: row.id,
        code: row.code,
        name: row.name,
        default_duration_minutes: row.default_duration_minutes,
        is_active: row.is_active,
        created_at: row.created_at,
    }
}

fn bookable_session_template_from_row(
    row: BookableSessionTemplateRow,
) -> anyhow::Result<BookableSessionTemplateListItem> {
    let weekdays = row
        .weekdays
        .into_iter()
        .map(|weekday| u8::try_from(weekday).map_err(Into::into))
        .collect::<anyhow::Result<Vec<_>>>()?;
    Ok(BookableSessionTemplateListItem {
        id: row.id,
        clinic_id: row.clinic_id,
        service_code: row.service_code,
        practitioner_user_id: row.practitioner_user_id,
        owner_type: codec::decode(&row.owner_type)?,
        owner_id: row.owner_id,
        name: row.name,
        mode: codec::decode(&row.mode)?,
        weekdays,
        starts_on: row.starts_on,
        ends_on: row.ends_on,
        start_time: row.start_time,
        end_time: row.end_time,
        slot_minutes: row.slot_minutes,
        capacity: row.capacity,
        allow_overbooking: row.allow_overbooking,
        overbook_limit: row.overbook_limit,
        is_active: row.is_active,
        created_at: row.created_at,
    })
}

fn bookable_session_from_row(row: BookableSessionRow) -> anyhow::Result<BookableSessionListItem> {
    let mode = codec::decode(&row.mode)?;
    let (_, runs) = slot_runs(&row, mode)?;
    let (mut remaining_capacity, mut overbook_remaining) = (0_i64, 0_i64);
    for run in runs {
        let count = run.end - run.first;
        remaining_capacity =
            remaining_capacity.saturating_add(count.saturating_mul(run.capacity.remaining));
        overbook_remaining = overbook_remaining
            .saturating_add(count.saturating_mul(run.capacity.overbook_remaining));
    }
    Ok(BookableSessionListItem {
        id: row.id,
        source_template_id: row.source_template_id,
        clinic_id: row.clinic_id,
        service_code: row.service_code,
        practitioner_user_id: row.practitioner_user_id,
        owner_type: codec::decode(&row.owner_type)?,
        owner_id: row.owner_id,
        name: row.name,
        mode,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        slot_minutes: row.slot_minutes,
        capacity: row.capacity,
        booked_count: row.bookings.len() as i64,
        remaining_capacity,
        allow_overbooking: row.allow_overbooking,
        overbook_limit: row.overbook_limit,
        overbook_remaining,
        is_active: row.is_active,
        created_at: row.created_at,
    })
}

fn exception_from_row(row: ExceptionWindowRow) -> SchedulingExceptionItem {
    SchedulingExceptionItem {
        id: row.id,
        session_id: row.clinic_session_id,
        practitioner_user_id: row.practitioner_user_id,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        reason: row.reason,
        created_at: row.created_at,
    }
}

pub async fn book_appointment(
    pool: &PgPool,
    appointment: crate::care::NewBookedAppointment,
) -> anyhow::Result<AppointmentListItem> {
    crate::care::create_booked_appointment(pool, appointment).await
}
