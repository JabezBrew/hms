use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::care::{
    AppointmentListItem, AppointmentStatus, AppointmentTypeListItem, CareTeamAssignment,
    CareTeamRole, ClinicListItem, ClinicSessionListItem, EncounterListItem, EncounterStatus,
    EncounterType, TriageAcuity, TriageAssessmentRequest, TriageListItem, TriageStatus,
    VisitListItem, VisitStatus,
};
pub use hms_domain::care::{ClinicSessionMode, ClinicSessionOwnerType};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::codec;
use crate::PgPool;

pub mod lifecycle;
pub mod triage_handoff;

#[derive(Clone, Debug)]
pub struct CareCursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Clone, Debug, Default)]
pub struct AppointmentFilters {
    pub date: Option<NaiveDate>,
    pub clinic_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub status: Option<AppointmentStatus>,
    pub search: Option<String>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct VisitFilters {
    pub clinic_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub status: Option<VisitStatus>,
    pub active_only: bool,
}

#[derive(Clone, Debug, Default)]
pub struct EncounterFilters {
    pub patient_id: Option<Uuid>,
    pub patient_search: Option<String>,
    pub practitioner_search: Option<String>,
    pub date: Option<NaiveDate>,
    pub status: Option<EncounterStatus>,
    pub encounter_type: Option<EncounterType>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct TriageFilters {
    pub acuity: Option<TriageAcuity>,
    pub status: Option<TriageStatus>,
    pub assigned_to_user_id: Option<Uuid>,
}

#[derive(Clone, Debug)]
pub enum TriageQueuePage {
    Arrival(Option<CareCursor>),
    Active(Option<ActiveTriageCursor>),
}

#[derive(Clone, Debug)]
pub struct ActiveTriageCursor {
    pub acuity_rank: i32,
    pub arrival: CareCursor,
}

#[derive(Clone, Debug)]
pub struct NewAppointment {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewBookedAppointment {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub clinic_id: Option<Uuid>,
    pub clinic_session_id: Option<Uuid>,
    pub appointment_type_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub overbook_reason: Option<String>,
    pub series_id: Option<Uuid>,
    pub created_by_user_id: Uuid,
}

/// A known booking refusal before an appointment is inserted. Database and
/// commit failures deliberately remain untyped so callers cannot mistake an
/// unknown write outcome for a definite business denial.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BookingRejection {
    InvalidTimeRange,
    InactiveSession,
    OutsideSessionTime,
    PractitionerMismatch,
    InactivePractitioner,
    AppointmentTypeRequired,
    AppointmentTypeNotAllowed,
    BlockedTime,
    CapacityFull,
    OverbookingReasonRequired,
    OverbookingLimitFull,
    PatientOverlap,
    PractitionerOverlap,
    BookingBusy,
}

impl std::fmt::Display for BookingRejection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidTimeRange => "appointment end time must be after start time",
            Self::InactiveSession => "clinic session is not active in facility",
            Self::OutsideSessionTime => "appointment must be inside clinic session time",
            Self::PractitionerMismatch => {
                "appointment practitioner does not match session practitioner"
            }
            Self::InactivePractitioner => "session practitioner is not active in facility",
            Self::AppointmentTypeRequired => "appointment type is required for this session",
            Self::AppointmentTypeNotAllowed => "appointment type is not allowed in this session",
            Self::BlockedTime => "appointment overlaps blocked time",
            Self::CapacityFull => "clinic session capacity is full",
            Self::OverbookingReasonRequired => "overbooking reason is required",
            Self::OverbookingLimitFull => "clinic session overbook limit is full",
            Self::PatientOverlap => "patient already has an appointment during this time",
            Self::PractitionerOverlap => {
                "practitioner is booked in another session during this time"
            }
            Self::BookingBusy => "another booking is being changed; retry after refreshing",
        })
    }
}

impl std::error::Error for BookingRejection {}

#[derive(Clone, Debug)]
pub struct AppointmentUpdate {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewClinic {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub code: String,
    pub name: String,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewClinicSession {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub clinic_id: Option<Uuid>,
    pub service_code: Option<String>,
    pub practitioner_user_id: Option<Uuid>,
    pub owner_type: ClinicSessionOwnerType,
    pub owner_id: Option<Uuid>,
    pub name: String,
    pub mode: ClinicSessionMode,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub slot_minutes: Option<i32>,
    pub capacity: i32,
    pub allow_overbooking: bool,
    pub overbook_limit: i32,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewAppointmentType {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub code: String,
    pub name: String,
    pub default_duration_minutes: i32,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Copy, Debug)]
pub enum BlockedTimeScope {
    Session,
    Practitioner,
}

#[derive(Clone, Debug)]
pub struct NewBlockedTime {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub scope: BlockedTimeScope,
    pub clinic_session_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub reason: String,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct AppointmentHistoryItem {
    pub id: Uuid,
    pub appointment_id: Uuid,
    pub event_type: String,
    pub reason: Option<String>,
    pub previous_starts_at: Option<DateTime<Utc>>,
    pub previous_ends_at: Option<DateTime<Utc>>,
    pub new_starts_at: Option<DateTime<Utc>>,
    pub new_ends_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct NewAppointmentSeries {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub clinic_id: Option<Uuid>,
    pub clinic_session_id: Option<Uuid>,
    pub appointment_type_id: Option<Uuid>,
    pub practitioner_user_id: Option<Uuid>,
    pub starts_at: Vec<DateTime<Utc>>,
    pub duration_minutes: i64,
    pub repeat_rule: Option<String>,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct AppointmentSeriesCreated {
    pub series_id: Uuid,
    pub appointments: Vec<AppointmentListItem>,
}

#[derive(Clone, Debug)]
pub struct ClinicUpdate {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub code: Option<String>,
    pub name: Option<String>,
    pub is_active: Option<bool>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewVisit {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub appointment_id: Option<Uuid>,
    pub clinic_id: Option<Uuid>,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewTriage {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub visit_id: Uuid,
    pub patient_id: Uuid,
    pub acuity: TriageAcuity,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CareAreaIntakeKind {
    Outpatient,
    Inpatient,
    Emergency,
}

impl CareAreaIntakeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            CareAreaIntakeKind::Outpatient => "outpatient",
            CareAreaIntakeKind::Inpatient => "inpatient",
            CareAreaIntakeKind::Emergency => "emergency",
        }
    }
}

#[derive(Clone, Debug)]
pub struct NewCareAreaIntakeIdempotencyKey {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub created_by_user_id: Uuid,
    pub care_area: CareAreaIntakeKind,
    pub idempotency_key_hash: String,
    pub request_fingerprint: String,
    pub patient_id: Uuid,
    pub visit_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub triage_id: Option<Uuid>,
}

#[derive(Clone, Debug)]
pub struct CompleteCareAreaIntakeIdempotencyKey {
    pub facility_id: Uuid,
    pub created_by_user_id: Uuid,
    pub care_area: CareAreaIntakeKind,
    pub idempotency_key_hash: String,
    pub request_fingerprint: String,
    pub visit_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub triage_id: Option<Uuid>,
}

#[derive(Clone, Debug)]
pub struct CareAreaIntakeIdempotencyRecord {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub created_by_user_id: Uuid,
    pub care_area: String,
    pub idempotency_key_hash: String,
    pub request_fingerprint: String,
    pub patient_id: Uuid,
    pub visit_id: Option<Uuid>,
    pub admission_case_id: Option<Uuid>,
    pub triage_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug)]
pub struct NewEncounter {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub visit_id: Option<Uuid>,
    pub encounter_type: EncounterType,
    pub created_by_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct EncounterUpdate {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub visit_id: Option<Uuid>,
    pub encounter_type: Option<EncounterType>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewCareTeamAssignment {
    pub id: Uuid,
    pub encounter_id: Uuid,
    pub patient_id: Uuid,
    pub user_id: Uuid,
    pub role: CareTeamRole,
}

#[derive(Clone, Debug, FromRow)]
struct AppointmentRow {
    id: Uuid,
    patient_id: Uuid,
    patient_code: String,
    patient_display_name: String,
    clinic_id: Option<Uuid>,
    clinic_session_id: Option<Uuid>,
    appointment_type_id: Option<Uuid>,
    appointment_type_name: Option<String>,
    practitioner_user_id: Option<Uuid>,
    practitioner_display_name: Option<String>,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    status: String,
    cancellation_reason: Option<String>,
    overbook_reason: Option<String>,
    series_id: Option<Uuid>,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ClinicRow {
    id: Uuid,
    code: String,
    name: String,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ClinicSessionRow {
    id: Uuid,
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
    allow_overbooking: bool,
    overbook_limit: i32,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct AppointmentTypeRow {
    id: Uuid,
    code: String,
    name: String,
    default_duration_minutes: i32,
    is_active: bool,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct AppointmentHistoryRow {
    id: Uuid,
    appointment_id: Uuid,
    event_type: String,
    reason: Option<String>,
    previous_starts_at: Option<DateTime<Utc>>,
    previous_ends_at: Option<DateTime<Utc>>,
    new_starts_at: Option<DateTime<Utc>>,
    new_ends_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct VisitRow {
    id: Uuid,
    patient_id: Uuid,
    patient_code: String,
    patient_display_name: String,
    appointment_id: Option<Uuid>,
    encounter_id: Option<Uuid>,
    clinic_id: Option<Uuid>,
    status: String,
    checked_in_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct TriageRow {
    id: Uuid,
    visit_id: Uuid,
    encounter_id: Option<Uuid>,
    patient_id: Uuid,
    patient_code: String,
    patient_display_name: String,
    acuity: String,
    status: String,
    assigned_to_user_id: Option<Uuid>,
    assigned_to_name: Option<String>,
    triage_notes: Option<String>,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct CareAreaIntakeIdempotencyRow {
    id: Uuid,
    facility_id: Uuid,
    created_by_user_id: Uuid,
    care_area: String,
    idempotency_key_hash: String,
    request_fingerprint: String,
    patient_id: Uuid,
    visit_id: Option<Uuid>,
    admission_case_id: Option<Uuid>,
    triage_id: Option<Uuid>,
    created_at: DateTime<Utc>,
    completed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, FromRow)]
struct EncounterRow {
    id: Uuid,
    patient_id: Uuid,
    patient_code: String,
    patient_display_name: String,
    visit_id: Option<Uuid>,
    encounter_type: String,
    status: String,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, FromRow)]
struct CareTeamAssignmentRow {
    id: Uuid,
    encounter_id: Uuid,
    user_id: Uuid,
    role: String,
    is_active: bool,
    created_at: DateTime<Utc>,
}

pub async fn create_care_area_intake_idempotency_reservation(
    pool: &PgPool,
    key: NewCareAreaIntakeIdempotencyKey,
) -> anyhow::Result<Option<CareAreaIntakeIdempotencyRecord>> {
    let row = sqlx::query_as::<_, CareAreaIntakeIdempotencyRow>(
        r#"
        INSERT INTO care_area_intake_idempotency_keys (
            id,
            facility_id,
            created_by_user_id,
            care_area,
            idempotency_key_hash,
            request_fingerprint,
            patient_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (facility_id, created_by_user_id, care_area, idempotency_key_hash)
        DO NOTHING
        RETURNING id,
                  facility_id,
                  created_by_user_id,
                  care_area,
                  idempotency_key_hash,
                  request_fingerprint,
                  patient_id,
                  visit_id,
                  admission_case_id,
                  triage_id,
                  created_at,
                  completed_at
        "#,
    )
    .bind(key.id)
    .bind(key.facility_id)
    .bind(key.created_by_user_id)
    .bind(key.care_area.as_str())
    .bind(key.idempotency_key_hash)
    .bind(key.request_fingerprint)
    .bind(key.patient_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(care_area_intake_idempotency_from_row))
}

pub async fn get_care_area_intake_idempotency_record(
    pool: &PgPool,
    facility_id: Uuid,
    created_by_user_id: Uuid,
    care_area: CareAreaIntakeKind,
    idempotency_key_hash: &str,
) -> anyhow::Result<Option<CareAreaIntakeIdempotencyRecord>> {
    let row = sqlx::query_as::<_, CareAreaIntakeIdempotencyRow>(
        r#"
        SELECT id,
               facility_id,
               created_by_user_id,
               care_area,
               idempotency_key_hash,
               request_fingerprint,
               patient_id,
               visit_id,
               admission_case_id,
               triage_id,
               created_at,
               completed_at
        FROM care_area_intake_idempotency_keys
        WHERE facility_id = $1
          AND created_by_user_id = $2
          AND care_area = $3
          AND idempotency_key_hash = $4
        "#,
    )
    .bind(facility_id)
    .bind(created_by_user_id)
    .bind(care_area.as_str())
    .bind(idempotency_key_hash)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(care_area_intake_idempotency_from_row))
}

pub async fn complete_care_area_intake_idempotency_key(
    pool: &PgPool,
    completion: CompleteCareAreaIntakeIdempotencyKey,
) -> anyhow::Result<Option<CareAreaIntakeIdempotencyRecord>> {
    let row = sqlx::query_as::<_, CareAreaIntakeIdempotencyRow>(
        r#"
        UPDATE care_area_intake_idempotency_keys
        SET visit_id = $6,
            admission_case_id = $7,
            triage_id = $8,
            completed_at = now()
        WHERE facility_id = $1
          AND created_by_user_id = $2
          AND care_area = $3
          AND idempotency_key_hash = $4
          AND request_fingerprint = $5
          AND completed_at IS NULL
        RETURNING id,
                  facility_id,
                  created_by_user_id,
                  care_area,
                  idempotency_key_hash,
                  request_fingerprint,
                  patient_id,
                  visit_id,
                  admission_case_id,
                  triage_id,
                  created_at,
                  completed_at
        "#,
    )
    .bind(completion.facility_id)
    .bind(completion.created_by_user_id)
    .bind(completion.care_area.as_str())
    .bind(completion.idempotency_key_hash)
    .bind(completion.request_fingerprint)
    .bind(completion.visit_id)
    .bind(completion.admission_case_id)
    .bind(completion.triage_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(care_area_intake_idempotency_from_row))
}

pub async fn upcoming_appointments(
    pool: &PgPool,
    facility_id: Uuid,
    practitioner_user_id: Uuid,
) -> anyhow::Result<hms_domain::care::UpcomingAppointments> {
    use hms_domain::care::{UpcomingAppointment, UpcomingAppointments};

    #[derive(FromRow)]
    struct Reminder {
        id: Uuid,
        patient_display_name: String,
        appointment_type_name: Option<String>,
        starts_at: DateTime<Utc>,
        total: i64,
        as_of: DateTime<Utc>,
    }

    // The badge and the five nearest bookings must describe the same snapshot.
    let rows = sqlx::query_as::<_, Reminder>(
        r#"
        SELECT a.id, p.first_name || ' ' || p.last_name AS patient_display_name,
               t.name AS appointment_type_name, a.starts_at,
               count(*) OVER () AS total, statement_timestamp() AS as_of
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id AND p.facility_id = a.facility_id
        LEFT JOIN appointment_types t ON t.id = a.appointment_type_id
             AND t.facility_id = a.facility_id
        WHERE a.facility_id = $1 AND a.practitioner_user_id = $2
          AND a.status = 'scheduled' AND a.starts_at > statement_timestamp()
        ORDER BY a.starts_at, a.id
        LIMIT 5
        "#,
    )
    .bind(facility_id)
    .bind(practitioner_user_id)
    .fetch_all(pool)
    .await?;

    Ok(UpcomingAppointments {
        as_of: rows.first().map_or_else(Utc::now, |row| row.as_of),
        total: rows.first().map_or(0, |row| row.total),
        appointments: rows
            .into_iter()
            .map(|row| UpcomingAppointment {
                id: row.id,
                patient_display_name: row.patient_display_name,
                appointment_type_name: row.appointment_type_name,
                starts_at: row.starts_at,
            })
            .collect(),
    })
}

pub async fn list_appointments(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<CareCursor>,
    filters: AppointmentFilters,
    limit: i64,
) -> anyhow::Result<Vec<AppointmentListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT appointments.id,
               appointments.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               appointments.clinic_id,
               appointments.clinic_session_id,
               appointments.appointment_type_id,
               appointment_types.name AS appointment_type_name,
               appointments.practitioner_user_id,
               practitioners.display_name AS practitioner_display_name,
               appointments.starts_at,
               appointments.ends_at,
               appointments.status,
               appointments.cancellation_reason,
               appointments.overbook_reason,
               appointments.series_id,
               appointments.created_at
        FROM appointments
        JOIN patients ON patients.id = appointments.patient_id
        LEFT JOIN appointment_types ON appointment_types.id = appointments.appointment_type_id
             AND appointment_types.facility_id = appointments.facility_id
        LEFT JOIN users AS practitioners ON practitioners.id = appointments.practitioner_user_id
             AND practitioners.facility_id = appointments.facility_id
        WHERE appointments.facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND patients.facility_id = ");
    query.push_bind(facility_id);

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
        query.push(" AND appointments.starts_at >= ");
        query.push_bind(starts_at);
        query.push(" AND appointments.starts_at < ");
        query.push_bind(ends_before);
    }

    if let Some(clinic_id) = filters.clinic_id {
        query.push(" AND appointments.clinic_id = ");
        query.push_bind(clinic_id);
    }

    if let Some(practitioner_user_id) = filters.practitioner_user_id {
        query.push(" AND appointments.practitioner_user_id = ");
        query.push_bind(practitioner_user_id);
    }

    if let Some(status) = filters.status {
        query.push(" AND appointments.status = ");
        query.push_bind(codec::encode(status)?);
    }

    if let Some(pattern) = like_contains_pattern(filters.search.as_deref()) {
        query.push(
            r#" AND (
                appointments.patient_id IN (
                    SELECT search_patients.id
                    FROM patients AS search_patients
                    WHERE search_patients.facility_id = appointments.facility_id
                      AND lower(search_patients.patient_code || ' ' || search_patients.first_name || ' ' || search_patients.last_name) LIKE "#,
        );
        query.push_bind(pattern.to_lowercase());
        query.push(" ESCAPE '\\')");
        query.push(" OR appointment_types.name ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR practitioners.display_name ILIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }

    if let Some(cursor) = cursor {
        query.push(" AND (appointments.starts_at, appointments.id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY appointments.starts_at ASC, appointments.id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query
        .build_query_as::<AppointmentRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(appointment_from_row).collect()
}

pub async fn list_clinics(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<CareCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ClinicListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT id,
               code,
               name,
               is_active,
               created_at
        FROM clinics
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);

    if let Some(cursor) = cursor {
        query.push(" AND (created_at, id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY created_at ASC, id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query.build_query_as::<ClinicRow>().fetch_all(pool).await?;
    Ok(rows.into_iter().map(clinic_from_row).collect())
}

pub async fn get_clinic(
    pool: &PgPool,
    facility_id: Uuid,
    clinic_id: Uuid,
) -> anyhow::Result<Option<ClinicListItem>> {
    let row = sqlx::query_as::<_, ClinicRow>(
        r#"
        SELECT id,
               code,
               name,
               is_active,
               created_at
        FROM clinics
        WHERE facility_id = $1 AND id = $2
        "#,
    )
    .bind(facility_id)
    .bind(clinic_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(clinic_from_row))
}

pub async fn create_clinic(pool: &PgPool, clinic: NewClinic) -> anyhow::Result<ClinicListItem> {
    let row = sqlx::query_as::<_, ClinicRow>(
        r#"
        INSERT INTO clinics (
            id,
            facility_id,
            code,
            name
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id,
                  code,
                  name,
                  is_active,
                  created_at
        "#,
    )
    .bind(clinic.id)
    .bind(clinic.facility_id)
    .bind(clinic.code)
    .bind(clinic.name)
    .fetch_one(pool)
    .await?;

    let _ = clinic.actor_user_id;
    Ok(clinic_from_row(row))
}

pub async fn create_clinic_session(
    pool: &PgPool,
    session: NewClinicSession,
) -> anyhow::Result<ClinicSessionListItem> {
    if session.ends_at <= session.starts_at {
        anyhow::bail!("clinic session end time must be after start time");
    }
    if session.capacity < 1 {
        anyhow::bail!("clinic session capacity must be positive");
    }
    if let Some(slot_minutes) = session.slot_minutes {
        if slot_minutes < 1 {
            anyhow::bail!("slot duration must be positive");
        }
    }

    let row = sqlx::query_as::<_, ClinicSessionRow>(
        r#"
        INSERT INTO clinic_sessions (
            id,
            facility_id,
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
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        RETURNING id,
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
        "#,
    )
    .bind(session.id)
    .bind(session.facility_id)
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
    .fetch_one(pool)
    .await?;

    clinic_session_from_row(row)
}

pub async fn create_appointment_type(
    pool: &PgPool,
    appointment_type: NewAppointmentType,
) -> anyhow::Result<AppointmentTypeListItem> {
    let row = sqlx::query_as::<_, AppointmentTypeRow>(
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
    .bind(appointment_type.id)
    .bind(appointment_type.facility_id)
    .bind(appointment_type.code)
    .bind(appointment_type.name)
    .bind(appointment_type.default_duration_minutes)
    .bind(appointment_type.created_by_user_id)
    .fetch_one(pool)
    .await?;

    Ok(appointment_type_from_row(row))
}

pub async fn list_appointment_types(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<CareCursor>,
    limit: i64,
) -> anyhow::Result<Vec<AppointmentTypeListItem>> {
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
        .build_query_as::<AppointmentTypeRow>()
        .fetch_all(pool)
        .await?;

    Ok(rows.into_iter().map(appointment_type_from_row).collect())
}

pub async fn constrain_appointment_type_to_session(
    pool: &PgPool,
    facility_id: Uuid,
    clinic_session_id: Uuid,
    appointment_type_id: Uuid,
) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        INSERT INTO clinic_session_appointment_types (
            facility_id,
            clinic_session_id,
            appointment_type_id
        )
        VALUES ($1, $2, $3)
        ON CONFLICT (clinic_session_id, appointment_type_id) DO NOTHING
        "#,
    )
    .bind(facility_id)
    .bind(clinic_session_id)
    .bind(appointment_type_id)
    .execute(pool)
    .await?;

    Ok(())
}

pub async fn create_blocked_time(
    pool: &PgPool,
    blocked_time: NewBlockedTime,
) -> anyhow::Result<()> {
    if blocked_time.ends_at <= blocked_time.starts_at {
        anyhow::bail!("blocked time end must be after start");
    }
    let reason = blocked_time.reason.trim();
    if reason.is_empty() {
        anyhow::bail!("blocked time reason is required");
    }

    sqlx::query(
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
        "#,
    )
    .bind(blocked_time.id)
    .bind(blocked_time.facility_id)
    .bind(match blocked_time.scope {
        BlockedTimeScope::Session => "session",
        BlockedTimeScope::Practitioner => "practitioner",
    })
    .bind(blocked_time.clinic_session_id)
    .bind(blocked_time.practitioner_user_id)
    .bind(blocked_time.starts_at)
    .bind(blocked_time.ends_at)
    .bind(reason)
    .bind(blocked_time.created_by_user_id)
    .execute(pool)
    .await?;

    Ok(())
}

pub async fn update_clinic(
    pool: &PgPool,
    clinic: ClinicUpdate,
) -> anyhow::Result<Option<ClinicListItem>> {
    let row = sqlx::query_as::<_, ClinicRow>(
        r#"
        UPDATE clinics
        SET code = COALESCE($3, code),
            name = COALESCE($4, name),
            is_active = COALESCE($5, is_active),
            updated_at = now()
        WHERE facility_id = $1
          AND id = $2
        RETURNING id,
                  code,
                  name,
                  is_active,
                  created_at
        "#,
    )
    .bind(clinic.facility_id)
    .bind(clinic.id)
    .bind(clinic.code)
    .bind(clinic.name)
    .bind(clinic.is_active)
    .fetch_optional(pool)
    .await?;

    let _ = clinic.actor_user_id;
    Ok(row.map(clinic_from_row))
}

pub async fn deactivate_clinic(
    pool: &PgPool,
    facility_id: Uuid,
    clinic_id: Uuid,
    actor_user_id: Uuid,
) -> anyhow::Result<Option<ClinicListItem>> {
    update_clinic(
        pool,
        ClinicUpdate {
            id: clinic_id,
            facility_id,
            code: None,
            name: None,
            is_active: Some(false),
            actor_user_id,
        },
    )
    .await
}

pub async fn create_appointment(
    pool: &PgPool,
    appointment: NewAppointment,
) -> anyhow::Result<AppointmentListItem> {
    create_booked_appointment(
        pool,
        NewBookedAppointment {
            id: appointment.id,
            facility_id: appointment.facility_id,
            patient_id: appointment.patient_id,
            clinic_id: None,
            clinic_session_id: None,
            appointment_type_id: None,
            practitioner_user_id: None,
            starts_at: appointment.starts_at,
            ends_at: appointment.ends_at,
            overbook_reason: None,
            series_id: None,
            created_by_user_id: appointment.created_by_user_id,
        },
    )
    .await
}

pub async fn create_booked_appointment(
    pool: &PgPool,
    appointment: NewBookedAppointment,
) -> anyhow::Result<AppointmentListItem> {
    let mut transaction = pool.begin().await?;
    let saved =
        create_booked_appointment_in_transaction(pool, &mut transaction, appointment).await?;
    transaction.commit().await?;
    Ok(saved)
}

pub(crate) async fn create_booked_appointment_in_transaction(
    _pool: &PgPool,
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    appointment: NewBookedAppointment,
) -> anyhow::Result<AppointmentListItem> {
    if appointment.ends_at <= appointment.starts_at {
        return Err(BookingRejection::InvalidTimeRange.into());
    }
    let session = if let Some(session_id) = appointment.clinic_session_id {
        Some(
            load_clinic_session_for_update(transaction, appointment.facility_id, session_id)
                .await?,
        )
    } else {
        None
    };
    let mut types: Vec<Uuid> = appointment.appointment_type_id.into_iter().collect();
    if let Some(session) = &session {
        validate_new_session_source_tx(transaction, appointment.facility_id, session).await?;
        if matches!(session.owner_type, ClinicSessionOwnerType::Service) {
            types.push(session.owner_id.ok_or(BookingRejection::InactiveSession)?);
        }
    }
    crate::appointment_types::retain_active_types_tx(transaction, appointment.facility_id, &types)
        .await?;
    let clinic_id = if let Some(clinic_id) = appointment.clinic_id {
        Some(clinic_id)
    } else if let Some(session) = &session {
        session.clinic_id
    } else {
        sqlx::query_scalar("SELECT id FROM clinics WHERE facility_id=$1 AND is_active ORDER BY created_at,id LIMIT 1 FOR SHARE").bind(appointment.facility_id).fetch_optional(&mut **transaction).await?
    };
    let practitioner_user_id = appointment.practitioner_user_id.or_else(|| {
        session
            .as_ref()
            .and_then(|session| session.practitioner_user_id)
    });

    if let Some(session) = &session {
        validate_session_booking(transaction, session, &appointment).await?;
    }
    reserve_booking_time(transaction, &appointment, practitioner_user_id).await?;

    let row = sqlx::query_as::<_, AppointmentRow>(
        r#"
        WITH inserted AS (
            INSERT INTO appointments (
                id,
                facility_id,
                patient_id,
                clinic_id,
                clinic_session_id,
                appointment_type_id,
                practitioner_user_id,
                series_id,
                starts_at,
                ends_at,
                status,
                overbook_reason,
                overbooked_at,
                overbooked_by_user_id,
                created_by_user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                    CASE WHEN $12::text IS NULL THEN NULL ELSE now() END,
                    CASE WHEN $12::text IS NULL THEN NULL ELSE $13 END,
                    $13)
            RETURNING id,
                      patient_id,
                      clinic_id,
                      clinic_session_id,
                      appointment_type_id,
                      practitioner_user_id,
                      series_id,
                      starts_at,
                      ends_at,
                      status,
                      cancellation_reason,
                      overbook_reason,
                      created_at
        )
        SELECT inserted.id,
               inserted.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               inserted.clinic_id,
               inserted.clinic_session_id,
               inserted.appointment_type_id,
               appointment_types.name AS appointment_type_name,
               inserted.practitioner_user_id,
               practitioners.display_name AS practitioner_display_name,
               inserted.starts_at,
               inserted.ends_at,
               inserted.status,
               inserted.cancellation_reason,
               inserted.overbook_reason,
               inserted.series_id,
               inserted.created_at
        FROM inserted
        JOIN patients ON patients.id = inserted.patient_id
        LEFT JOIN appointment_types ON appointment_types.id = inserted.appointment_type_id
             AND appointment_types.facility_id = $2
        LEFT JOIN users AS practitioners ON practitioners.id = inserted.practitioner_user_id
             AND practitioners.facility_id = $2
        "#,
    )
    .bind(appointment.id)
    .bind(appointment.facility_id)
    .bind(appointment.patient_id)
    .bind(clinic_id)
    .bind(appointment.clinic_session_id)
    .bind(appointment.appointment_type_id)
    .bind(practitioner_user_id)
    .bind(appointment.series_id)
    .bind(appointment.starts_at)
    .bind(appointment.ends_at)
    .bind(codec::encode(AppointmentStatus::Scheduled)?)
    .bind(appointment.overbook_reason.as_deref())
    .bind(appointment.created_by_user_id)
    .fetch_one(&mut **transaction)
    .await?;

    if appointment.overbook_reason.is_some() {
        insert_appointment_history(
            transaction,
            appointment.facility_id,
            appointment.id,
            "overbooked",
            appointment.created_by_user_id,
            appointment.overbook_reason.as_deref(),
            None,
            None,
            Some(appointment.starts_at),
            Some(appointment.ends_at),
        )
        .await?;
    }

    appointment_from_row(row)
}

pub async fn get_appointment(
    pool: &PgPool,
    facility_id: Uuid,
    appointment_id: Uuid,
) -> anyhow::Result<Option<AppointmentListItem>> {
    let row = sqlx::query_as::<_, AppointmentRow>(
        r#"
        SELECT appointments.id,
               appointments.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               appointments.clinic_id,
               appointments.clinic_session_id,
               appointments.appointment_type_id,
               appointment_types.name AS appointment_type_name,
               appointments.practitioner_user_id,
               practitioners.display_name AS practitioner_display_name,
               appointments.starts_at,
               appointments.ends_at,
               appointments.status,
               appointments.cancellation_reason,
               appointments.overbook_reason,
               appointments.series_id,
               appointments.created_at
        FROM appointments
        JOIN patients ON patients.id = appointments.patient_id
        LEFT JOIN appointment_types ON appointment_types.id = appointments.appointment_type_id
             AND appointment_types.facility_id = appointments.facility_id
        LEFT JOIN users AS practitioners ON practitioners.id = appointments.practitioner_user_id
             AND practitioners.facility_id = appointments.facility_id
        WHERE appointments.facility_id = $1
          AND appointments.id = $2
          AND patients.facility_id = $1
        "#,
    )
    .bind(facility_id)
    .bind(appointment_id)
    .fetch_optional(pool)
    .await?;

    row.map(appointment_from_row).transpose()
}

pub async fn update_appointment(
    pool: &PgPool,
    appointment: AppointmentUpdate,
) -> anyhow::Result<Option<AppointmentListItem>> {
    let mut transaction = pool.begin().await?;
    let parent: Option<Option<Uuid>> = sqlx::query_scalar(
        "SELECT clinic_session_id FROM appointments WHERE facility_id=$1 AND id=$2 AND status='scheduled'",
    ).bind(appointment.facility_id).bind(appointment.id).fetch_optional(&mut *transaction).await?;
    let Some(parent) = parent else {
        return Ok(None);
    };
    let locked_session = if let Some(session_id) = parent {
        Some(
            load_clinic_session_for_update(&mut transaction, appointment.facility_id, session_id)
                .await?,
        )
    } else {
        None
    };
    let existing = sqlx::query_as::<_, AppointmentRow>(
        r#"
        SELECT appointments.id,
               appointments.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               appointments.clinic_id,
               appointments.clinic_session_id,
               appointments.appointment_type_id,
               appointment_types.name AS appointment_type_name,
               appointments.practitioner_user_id,
               practitioners.display_name AS practitioner_display_name,
               appointments.starts_at,
               appointments.ends_at,
               appointments.status,
               appointments.cancellation_reason,
               appointments.overbook_reason,
               appointments.series_id,
               appointments.created_at
        FROM appointments
        JOIN patients ON patients.id = appointments.patient_id
        LEFT JOIN appointment_types ON appointment_types.id = appointments.appointment_type_id
             AND appointment_types.facility_id = appointments.facility_id
        LEFT JOIN users AS practitioners ON practitioners.id = appointments.practitioner_user_id
             AND practitioners.facility_id = appointments.facility_id
        WHERE appointments.facility_id = $1
          AND appointments.id = $2
          AND appointments.status = 'scheduled'
          AND patients.facility_id = $1
        FOR UPDATE OF appointments
        "#,
    )
    .bind(appointment.facility_id)
    .bind(appointment.id)
    .fetch_optional(&mut *transaction)
    .await?;

    let Some(existing) = existing else {
        return Ok(None);
    };
    let starts_at = appointment.starts_at.unwrap_or(existing.starts_at);
    let ends_at = appointment.ends_at.unwrap_or(existing.ends_at);
    if ends_at <= starts_at {
        anyhow::bail!("appointment end time must be after start time");
    }

    if existing.clinic_session_id != parent {
        anyhow::bail!("appointment session changed; reload before rescheduling");
    }
    let proposed = NewBookedAppointment {
        id: appointment.id,
        facility_id: appointment.facility_id,
        patient_id: existing.patient_id,
        clinic_id: existing.clinic_id,
        clinic_session_id: existing.clinic_session_id,
        appointment_type_id: existing.appointment_type_id,
        practitioner_user_id: existing.practitioner_user_id,
        starts_at,
        ends_at,
        overbook_reason: existing.overbook_reason.clone(),
        series_id: existing.series_id,
        created_by_user_id: appointment.actor_user_id,
    };
    if let Some(session) = &locked_session {
        validate_session_booking_excluding(
            &mut transaction,
            session,
            &proposed,
            Some(appointment.id),
        )
        .await?;
    }
    if existing.starts_at != starts_at || existing.ends_at != ends_at {
        let practitioner = proposed.practitioner_user_id.or_else(|| {
            locked_session
                .as_ref()
                .and_then(|session| session.practitioner_user_id)
        });
        reserve_booking_time(&mut transaction, &proposed, practitioner).await?;
    }

    let row = sqlx::query_as::<_, AppointmentRow>(
        r#"
        WITH updated AS (
            UPDATE appointments
            SET starts_at = $3,
                ends_at = $4,
                updated_at = now()
            WHERE facility_id = $1
              AND id = $2
              AND status = 'scheduled'
            RETURNING id,
                      patient_id,
                      clinic_id,
                      clinic_session_id,
                      appointment_type_id,
                      practitioner_user_id,
                      series_id,
                      starts_at,
                      ends_at,
                      status,
                      cancellation_reason,
                      overbook_reason,
                      created_at
        )
        SELECT updated.id,
               updated.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               updated.clinic_id,
               updated.clinic_session_id,
               updated.appointment_type_id,
               appointment_types.name AS appointment_type_name,
               updated.practitioner_user_id,
               practitioners.display_name AS practitioner_display_name,
               updated.starts_at,
               updated.ends_at,
               updated.status,
               updated.cancellation_reason,
               updated.overbook_reason,
               updated.series_id,
               updated.created_at
        FROM updated
        JOIN patients ON patients.id = updated.patient_id
        LEFT JOIN appointment_types ON appointment_types.id = updated.appointment_type_id
             AND appointment_types.facility_id = $1
        LEFT JOIN users AS practitioners ON practitioners.id = updated.practitioner_user_id
             AND practitioners.facility_id = $1
        WHERE patients.facility_id = $1
        "#,
    )
    .bind(appointment.facility_id)
    .bind(appointment.id)
    .bind(starts_at)
    .bind(ends_at)
    .fetch_optional(&mut *transaction)
    .await?;

    if starts_at != existing.starts_at || ends_at != existing.ends_at {
        insert_appointment_history(
            &mut transaction,
            appointment.facility_id,
            appointment.id,
            "rescheduled",
            appointment.actor_user_id,
            None,
            Some(existing.starts_at),
            Some(existing.ends_at),
            Some(starts_at),
            Some(ends_at),
        )
        .await?;
    }

    transaction.commit().await?;
    row.map(appointment_from_row).transpose()
}

pub async fn cancel_appointment(
    pool: &PgPool,
    facility_id: Uuid,
    appointment_id: Uuid,
    actor_user_id: Uuid,
    reason: String,
) -> anyhow::Result<Option<AppointmentListItem>> {
    let reason = reason.trim().to_owned();
    if reason.is_empty() {
        anyhow::bail!("appointment cancellation reason is required");
    }
    let mut transaction = pool.begin().await?;
    let row = sqlx::query_as::<_, AppointmentRow>(
        r#"
        WITH updated AS (
            UPDATE appointments
            SET status = $3,
                cancellation_reason = $4,
                cancelled_at = now(),
                cancelled_by_user_id = $5,
                updated_at = now()
            WHERE facility_id = $1
              AND id = $2
              AND status = 'scheduled'
            RETURNING id,
                      patient_id,
                      clinic_id,
                      clinic_session_id,
                      appointment_type_id,
                      practitioner_user_id,
                      series_id,
                      starts_at,
                      ends_at,
                      status,
                      cancellation_reason,
                      overbook_reason,
                      created_at
        )
        SELECT updated.id,
               updated.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               updated.clinic_id,
               updated.clinic_session_id,
               updated.appointment_type_id,
               appointment_types.name AS appointment_type_name,
               updated.practitioner_user_id,
               practitioners.display_name AS practitioner_display_name,
               updated.starts_at,
               updated.ends_at,
               updated.status,
               updated.cancellation_reason,
               updated.overbook_reason,
               updated.series_id,
               updated.created_at
        FROM updated
        JOIN patients ON patients.id = updated.patient_id
        LEFT JOIN appointment_types ON appointment_types.id = updated.appointment_type_id
             AND appointment_types.facility_id = $1
        LEFT JOIN users AS practitioners ON practitioners.id = updated.practitioner_user_id
             AND practitioners.facility_id = $1
        WHERE patients.facility_id = $1
        "#,
    )
    .bind(facility_id)
    .bind(appointment_id)
    .bind(codec::encode(AppointmentStatus::Cancelled)?)
    .bind(&reason)
    .bind(actor_user_id)
    .fetch_optional(&mut *transaction)
    .await?;

    if row.is_some() {
        insert_appointment_history(
            &mut transaction,
            facility_id,
            appointment_id,
            "cancelled",
            actor_user_id,
            Some(&reason),
            None,
            None,
            None,
            None,
        )
        .await?;
    }

    transaction.commit().await?;
    row.map(appointment_from_row).transpose()
}

pub async fn list_visits(
    pool: &PgPool,
    facility_id: Uuid,
    filters: VisitFilters,
    cursor: Option<CareCursor>,
    limit: i64,
) -> anyhow::Result<Vec<VisitListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT visits.id,
               visits.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               visits.appointment_id,
               encounter_scope.id AS encounter_id,
               visits.clinic_id,
               visits.status,
               visits.checked_in_at
        FROM visits
        JOIN patients ON patients.id = visits.patient_id
        LEFT JOIN appointments
          ON appointments.id = visits.appointment_id
         AND appointments.facility_id = visits.facility_id
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = visits.facility_id
              AND encounters.visit_id = visits.id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE visits.facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND patients.facility_id = ");
    query.push_bind(facility_id);

    if let Some(clinic_id) = filters.clinic_id {
        query.push(" AND visits.clinic_id = ");
        query.push_bind(clinic_id);
    }

    if let Some(practitioner_user_id) = filters.practitioner_user_id {
        query.push(" AND appointments.practitioner_user_id = ");
        query.push_bind(practitioner_user_id);
    }

    if let Some(status) = filters.status {
        query.push(" AND visits.status = ");
        query.push_bind(codec::encode(status)?);
    } else if filters.active_only {
        query.push(" AND visits.status IN (");
        let active_statuses = [
            VisitStatus::Waiting,
            VisitStatus::Called,
            VisitStatus::InTriage,
            VisitStatus::Triaged,
            VisitStatus::InConsultation,
            VisitStatus::OnHold,
            VisitStatus::ReadyCheckout,
        ];
        for (index, status) in active_statuses.into_iter().enumerate() {
            if index > 0 {
                query.push(", ");
            }
            query.push_bind(codec::encode(status)?);
        }
        query.push(")");
    }

    if let Some(cursor) = cursor {
        query.push(" AND (visits.checked_in_at, visits.id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY visits.checked_in_at ASC, visits.id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query.build_query_as::<VisitRow>().fetch_all(pool).await?;
    rows.into_iter().map(visit_from_row).collect()
}

pub async fn appointment_history(
    pool: &PgPool,
    facility_id: Uuid,
    appointment_id: Uuid,
) -> anyhow::Result<Vec<AppointmentHistoryItem>> {
    let rows = sqlx::query_as::<_, AppointmentHistoryRow>(
        r#"
        SELECT id,
               appointment_id,
               event_type,
               reason,
               previous_starts_at,
               previous_ends_at,
               new_starts_at,
               new_ends_at,
               created_at
        FROM appointment_history
        WHERE facility_id = $1
          AND appointment_id = $2
        ORDER BY created_at ASC, id ASC
        "#,
    )
    .bind(facility_id)
    .bind(appointment_id)
    .fetch_all(pool)
    .await?;

    Ok(rows.into_iter().map(appointment_history_from_row).collect())
}

pub async fn create_appointment_series(
    pool: &PgPool,
    series: NewAppointmentSeries,
) -> anyhow::Result<AppointmentSeriesCreated> {
    if series.starts_at.is_empty() || series.starts_at.len() > 50 {
        anyhow::bail!("appointment series requires at least one date");
    }
    if series.duration_minutes <= 0 {
        anyhow::bail!("appointment series duration must be positive");
    }

    let mut transaction = pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO appointment_series (
            id,
            facility_id,
            patient_id,
            repeat_rule,
            selected_dates,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        "#,
    )
    .bind(series.id)
    .bind(series.facility_id)
    .bind(series.patient_id)
    .bind(series.repeat_rule.clone())
    .bind(sqlx::types::Json(json!(series.starts_at)))
    .bind(series.created_by_user_id)
    .execute(&mut *transaction)
    .await?;

    let mut appointments = Vec::with_capacity(series.starts_at.len());
    for starts_at in &series.starts_at {
        let ends_at = starts_at
            .checked_add_signed(
                chrono::Duration::try_minutes(series.duration_minutes)
                    .ok_or_else(|| anyhow::anyhow!("invalid appointment duration"))?,
            )
            .ok_or_else(|| anyhow::anyhow!("invalid appointment duration"))?;
        let appointment = create_booked_appointment_in_transaction(
            pool,
            &mut transaction,
            NewBookedAppointment {
                id: Uuid::new_v4(),
                facility_id: series.facility_id,
                patient_id: series.patient_id,
                clinic_id: series.clinic_id,
                clinic_session_id: series.clinic_session_id,
                appointment_type_id: series.appointment_type_id,
                practitioner_user_id: series.practitioner_user_id,
                starts_at: *starts_at,
                ends_at,
                overbook_reason: None,
                series_id: Some(series.id),
                created_by_user_id: series.created_by_user_id,
            },
        )
        .await?;
        appointments.push(appointment);
    }

    transaction.commit().await?;
    Ok(AppointmentSeriesCreated {
        series_id: series.id,
        appointments,
    })
}

pub async fn get_visit(
    pool: &PgPool,
    facility_id: Uuid,
    visit_id: Uuid,
) -> anyhow::Result<Option<VisitListItem>> {
    let row = sqlx::query_as::<_, VisitRow>(
        r#"
        SELECT visits.id,
               visits.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               visits.appointment_id,
               encounter_scope.id AS encounter_id,
               visits.clinic_id,
               visits.status,
               visits.checked_in_at
        FROM visits
        JOIN patients ON patients.id = visits.patient_id
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = visits.facility_id
              AND encounters.visit_id = visits.id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE visits.facility_id = $1
          AND patients.facility_id = $1
          AND visits.id = $2
        "#,
    )
    .bind(facility_id)
    .bind(visit_id)
    .fetch_optional(pool)
    .await?;

    row.map(visit_from_row).transpose()
}

async fn visit_by_id_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    visit_id: Uuid,
) -> anyhow::Result<Option<VisitListItem>> {
    let row = sqlx::query_as::<_, VisitRow>(
        r#"
        SELECT visits.id,
               visits.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               visits.appointment_id,
               encounter_scope.id AS encounter_id,
               visits.clinic_id,
               visits.status,
               visits.checked_in_at
        FROM visits
        JOIN patients ON patients.id = visits.patient_id
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = visits.facility_id
              AND encounters.visit_id = visits.id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE visits.facility_id = $1
          AND patients.facility_id = $1
          AND visits.id = $2
        "#,
    )
    .bind(facility_id)
    .bind(visit_id)
    .fetch_optional(&mut **tx)
    .await?;

    row.map(visit_from_row).transpose()
}

pub async fn check_in_visit(pool: &PgPool, visit: NewVisit) -> anyhow::Result<VisitListItem> {
    let clinic_id = resolve_visit_clinic_id(pool, visit.facility_id, visit.clinic_id).await?;
    let mut transaction = pool.begin().await?;
    // Arrival and cancellation must decide against the same locked parent. A
    // service-layer precheck cannot prevent a cancelled booking being revived.
    if let Some(appointment_id) = visit.appointment_id {
        let status: Option<String> = sqlx::query_scalar(
            "SELECT status FROM appointments WHERE facility_id=$1 AND id=$2 AND patient_id=$3 FOR UPDATE",
        ).bind(visit.facility_id).bind(appointment_id).bind(visit.patient_id)
            .fetch_optional(&mut *transaction).await?;
        if !matches!(status.as_deref(), Some("scheduled" | "checked_in")) {
            anyhow::bail!("appointment is no longer available for arrival");
        }
    }
    let row = sqlx::query_as::<_, VisitRow>(
        r#"
        WITH inserted AS (
            INSERT INTO visits (
                id,
                facility_id,
                patient_id,
                appointment_id,
                clinic_id,
                status,
                created_by_user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (facility_id, appointment_id)
            WHERE appointment_id IS NOT NULL
            DO UPDATE SET updated_at = visits.updated_at
            RETURNING id,
                      patient_id,
                      appointment_id,
                      clinic_id,
                      status,
                      checked_in_at
        )
        SELECT inserted.id,
               inserted.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               inserted.appointment_id,
               NULL::uuid AS encounter_id,
               inserted.clinic_id,
               inserted.status,
               inserted.checked_in_at
        FROM inserted
        JOIN patients ON patients.id = inserted.patient_id
        "#,
    )
    .bind(visit.id)
    .bind(visit.facility_id)
    .bind(visit.patient_id)
    .bind(visit.appointment_id)
    .bind(clinic_id)
    .bind(codec::encode(VisitStatus::Waiting)?)
    .bind(visit.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    if let Some(appointment_id) = visit.appointment_id {
        sqlx::query(
            r#"
            UPDATE appointments
            SET status = $1,
                updated_at = now()
            WHERE facility_id = $2
              AND id = $3
              AND patient_id = $4
            "#,
        )
        .bind(codec::encode(AppointmentStatus::CheckedIn)?)
        .bind(visit.facility_id)
        .bind(appointment_id)
        .bind(visit.patient_id)
        .execute(&mut *transaction)
        .await?;
    }

    transaction.commit().await?;
    visit_from_row(row)
}

pub async fn update_visit_status(
    pool: &PgPool,
    facility_id: Uuid,
    visit_id: Uuid,
    status: VisitStatus,
) -> anyhow::Result<Option<VisitListItem>> {
    let mut tx = pool.begin().await?;
    let result = update_visit_status_tx(&mut tx, facility_id, visit_id, status).await?;
    tx.commit().await?;
    Ok(result)
}

async fn update_visit_status_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    visit_id: Uuid,
    status: VisitStatus,
) -> anyhow::Result<Option<VisitListItem>> {
    let status_code = codec::encode(status)?;
    let timestamp_column = match status {
        VisitStatus::Called => "called_at",
        VisitStatus::InConsultation => "consultation_started_at",
        VisitStatus::CheckedOut => "checked_out_at",
        _ => "",
    };
    let mut sql = String::from(
        r#"
        WITH updated AS (
            UPDATE visits
            SET status = $1,
        "#,
    );
    if timestamp_column.is_empty() {
        sql.push_str("updated_at = now()");
    } else {
        sql.push_str(timestamp_column);
        sql.push_str(" = COALESCE(");
        sql.push_str(timestamp_column);
        sql.push_str(", now()), updated_at = now()");
    }
    sql.push_str(
        r#"
            WHERE facility_id = $2 AND id = $3
            RETURNING id,
                      patient_id,
                      appointment_id,
                      clinic_id,
                      status,
                      checked_in_at
        )
        SELECT updated.id,
               updated.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               updated.appointment_id,
               encounter_scope.id AS encounter_id,
               updated.clinic_id,
               updated.status,
               updated.checked_in_at
        FROM updated
        JOIN patients ON patients.id = updated.patient_id
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = $2
              AND encounters.visit_id = updated.id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE patients.facility_id = $2
        "#,
    );

    let row = sqlx::query_as::<_, VisitRow>(&sql)
        .bind(status_code)
        .bind(facility_id)
        .bind(visit_id)
        .fetch_optional(&mut **tx)
        .await?;

    row.map(visit_from_row).transpose()
}

pub async fn list_triage(
    pool: &PgPool,
    facility_id: Uuid,
    page: TriageQueuePage,
    limit: i64,
    filters: TriageFilters,
) -> anyhow::Result<Vec<TriageListItem>> {
    const ACUITY_RANK: &str = "CASE triage_queue.acuity WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 WHEN 'routine' THEN 2 ELSE 3 END";

    let (active, cursor, acuity_rank) = match page {
        TriageQueuePage::Arrival(cursor) => (false, cursor, None),
        TriageQueuePage::Active(None) => (true, None, None),
        TriageQueuePage::Active(Some(cursor)) => {
            (true, Some(cursor.arrival), Some(cursor.acuity_rank))
        }
    };
    let arrival_order = "triage_queue.created_at, triage_queue.id";
    let order_columns = if active {
        format!("{ACUITY_RANK}, {arrival_order}")
    } else {
        arrival_order.to_owned()
    };

    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        WITH triage_page AS (
            SELECT triage_queue.id,
                   triage_queue.facility_id,
                   triage_queue.visit_id,
                   triage_queue.patient_id,
                   patients.patient_code,
                   patients.first_name || ' ' || patients.last_name AS patient_display_name,
                   triage_queue.acuity,
                   triage_queue.status,
                   triage_queue.assigned_to_user_id,
                   triage_queue.triage_notes,
                   triage_queue.created_at
            FROM triage_queue
            JOIN patients ON patients.id = triage_queue.patient_id
                         AND patients.facility_id = triage_queue.facility_id
            JOIN visits ON visits.id = triage_queue.visit_id
                       AND visits.facility_id = triage_queue.facility_id
                       AND visits.patient_id = triage_queue.patient_id
            WHERE triage_queue.facility_id =
        "#,
    );
    query.push_bind(facility_id);

    if active {
        query.push(" AND triage_queue.status IN ('waiting', 'assigned')");
    }
    if let Some(acuity) = filters.acuity {
        query.push(" AND triage_queue.acuity = ");
        query.push_bind(codec::encode(acuity)?);
    }
    if let Some(status) = filters.status {
        query.push(" AND triage_queue.status = ");
        query.push_bind(codec::encode(status)?);
    }
    if let Some(assigned_to_user_id) = filters.assigned_to_user_id {
        query.push(" AND triage_queue.assigned_to_user_id = ");
        query.push_bind(assigned_to_user_id);
    }

    if let Some(cursor) = cursor {
        query.push(" AND (").push(&order_columns).push(") > (");
        if let Some(rank) = acuity_rank {
            query.push_bind(rank).push(", ");
        }
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query
        .push(" ORDER BY ")
        .push(&order_columns)
        .push(" LIMIT ")
        .push_bind(limit);
    query.push(
        r#"
        )
        SELECT triage_queue.id,
               triage_queue.visit_id,
               encounter_scope.id AS encounter_id,
               triage_queue.patient_id,
               triage_queue.patient_code,
               triage_queue.patient_display_name,
               triage_queue.acuity,
               triage_queue.status,
               triage_queue.assigned_to_user_id,
               triage_queue.triage_notes,
               triage_queue.created_at,
               assigned_to.display_name AS assigned_to_name
        FROM triage_page AS triage_queue
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = triage_queue.assigned_to_user_id
         AND assigned_to.facility_id = triage_queue.facility_id
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = triage_queue.facility_id
              AND encounters.visit_id = triage_queue.visit_id
              AND encounters.patient_id = triage_queue.patient_id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        ORDER BY
        "#,
    );
    query.push(&order_columns);

    let rows = query.build_query_as::<TriageRow>().fetch_all(pool).await?;
    rows.into_iter().map(triage_from_row).collect()
}

async fn authorize_triage_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    actor: &mut lifecycle::CareActor,
    facility_id: Uuid,
) -> anyhow::Result<()> {
    use hms_domain::deployment::{FeatureKey, PermissionCode};
    if actor.identity.facility_id != facility_id {
        return Err(lifecycle::CareLifecycleError::Unavailable.into());
    }
    lifecycle::purpose(
        actor,
        PermissionCode::NursingTaskManage,
        FeatureKey::Emergency,
    )?;
    lifecycle::authority_tx(tx, actor).await
}

pub async fn create_triage(pool: &PgPool, triage: NewTriage) -> anyhow::Result<TriageListItem> {
    create_triage_impl(pool, None, triage).await
}

pub async fn create_triage_authorized(
    pool: &PgPool,
    actor: lifecycle::CareActor,
    triage: NewTriage,
) -> anyhow::Result<TriageListItem> {
    if actor.identity.user_id != triage.created_by_user_id {
        return Err(lifecycle::CareLifecycleError::Unavailable.into());
    }
    create_triage_impl(pool, Some(actor), triage).await
}

async fn create_triage_impl(
    pool: &PgPool,
    mut actor: Option<lifecycle::CareActor>,
    triage: NewTriage,
) -> anyhow::Result<TriageListItem> {
    let mut transaction = pool.begin().await?;
    if let Some(actor) = actor.as_mut() {
        authorize_triage_tx(&mut transaction, actor, triage.facility_id).await?;
    }
    let row = sqlx::query_as::<_, TriageRow>(
        r#"
        WITH inserted AS (
            INSERT INTO triage_queue (
                id,
                facility_id,
                visit_id,
                patient_id,
                acuity,
                status,
                created_by_user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id,
                      visit_id,
                      patient_id,
                      acuity,
                      status,
                      assigned_to_user_id,
                      triage_notes,
                      created_at
        )
        SELECT inserted.id,
               inserted.visit_id,
               encounter_scope.id AS encounter_id,
               inserted.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               inserted.acuity,
               inserted.status,
               inserted.assigned_to_user_id,
               assigned_to.display_name AS assigned_to_name,
               inserted.triage_notes,
               inserted.created_at
        FROM inserted
        JOIN patients ON patients.id = inserted.patient_id
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = inserted.assigned_to_user_id
         AND assigned_to.facility_id = $2
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = $2
              AND encounters.visit_id = inserted.visit_id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        "#,
    )
    .bind(triage.id)
    .bind(triage.facility_id)
    .bind(triage.visit_id)
    .bind(triage.patient_id)
    .bind(codec::encode(triage.acuity)?)
    .bind(codec::encode(TriageStatus::Waiting)?)
    .bind(triage.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    sqlx::query(
        r#"
        UPDATE visits
        SET status = $1,
            updated_at = now()
        WHERE facility_id = $2
          AND id = $3
          AND patient_id = $4
        "#,
    )
    .bind(codec::encode(VisitStatus::InTriage)?)
    .bind(triage.facility_id)
    .bind(triage.visit_id)
    .bind(triage.patient_id)
    .execute(&mut *transaction)
    .await?;

    if let Some(actor) = actor.as_ref() {
        lifecycle::deadline_tx(&mut transaction, actor).await?;
    }
    transaction.commit().await?;
    triage_from_row(row)
}

pub async fn create_emergency_visit_with_triage(
    pool: &PgPool,
    mut actor: lifecycle::CareActor,
    visit: NewVisit,
    triage: NewTriage,
) -> anyhow::Result<(VisitListItem, TriageListItem)> {
    if actor.identity.user_id != triage.created_by_user_id
        || actor.identity.user_id != visit.created_by_user_id
    {
        return Err(lifecycle::CareLifecycleError::Unavailable.into());
    }
    if visit.id != triage.visit_id
        || visit.facility_id != triage.facility_id
        || visit.patient_id != triage.patient_id
    {
        anyhow::bail!("emergency visit and triage identifiers do not match");
    }

    let clinic_id = resolve_visit_clinic_id(pool, visit.facility_id, visit.clinic_id).await?;
    let mut transaction = pool.begin().await?;
    authorize_triage_tx(&mut transaction, &mut actor, triage.facility_id).await?;
    let mut visit_row = sqlx::query_as::<_, VisitRow>(
        r#"
        WITH inserted AS (
            INSERT INTO visits (
                id,
                facility_id,
                patient_id,
                appointment_id,
                clinic_id,
                status,
                created_by_user_id
            )
            VALUES ($1, $2, $3, NULL, $4, $5, $6)
            RETURNING id,
                      patient_id,
                      appointment_id,
                      clinic_id,
                      status,
                      checked_in_at
        )
        SELECT inserted.id,
               inserted.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               inserted.appointment_id,
               NULL::uuid AS encounter_id,
               inserted.clinic_id,
               inserted.status,
               inserted.checked_in_at
        FROM inserted
        JOIN patients ON patients.id = inserted.patient_id
        "#,
    )
    .bind(visit.id)
    .bind(visit.facility_id)
    .bind(visit.patient_id)
    .bind(clinic_id)
    .bind(codec::encode(VisitStatus::Waiting)?)
    .bind(visit.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    let triage_row = sqlx::query_as::<_, TriageRow>(
        r#"
        WITH inserted AS (
            INSERT INTO triage_queue (
                id,
                facility_id,
                visit_id,
                patient_id,
                acuity,
                status,
                created_by_user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id,
                      visit_id,
                      patient_id,
                      acuity,
                      status,
                      assigned_to_user_id,
                      triage_notes,
                      created_at
        )
        SELECT inserted.id,
               inserted.visit_id,
               NULL::uuid AS encounter_id,
               inserted.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               inserted.acuity,
               inserted.status,
               inserted.assigned_to_user_id,
               assigned_to.display_name AS assigned_to_name,
               inserted.triage_notes,
               inserted.created_at
        FROM inserted
        JOIN patients ON patients.id = inserted.patient_id
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = inserted.assigned_to_user_id
         AND assigned_to.facility_id = $2
        "#,
    )
    .bind(triage.id)
    .bind(triage.facility_id)
    .bind(triage.visit_id)
    .bind(triage.patient_id)
    .bind(codec::encode(triage.acuity)?)
    .bind(codec::encode(TriageStatus::Waiting)?)
    .bind(triage.created_by_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    sqlx::query(
        r#"
        UPDATE visits
        SET status = $1,
            updated_at = now()
        WHERE facility_id = $2
          AND id = $3
          AND patient_id = $4
        "#,
    )
    .bind(codec::encode(VisitStatus::InTriage)?)
    .bind(visit.facility_id)
    .bind(visit.id)
    .bind(visit.patient_id)
    .execute(&mut *transaction)
    .await?;

    visit_row.status = codec::encode(VisitStatus::InTriage)?;
    lifecycle::deadline_tx(&mut transaction, &actor).await?;
    transaction.commit().await?;
    Ok((visit_from_row(visit_row)?, triage_from_row(triage_row)?))
}

pub async fn assess_triage(
    pool: &PgPool,
    facility_id: Uuid,
    triage_id: Uuid,
    assessment: TriageAssessmentRequest,
) -> anyhow::Result<Option<TriageListItem>> {
    assess_triage_impl(pool, None, facility_id, triage_id, assessment).await
}

pub async fn assess_triage_authorized(
    pool: &PgPool,
    actor: lifecycle::CareActor,
    triage_id: Uuid,
    assessment: TriageAssessmentRequest,
) -> anyhow::Result<Option<TriageListItem>> {
    let facility_id = actor.identity.facility_id;
    assess_triage_impl(pool, Some(actor), facility_id, triage_id, assessment).await
}

async fn assess_triage_impl(
    pool: &PgPool,
    mut actor: Option<lifecycle::CareActor>,
    facility_id: Uuid,
    triage_id: Uuid,
    assessment: TriageAssessmentRequest,
) -> anyhow::Result<Option<TriageListItem>> {
    let mut transaction = pool.begin().await?;
    if let Some(actor) = actor.as_mut() {
        authorize_triage_tx(&mut transaction, actor, facility_id).await?;
    }
    let acuity = assessment.acuity.map(codec::encode).transpose()?;
    let row = sqlx::query_as::<_, TriageRow>(
        r#"
        WITH updated AS (
            UPDATE triage_queue
            SET acuity = COALESCE($1, acuity),
                triage_notes = COALESCE($2, triage_notes),
                status = $3,
                updated_at = now()
            WHERE facility_id = $4
              AND id = $5
              AND status IN ($6, $7, $8)
            RETURNING id,
                      visit_id,
                      patient_id,
                      acuity,
                      status,
                      assigned_to_user_id,
                      triage_notes,
                      created_at
        )
        SELECT updated.id,
               updated.visit_id,
               encounter_scope.id AS encounter_id,
               updated.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               updated.acuity,
               updated.status,
               updated.assigned_to_user_id,
               assigned_to.display_name AS assigned_to_name,
               updated.triage_notes,
               updated.created_at
        FROM updated
        JOIN patients ON patients.id = updated.patient_id
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = updated.assigned_to_user_id
         AND assigned_to.facility_id = $4
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = $4
              AND encounters.visit_id = updated.visit_id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE patients.facility_id = $4
        "#,
    )
    .bind(acuity)
    .bind(assessment.notes)
    .bind(codec::encode(TriageStatus::Completed)?)
    .bind(facility_id)
    .bind(triage_id)
    .bind(codec::encode(TriageStatus::Waiting)?)
    .bind(codec::encode(TriageStatus::Assigned)?)
    .bind(codec::encode(TriageStatus::Completed)?)
    .fetch_optional(&mut *transaction)
    .await?;

    if let Some(actor) = actor.as_ref() {
        lifecycle::deadline_tx(&mut transaction, actor).await?;
    }
    transaction.commit().await?;
    row.map(triage_from_row).transpose()
}

#[derive(Debug)]
pub struct TriageAssigneeUnavailable;

impl std::fmt::Display for TriageAssigneeUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("triage assignee is unavailable")
    }
}

impl std::error::Error for TriageAssigneeUnavailable {}

pub async fn assign_triage(
    pool: &PgPool,
    mut actor: lifecycle::CareActor,
    triage_id: Uuid,
    patient_id: Uuid,
    assigned_to_user_id: Uuid,
) -> anyhow::Result<Option<TriageListItem>> {
    let facility_id = actor.identity.facility_id;
    let mut tx = pool.begin().await?;
    authorize_triage_tx(&mut tx, &mut actor, facility_id).await?;
    let assignee = sqlx::query_scalar::<_, Uuid>(
        r#"
        SELECT users.id
        FROM staff_profiles
        JOIN users ON users.id = staff_profiles.user_id
                  AND users.facility_id = staff_profiles.facility_id
        WHERE staff_profiles.facility_id = $1
          AND staff_profiles.user_id = $2
          AND users.is_active
        FOR SHARE OF users, staff_profiles
        "#,
    )
    .bind(facility_id)
    .bind(assigned_to_user_id)
    .fetch_optional(&mut *tx)
    .await?;
    if assignee.is_none() {
        return Err(TriageAssigneeUnavailable.into());
    }

    lifecycle::triage_assignee_tx(&mut tx, &mut actor, assigned_to_user_id).await?;
    let row = sqlx::query_as::<_, TriageRow>(
        r#"
        WITH updated AS (
            UPDATE triage_queue
            SET status = $1,
                assigned_to_user_id = $2,
                assigned_at = COALESCE(assigned_at, now()),
                updated_at = now()
            WHERE facility_id = $3
              AND id = $4
              AND status IN ($5, $6)
              AND patient_id = $7
              AND EXISTS (
                  SELECT 1 FROM visits
                  WHERE visits.id = triage_queue.visit_id
                    AND visits.facility_id = triage_queue.facility_id
                    AND visits.patient_id = triage_queue.patient_id
              )
            RETURNING id,
                      visit_id,
                      patient_id,
                      acuity,
                      status,
                      assigned_to_user_id,
                      triage_notes,
                      created_at
        )
        SELECT updated.id,
               updated.visit_id,
               encounter_scope.id AS encounter_id,
               updated.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               updated.acuity,
               updated.status,
               updated.assigned_to_user_id,
               assigned_to.display_name AS assigned_to_name,
               updated.triage_notes,
               updated.created_at
        FROM updated
        JOIN patients ON patients.id = updated.patient_id
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = updated.assigned_to_user_id
         AND assigned_to.facility_id = $3
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = $3
              AND encounters.visit_id = updated.visit_id
              AND encounters.patient_id = updated.patient_id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE patients.facility_id = $3
        "#,
    )
    .bind(codec::encode(TriageStatus::Assigned)?)
    .bind(assigned_to_user_id)
    .bind(facility_id)
    .bind(triage_id)
    .bind(codec::encode(TriageStatus::Waiting)?)
    .bind(codec::encode(TriageStatus::Assigned)?)
    .bind(patient_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };
    let triage = triage_from_row(row)?;
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(Some(triage))
}

pub async fn cancel_triage(
    pool: &PgPool,
    facility_id: Uuid,
    triage_id: Uuid,
) -> anyhow::Result<Option<TriageListItem>> {
    cancel_triage_impl(pool, None, facility_id, triage_id).await
}

pub async fn cancel_triage_authorized(
    pool: &PgPool,
    actor: lifecycle::CareActor,
    triage_id: Uuid,
) -> anyhow::Result<Option<TriageListItem>> {
    let facility_id = actor.identity.facility_id;
    cancel_triage_impl(pool, Some(actor), facility_id, triage_id).await
}

async fn cancel_triage_impl(
    pool: &PgPool,
    mut actor: Option<lifecycle::CareActor>,
    facility_id: Uuid,
    triage_id: Uuid,
) -> anyhow::Result<Option<TriageListItem>> {
    let mut transaction = pool.begin().await?;
    if let Some(actor) = actor.as_mut() {
        authorize_triage_tx(&mut transaction, actor, facility_id).await?;
    }
    let row = sqlx::query_as::<_, TriageRow>(
        r#"
        WITH updated AS (
            UPDATE triage_queue
            SET status = $1,
                updated_at = now()
            WHERE facility_id = $2
              AND id = $3
              AND status = $4
            RETURNING id,
                      visit_id,
                      patient_id,
                      acuity,
                      status,
                      assigned_to_user_id,
                      triage_notes,
                      created_at
        )
        SELECT updated.id,
               updated.visit_id,
               encounter_scope.id AS encounter_id,
               updated.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               updated.acuity,
               updated.status,
               updated.assigned_to_user_id,
               assigned_to.display_name AS assigned_to_name,
               updated.triage_notes,
               updated.created_at
        FROM updated
        JOIN patients ON patients.id = updated.patient_id
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = updated.assigned_to_user_id
         AND assigned_to.facility_id = $2
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = $2
              AND encounters.visit_id = updated.visit_id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE patients.facility_id = $2
        "#,
    )
    .bind(codec::encode(TriageStatus::Cancelled)?)
    .bind(facility_id)
    .bind(triage_id)
    .bind(codec::encode(TriageStatus::Waiting)?)
    .fetch_optional(&mut *transaction)
    .await?;

    if let Some(triage) = &row {
        sqlx::query(
            r#"
            UPDATE visits
            SET status = $1,
                updated_at = now()
            WHERE facility_id = $2
              AND id = $3
              AND patient_id = $4
            "#,
        )
        .bind(codec::encode(VisitStatus::Cancelled)?)
        .bind(facility_id)
        .bind(triage.visit_id)
        .bind(triage.patient_id)
        .execute(&mut *transaction)
        .await?;
    }

    if let Some(actor) = actor.as_ref() {
        lifecycle::deadline_tx(&mut transaction, actor).await?;
    }
    transaction.commit().await?;
    row.map(triage_from_row).transpose()
}

pub async fn get_triage(
    pool: &PgPool,
    facility_id: Uuid,
    triage_id: Uuid,
) -> anyhow::Result<Option<TriageListItem>> {
    let row = sqlx::query_as::<_, TriageRow>(
        r#"
        SELECT triage_queue.id,
               triage_queue.visit_id,
               encounter_scope.id AS encounter_id,
               triage_queue.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               triage_queue.acuity,
               triage_queue.status,
               triage_queue.assigned_to_user_id,
               assigned_to.display_name AS assigned_to_name,
               triage_queue.triage_notes,
               triage_queue.created_at
        FROM triage_queue
        JOIN patients ON patients.id = triage_queue.patient_id
        JOIN visits ON visits.id = triage_queue.visit_id
                   AND visits.facility_id = triage_queue.facility_id
                   AND visits.patient_id = triage_queue.patient_id
        LEFT JOIN users AS assigned_to
          ON assigned_to.id = triage_queue.assigned_to_user_id
         AND assigned_to.facility_id = triage_queue.facility_id
        LEFT JOIN LATERAL (
            SELECT encounters.id
            FROM encounters
            WHERE encounters.facility_id = triage_queue.facility_id
              AND encounters.visit_id = triage_queue.visit_id
              AND encounters.patient_id = triage_queue.patient_id
            ORDER BY encounters.started_at DESC, encounters.id DESC
            LIMIT 1
        ) AS encounter_scope ON TRUE
        WHERE triage_queue.facility_id = $1
          AND patients.facility_id = $1
          AND triage_queue.id = $2
        "#,
    )
    .bind(facility_id)
    .bind(triage_id)
    .fetch_optional(pool)
    .await?;

    row.map(triage_from_row).transpose()
}

pub async fn list_encounters(
    pool: &PgPool,
    facility_id: Uuid,
    filters: EncounterFilters,
    cursor: Option<CareCursor>,
    limit: i64,
) -> anyhow::Result<Vec<EncounterListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT encounters.id,
               encounters.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               encounters.visit_id,
               encounters.encounter_type,
               encounters.status,
               encounters.started_at,
               encounters.ended_at
        FROM encounters
        JOIN patients ON patients.id = encounters.patient_id
        WHERE encounters.facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND patients.facility_id = ");
    query.push_bind(facility_id);

    if let Some(patient_id) = filters.patient_id {
        query.push(" AND encounters.patient_id = ");
        query.push_bind(patient_id);
    }

    if let Some(status) = filters.status {
        if status == EncounterStatus::Completed {
            query.push(" AND encounters.status IN ('completed', 'finished')");
        } else {
            query.push(" AND encounters.status = ");
            query.push_bind(codec::encode(status)?);
        }
    }

    if let Some(encounter_type) = filters.encounter_type {
        query.push(" AND encounters.encounter_type = ");
        query.push_bind(codec::encode(encounter_type)?);
    }

    if let Some(date) = filters.date {
        let starts_at = date
            .and_hms_opt(0, 0, 0)
            .expect("valid encounter filter date")
            .and_utc();
        let ends_before = date
            .succ_opt()
            .and_then(|next_date| next_date.and_hms_opt(0, 0, 0))
            .expect("valid next-day encounter filter date")
            .and_utc();
        query.push(" AND encounters.started_at >= ");
        query.push_bind(starts_at);
        query.push(" AND encounters.started_at < ");
        query.push_bind(ends_before);
    }

    if let Some(pattern) = lower_like_contains_pattern(filters.patient_search.as_deref()) {
        query.push(
            r#" AND encounters.patient_id IN (
                SELECT search_patients.id
                FROM patients AS search_patients
                WHERE search_patients.facility_id = encounters.facility_id
                  AND lower(search_patients.patient_code || ' ' || search_patients.first_name || ' ' || search_patients.last_name) LIKE "#,
        );
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }

    if let Some(pattern) = like_contains_pattern(filters.practitioner_search.as_deref()) {
        query.push(
            r#" AND EXISTS (
                SELECT 1
                FROM care_team_assignments
                INNER JOIN users ON users.id = care_team_assignments.user_id
                WHERE care_team_assignments.encounter_id = encounters.id
                  AND care_team_assignments.is_active = TRUE
                  AND (users.display_name ILIKE "#,
        );
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR users.email ILIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\'))");
    }

    if let Some(cursor) = cursor {
        query.push(" AND (encounters.started_at, encounters.id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }

    query.push(" ORDER BY encounters.started_at ASC, encounters.id ASC LIMIT ");
    query.push_bind(limit);

    let rows = query
        .build_query_as::<EncounterRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(encounter_from_row).collect()
}

pub async fn get_encounter(
    pool: &PgPool,
    facility_id: Uuid,
    encounter_id: Uuid,
) -> anyhow::Result<Option<EncounterListItem>> {
    let row = sqlx::query_as::<_, EncounterRow>(
        r#"
        SELECT encounters.id,
               encounters.patient_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               encounters.visit_id,
               encounters.encounter_type,
               encounters.status,
               encounters.started_at,
               encounters.ended_at
        FROM encounters
        JOIN patients ON patients.id = encounters.patient_id
        WHERE encounters.facility_id = $1
          AND patients.facility_id = $1
          AND encounters.id = $2
        "#,
    )
    .bind(facility_id)
    .bind(encounter_id)
    .fetch_optional(pool)
    .await?;

    row.map(encounter_from_row).transpose()
}

pub async fn create_encounter(
    pool: &PgPool,
    encounter: NewEncounter,
) -> anyhow::Result<EncounterListItem> {
    lifecycle::create_encounter(pool, None, encounter).await
}

pub async fn update_encounter(
    pool: &PgPool,
    encounter: EncounterUpdate,
) -> anyhow::Result<Option<EncounterListItem>> {
    match lifecycle::update_encounter(pool, None, encounter).await {
        // Preserve the existing trusted repository return contract. HTTP uses
        // the authorized command and its definite typed terminal conflict.
        Err(error)
            if error.downcast_ref::<lifecycle::CareLifecycleError>()
                == Some(&lifecycle::CareLifecycleError::TerminalConflict) =>
        {
            Ok(None)
        }
        result => result,
    }
}

pub async fn update_encounter_status(
    pool: &PgPool,
    facility_id: Uuid,
    encounter_id: Uuid,
    status: EncounterStatus,
) -> anyhow::Result<Option<EncounterListItem>> {
    lifecycle::terminal_encounter(pool, None, facility_id, encounter_id, status).await
}

pub async fn list_care_team_assignments(
    pool: &PgPool,
    facility_id: Uuid,
    encounter_id: Uuid,
) -> anyhow::Result<Vec<CareTeamAssignment>> {
    let rows = sqlx::query_as::<_, CareTeamAssignmentRow>(
        r#"
        SELECT a.id, a.encounter_id, a.user_id, a.role, a.is_active, a.created_at
        FROM encounter_care_team_assignments a
        JOIN encounters e ON e.id = a.encounter_id AND e.facility_id = $1
        JOIN users u ON u.id = a.user_id AND u.facility_id = e.facility_id
        WHERE a.encounter_id = $2
        ORDER BY a.created_at ASC, a.id ASC
        "#,
    )
    .bind(facility_id)
    .bind(encounter_id)
    .fetch_all(pool)
    .await?;

    rows.into_iter()
        .map(care_team_assignment_from_row)
        .collect()
}

pub async fn create_care_team_assignment(
    pool: &PgPool,
    mut actor: lifecycle::CareActor,
    assignment: NewCareTeamAssignment,
) -> anyhow::Result<Option<CareTeamAssignment>> {
    use hms_domain::deployment::{FeatureKey, PermissionCode};

    lifecycle::purpose(
        &actor,
        PermissionCode::EncounterManage,
        FeatureKey::Encounters,
    )?;
    let facility_id = actor.identity.facility_id;
    let actor_id = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    crate::network::prelock_publication_users_tx(
        &mut tx,
        facility_id,
        actor_id,
        &[assignment.user_id],
    )
    .await?;
    lifecycle::authority_tx(&mut tx, &mut actor).await?;
    lifecycle::local_patient_tx(&mut tx, facility_id, assignment.patient_id).await?;
    let row = sqlx::query_as::<_, CareTeamAssignmentRow>(
        r#"
        INSERT INTO encounter_care_team_assignments (
            id,
            encounter_id,
            user_id,
            role,
            created_by_user_id
        )
        SELECT $1, e.id, u.id, $4, $5
        FROM encounters e
        JOIN users u ON u.facility_id = e.facility_id AND u.id = $3 AND u.is_active
        WHERE e.id = $2 AND e.facility_id = $6 AND e.patient_id = $7
        FOR SHARE OF e, u
        ON CONFLICT (encounter_id, user_id, role) DO UPDATE
        SET is_active = TRUE
        RETURNING id,
                  encounter_id,
                  user_id,
                  role,
                  is_active,
                  created_at
        "#,
    )
    .bind(assignment.id)
    .bind(assignment.encounter_id)
    .bind(assignment.user_id)
    .bind(codec::encode(assignment.role)?)
    .bind(actor_id)
    .bind(facility_id)
    .bind(assignment.patient_id)
    .fetch_optional(&mut *tx)
    .await?;
    let result = row.map(care_team_assignment_from_row).transpose()?;
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

pub(crate) async fn load_clinic_session_for_update(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    clinic_session_id: Uuid,
) -> anyhow::Result<ClinicSessionListItem> {
    let row = sqlx::query_as::<_, ClinicSessionRow>(
        r#"
        SELECT id,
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
        FROM clinic_sessions
        WHERE facility_id = $1
          AND id = $2
          AND is_active = true
        FOR UPDATE
        "#,
    )
    .bind(facility_id)
    .bind(clinic_session_id)
    .fetch_optional(&mut **transaction)
    .await?
    .ok_or(BookingRejection::InactiveSession)?;

    clinic_session_from_row(row)
}

/// New publications prove the full retained parent source. Existing care uses
/// its original identity and the unchanged rescheduling/closure validation.
pub(crate) async fn validate_new_session_source_tx(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    session: &ClinicSessionListItem,
) -> anyhow::Result<()> {
    if matches!(session.owner_type, ClinicSessionOwnerType::Facility)
        && session.owner_id.is_some_and(|owner| owner != facility_id)
    {
        return Err(BookingRejection::InactiveSession.into());
    }
    let malformed: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM clinic_session_appointment_types allowed
            LEFT JOIN appointment_types typ ON typ.id=allowed.appointment_type_id
            WHERE allowed.clinic_session_id=$1
              AND (allowed.facility_id<>$2 OR typ.facility_id IS DISTINCT FROM $2)
        )
        "#,
    )
    .bind(session.id)
    .bind(facility_id)
    .fetch_one(&mut **transaction)
    .await?;
    if malformed {
        return Err(BookingRejection::AppointmentTypeNotAllowed.into());
    }
    Ok(())
}

async fn validate_session_booking(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    session: &ClinicSessionListItem,
    appointment: &NewBookedAppointment,
) -> anyhow::Result<()> {
    validate_session_booking_excluding(transaction, session, appointment, None).await
}

async fn validate_session_booking_excluding(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    session: &ClinicSessionListItem,
    appointment: &NewBookedAppointment,
    excluding_appointment_id: Option<Uuid>,
) -> anyhow::Result<()> {
    if appointment.starts_at < session.starts_at || appointment.ends_at > session.ends_at {
        return Err(BookingRejection::OutsideSessionTime.into());
    }
    if let Some(session_practitioner_id) = session.practitioner_user_id {
        if let Some(appointment_practitioner_id) = appointment.practitioner_user_id {
            if appointment_practitioner_id != session_practitioner_id {
                return Err(BookingRejection::PractitionerMismatch.into());
            }
        }
    }
    if let Some(practitioner) = appointment
        .practitioner_user_id
        .or(session.practitioner_user_id)
    {
        let active: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM users WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE",
        )
        .bind(appointment.facility_id)
        .bind(practitioner)
        .fetch_optional(&mut **transaction)
        .await?;
        if active.is_none() {
            return Err(BookingRejection::InactivePractitioner.into());
        }
    }
    let constrained_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)
        FROM clinic_session_appointment_types
        WHERE facility_id = $1
          AND clinic_session_id = $2
        "#,
    )
    .bind(appointment.facility_id)
    .bind(session.id)
    .fetch_one(&mut **transaction)
    .await?;
    if constrained_count > 0 {
        let Some(appointment_type_id) = appointment.appointment_type_id else {
            return Err(BookingRejection::AppointmentTypeRequired.into());
        };
        let allowed: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT appointment_type_id
            FROM clinic_session_appointment_types
            WHERE facility_id = $1
              AND clinic_session_id = $2
              AND appointment_type_id = $3
            "#,
        )
        .bind(appointment.facility_id)
        .bind(session.id)
        .bind(appointment_type_id)
        .fetch_optional(&mut **transaction)
        .await?;
        if allowed.is_none() {
            return Err(BookingRejection::AppointmentTypeNotAllowed.into());
        }
    }

    let blocked_exists: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
        FROM appointment_blocked_times
        WHERE facility_id = $1
          AND starts_at < $3
          AND ends_at > $2
          AND (
              clinic_session_id = $4
              OR (
                  $5::uuid IS NOT NULL
                  AND practitioner_user_id = $5
              )
          )
        LIMIT 1
        "#,
    )
    .bind(appointment.facility_id)
    .bind(appointment.starts_at)
    .bind(appointment.ends_at)
    .bind(session.id)
    .bind(
        appointment
            .practitioner_user_id
            .or(session.practitioner_user_id),
    )
    .fetch_optional(&mut **transaction)
    .await?;
    if blocked_exists.is_some() {
        return Err(BookingRejection::BlockedTime.into());
    }

    let active_overlap_count: i64 = match session.mode {
        ClinicSessionMode::CapacityBlock => {
            sqlx::query_scalar(
                r#"
            SELECT COUNT(*)
            FROM appointments
            WHERE facility_id = $1
              AND clinic_session_id = $2
              AND status IN ('scheduled', 'checked_in')
              AND ($3::uuid IS NULL OR id <> $3)
            "#,
            )
            .bind(appointment.facility_id)
            .bind(session.id)
            .bind(excluding_appointment_id)
            .fetch_one(&mut **transaction)
            .await?
        }
        ClinicSessionMode::FixedSlot => {
            sqlx::query_scalar(
                r#"
            SELECT COUNT(*)
            FROM appointments
            WHERE facility_id = $1
              AND clinic_session_id = $2
              AND status IN ('scheduled', 'checked_in')
              AND starts_at < $4
              AND ends_at > $3
              AND ($5::uuid IS NULL OR id <> $5)
            "#,
            )
            .bind(appointment.facility_id)
            .bind(session.id)
            .bind(appointment.starts_at)
            .bind(appointment.ends_at)
            .bind(excluding_appointment_id)
            .fetch_one(&mut **transaction)
            .await?
        }
    };

    if active_overlap_count < i64::from(session.capacity) {
        return Ok(());
    }

    if !session.allow_overbooking {
        return Err(BookingRejection::CapacityFull.into());
    }
    let reason = appointment
        .overbook_reason
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if reason.is_none() {
        return Err(BookingRejection::OverbookingReasonRequired.into());
    }
    let allowed_total = i64::from(session.capacity) + i64::from(session.overbook_limit);
    if active_overlap_count >= allowed_total {
        return Err(BookingRejection::OverbookingLimitFull.into());
    }

    Ok(())
}

fn booking_time_key(facility: Uuid, participant: Uuid, purpose: u8) -> i64 {
    let mut hash = Sha256::new();
    hash.update(b"hms.booking.time.v1");
    hash.update(facility.as_bytes());
    hash.update([purpose]);
    hash.update(participant.as_bytes());
    i64::from_be_bytes(
        hash.finalize()[..8]
            .try_into()
            .expect("fixed digest length"),
    )
}

async fn reserve_booking_time(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    appointment: &NewBookedAppointment,
    practitioner: Option<Uuid>,
) -> anyhow::Result<()> {
    let facility = appointment.facility_id;
    let mut keys = vec![booking_time_key(facility, appointment.patient_id, 0)];
    if let Some(user) = practitioner {
        keys.push(booking_time_key(facility, user, 1));
    }
    keys.sort_unstable();
    keys.dedup();

    // Series already hold multiple session locks. Reserve time without waiting
    // behind an unrelated publisher that might need one of those sessions.
    // Read committed appointment state in a separate statement after the locks.
    let reserved: bool = sqlx::query_scalar(
        r#"
        SELECT bool_and(locked) FROM (
            SELECT pg_try_advisory_xact_lock(key) AS locked
            FROM unnest($1::bigint[]) AS scopes(key)
            ORDER BY key
        ) AS reservations
        "#,
    )
    .bind(&keys)
    .fetch_one(&mut **transaction)
    .await?;
    if !reserved {
        return Err(BookingRejection::BookingBusy.into());
    }

    if let (None, Some(user)) = (appointment.clinic_session_id, practitioner) {
        // Session admission already performs both of these checks for its
        // effective practitioner. A manual booking has no session admission.
        let active: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM users WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE",
        )
        .bind(facility)
        .bind(user)
        .fetch_optional(&mut **transaction)
        .await?;
        if active.is_none() {
            return Err(BookingRejection::InactivePractitioner.into());
        }
        let blocked: bool = sqlx::query_scalar(
            "SELECT EXISTS (
                SELECT 1 FROM appointment_blocked_times
                WHERE facility_id=$1 AND practitioner_user_id=$2 AND starts_at<$4 AND ends_at>$3
            )",
        )
        .bind(facility)
        .bind(user)
        .bind(appointment.starts_at)
        .bind(appointment.ends_at)
        .fetch_one(&mut **transaction)
        .await?;
        if blocked {
            return Err(BookingRejection::BlockedTime.into());
        }
    }

    let (patient_overlap, practitioner_overlap): (bool, bool) = sqlx::query_as(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM appointments
            WHERE facility_id=$1 AND patient_id=$2 AND id<>$3
              AND status IN ('scheduled', 'checked_in') AND starts_at<$5 AND ends_at>$4
        ), EXISTS (
            SELECT 1 FROM appointments
            WHERE facility_id=$1 AND practitioner_user_id=$6 AND id<>$3
              AND status IN ('scheduled', 'checked_in') AND starts_at<$5 AND ends_at>$4
              AND ($7::uuid IS NULL OR clinic_session_id IS DISTINCT FROM $7)
        )
        "#,
    )
    .bind(facility)
    .bind(appointment.patient_id)
    .bind(appointment.id)
    .bind(appointment.starts_at)
    .bind(appointment.ends_at)
    .bind(practitioner)
    .bind(appointment.clinic_session_id)
    .fetch_one(&mut **transaction)
    .await?;
    if patient_overlap {
        return Err(BookingRejection::PatientOverlap.into());
    }
    if practitioner_overlap {
        return Err(BookingRejection::PractitionerOverlap.into());
    }
    Ok(())
}

pub(crate) async fn insert_appointment_history(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    appointment_id: Uuid,
    event_type: &str,
    actor_user_id: Uuid,
    reason: Option<&str>,
    previous_starts_at: Option<DateTime<Utc>>,
    previous_ends_at: Option<DateTime<Utc>>,
    new_starts_at: Option<DateTime<Utc>>,
    new_ends_at: Option<DateTime<Utc>>,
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
            previous_starts_at,
            previous_ends_at,
            new_starts_at,
            new_ends_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(facility_id)
    .bind(appointment_id)
    .bind(event_type)
    .bind(actor_user_id)
    .bind(reason)
    .bind(previous_starts_at)
    .bind(previous_ends_at)
    .bind(new_starts_at)
    .bind(new_ends_at)
    .execute(&mut **transaction)
    .await?;

    Ok(())
}

async fn default_clinic_id(pool: &PgPool, facility_id: Uuid) -> anyhow::Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        r#"
        SELECT id
        FROM clinics
        WHERE facility_id = $1
          AND is_active = TRUE
        ORDER BY created_at ASC, id ASC
        LIMIT 1
        "#,
    )
    .bind(facility_id)
    .fetch_optional(pool)
    .await?)
}

async fn resolve_visit_clinic_id(
    pool: &PgPool,
    facility_id: Uuid,
    clinic_id: Option<Uuid>,
) -> anyhow::Result<Option<Uuid>> {
    if let Some(clinic_id) = clinic_id {
        return sqlx::query_scalar(
            r#"
            SELECT id
            FROM clinics
            WHERE facility_id = $1
              AND id = $2
              AND is_active = TRUE
            "#,
        )
        .bind(facility_id)
        .bind(clinic_id)
        .fetch_optional(pool)
        .await?
        .map(Some)
        .ok_or_else(|| anyhow::anyhow!("clinic is not active in facility"));
    }

    default_clinic_id(pool, facility_id).await
}

fn appointment_from_row(row: AppointmentRow) -> anyhow::Result<AppointmentListItem> {
    Ok(AppointmentListItem {
        id: row.id,
        patient_id: row.patient_id,
        patient_code: row.patient_code,
        patient_display_name: row.patient_display_name,
        clinic_id: row.clinic_id,
        clinic_session_id: row.clinic_session_id,
        appointment_type_id: row.appointment_type_id,
        appointment_type_name: row.appointment_type_name,
        practitioner_user_id: row.practitioner_user_id,
        practitioner_display_name: row.practitioner_display_name,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        status: codec::decode(&row.status)?,
        cancellation_reason: row.cancellation_reason,
        overbook_reason: row.overbook_reason,
        series_id: row.series_id,
        created_at: row.created_at,
    })
}

fn clinic_from_row(row: ClinicRow) -> ClinicListItem {
    ClinicListItem {
        id: row.id,
        code: row.code,
        name: row.name,
        is_active: row.is_active,
        created_at: row.created_at,
    }
}

fn clinic_session_from_row(row: ClinicSessionRow) -> anyhow::Result<ClinicSessionListItem> {
    Ok(ClinicSessionListItem {
        id: row.id,
        clinic_id: row.clinic_id,
        service_code: row.service_code,
        practitioner_user_id: row.practitioner_user_id,
        owner_type: codec::decode(&row.owner_type)?,
        owner_id: row.owner_id,
        name: row.name,
        mode: codec::decode(&row.mode)?,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        slot_minutes: row.slot_minutes,
        capacity: row.capacity,
        allow_overbooking: row.allow_overbooking,
        overbook_limit: row.overbook_limit,
        is_active: row.is_active,
        created_at: row.created_at,
    })
}

fn appointment_type_from_row(row: AppointmentTypeRow) -> AppointmentTypeListItem {
    AppointmentTypeListItem {
        id: row.id,
        code: row.code,
        name: row.name,
        default_duration_minutes: row.default_duration_minutes,
        is_active: row.is_active,
        created_at: row.created_at,
    }
}

fn appointment_history_from_row(row: AppointmentHistoryRow) -> AppointmentHistoryItem {
    AppointmentHistoryItem {
        id: row.id,
        appointment_id: row.appointment_id,
        event_type: row.event_type,
        reason: row.reason,
        previous_starts_at: row.previous_starts_at,
        previous_ends_at: row.previous_ends_at,
        new_starts_at: row.new_starts_at,
        new_ends_at: row.new_ends_at,
        created_at: row.created_at,
    }
}

fn visit_from_row(row: VisitRow) -> anyhow::Result<VisitListItem> {
    Ok(VisitListItem {
        id: row.id,
        patient_id: row.patient_id,
        patient_code: row.patient_code,
        patient_display_name: row.patient_display_name,
        appointment_id: row.appointment_id,
        encounter_id: row.encounter_id,
        clinic_id: row.clinic_id,
        status: codec::decode(&row.status)?,
        checked_in_at: row.checked_in_at,
    })
}

fn triage_from_row(row: TriageRow) -> anyhow::Result<TriageListItem> {
    Ok(TriageListItem {
        id: row.id,
        visit_id: row.visit_id,
        encounter_id: row.encounter_id,
        patient_id: row.patient_id,
        patient_code: row.patient_code,
        patient_display_name: row.patient_display_name,
        acuity: codec::decode(&row.acuity)?,
        status: codec::decode(&row.status)?,
        assigned_to_user_id: row.assigned_to_user_id,
        assigned_to_name: row.assigned_to_name,
        triage_notes: row.triage_notes,
        created_at: row.created_at,
    })
}

fn care_area_intake_idempotency_from_row(
    row: CareAreaIntakeIdempotencyRow,
) -> CareAreaIntakeIdempotencyRecord {
    CareAreaIntakeIdempotencyRecord {
        id: row.id,
        facility_id: row.facility_id,
        created_by_user_id: row.created_by_user_id,
        care_area: row.care_area,
        idempotency_key_hash: row.idempotency_key_hash,
        request_fingerprint: row.request_fingerprint,
        patient_id: row.patient_id,
        visit_id: row.visit_id,
        admission_case_id: row.admission_case_id,
        triage_id: row.triage_id,
        created_at: row.created_at,
        completed_at: row.completed_at,
    }
}

fn encounter_from_row(row: EncounterRow) -> anyhow::Result<EncounterListItem> {
    Ok(EncounterListItem {
        id: row.id,
        patient_id: row.patient_id,
        patient_code: row.patient_code,
        patient_display_name: row.patient_display_name,
        visit_id: row.visit_id,
        encounter_type: codec::decode(&row.encounter_type)?,
        status: codec::decode(&row.status)?,
        started_at: row.started_at,
        ended_at: row.ended_at,
    })
}

fn like_contains_pattern(search: Option<&str>) -> Option<String> {
    let trimmed = search?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let escaped = trimmed
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    Some(format!("%{escaped}%"))
}

fn lower_like_contains_pattern(search: Option<&str>) -> Option<String> {
    like_contains_pattern(search).map(|pattern| pattern.to_lowercase())
}

fn care_team_assignment_from_row(row: CareTeamAssignmentRow) -> anyhow::Result<CareTeamAssignment> {
    Ok(CareTeamAssignment {
        id: row.id,
        encounter_id: row.encounter_id,
        user_id: row.user_id,
        role: codec::decode(&row.role)?,
        is_active: row.is_active,
        created_at: row.created_at,
    })
}
