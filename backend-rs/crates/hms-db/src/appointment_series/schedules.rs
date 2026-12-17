use super::{create_series_tx, hash, normalize, SeriesActor, SeriesError};
use crate::{care, codec, PgPool};
use chrono::{DateTime, Utc};
use hms_domain::{
    appointment_series::*,
    deployment::{DeploymentProfile, FeatureKey, PermissionCode},
};
use serde_json::json;
use sqlx::{types::Json, Acquire, FromRow, Postgres, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

type Tx<'a> = Transaction<'a, Postgres>;
type Occurrences = Vec<AppointmentSeriesScheduledOccurrence>;

#[derive(Clone, Copy, Debug)]
pub enum SeriesScheduleError {
    Invalid,
    Disabled,
    ConfigurationChanged,
    RequestConflict,
    Final,
}

impl std::fmt::Display for SeriesScheduleError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(match self {
            Self::Invalid => "Review the exact slots and choose a future booking time and expiry.",
            Self::Disabled => "Automatic appointment booking is disabled for this facility.",
            Self::ConfigurationChanged => {
                "The facility booking setting changed. Review the current setting."
            }
            Self::RequestConflict => {
                "This request reference was already used for a different booking plan."
            }
            Self::Final => "This booking schedule is already final.",
        })
    }
}
impl std::error::Error for SeriesScheduleError {}

#[derive(FromRow)]
struct Automation {
    version: i64,
    enabled: bool,
    service_identity_id: Uuid,
}
impl From<Automation> for AppointmentSeriesAutomation {
    fn from(a: Automation) -> Self {
        Self {
            version: a.version,
            enabled: a.enabled,
            service_identity_id: Some(a.service_identity_id),
        }
    }
}

pub async fn series_automation(
    pool: &PgPool,
    facility: Uuid,
) -> anyhow::Result<AppointmentSeriesAutomation> {
    let settings: Option<Automation> = sqlx::query_as(
        "SELECT version,enabled,service_identity_id FROM appointment_series_automation WHERE facility_id=$1",
    ).bind(facility).fetch_optional(pool).await?;
    Ok(settings
        .map(Into::into)
        .unwrap_or(AppointmentSeriesAutomation {
            version: 0,
            enabled: false,
            service_identity_id: None,
        }))
}

pub async fn update_series_automation(
    pool: &PgPool,
    mut actor: crate::auth::assurance::BusinessFactorActor,
    data: UpdateAppointmentSeriesAutomation,
) -> anyhow::Result<AppointmentSeriesAutomation> {
    if data.expected_version < 0 || data.service_identity_id.is_nil() {
        return Err(SeriesScheduleError::Invalid.into());
    }
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    let deadline = crate::auth::assurance::require_family_business_tx(
        &mut tx,
        &mut actor,
        facility,
        user,
        PermissionCode::AdminAuthorityManage,
        FeatureKey::Admin,
    )
    .await?;
    crate::auth::assurance::require_current_facility_feature_tx(
        &mut tx,
        &actor.identity,
        FeatureKey::Appointments,
    )
    .await?;
    let settings: Automation = if data.expected_version == 0 {
        sqlx::query_as(
            "INSERT INTO appointment_series_automation(facility_id,version,enabled,service_identity_id,updated_by_user_id)
             VALUES($1,1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING version,enabled,service_identity_id",
        )
        .bind(facility).bind(data.enabled).bind(data.service_identity_id).bind(actor.identity.user_id)
        .fetch_optional(&mut *tx).await?
    } else {
        sqlx::query_as(
            "UPDATE appointment_series_automation
             SET version=version+1,enabled=$2,service_identity_id=$3,updated_by_user_id=$4,updated_at=clock_timestamp()
             WHERE facility_id=$1 AND version=$5
             RETURNING version,enabled,service_identity_id",
        )
        .bind(facility).bind(data.enabled).bind(data.service_identity_id).bind(actor.identity.user_id)
        .bind(data.expected_version).fetch_optional(&mut *tx).await?
    }.ok_or(SeriesScheduleError::ConfigurationChanged)?;
    audit(
        &mut tx,
        facility,
        Some(actor.identity.user_id),
        None,
        "appointment.series_automation_changed",
        facility,
    )
    .await?;
    crate::auth::assurance::check_privileged_deadline_tx(&mut tx, deadline).await?;
    tx.commit().await?;
    Ok(settings.into())
}

#[derive(FromRow)]
struct ScheduleRow {
    id: Uuid,
    patient_id: Uuid,
    clinic_id: Uuid,
    service_id: Uuid,
    reviewed_at: DateTime<Utc>,
    execute_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
    state: String,
    failure_code: Option<String>,
    blocking_reason: Option<String>,
    booking_series_id: Option<Uuid>,
    occurrences: Json<Occurrences>,
}
impl From<ScheduleRow> for AppointmentSeriesSchedule {
    fn from(row: ScheduleRow) -> Self {
        Self {
            id: row.id,
            patient_id: row.patient_id,
            clinic_id: row.clinic_id,
            service_id: row.service_id,
            reviewed_at: row.reviewed_at,
            execute_at: row.execute_at,
            expires_at: row.expires_at,
            state: row.state,
            failure_code: row.failure_code,
            blocking_reason: row.blocking_reason,
            booking_series_id: row.booking_series_id,
            occurrences: row.occurrences.0,
        }
    }
}

const PROJECTION: &str = r#"
    SELECT s.id,s.patient_id,s.clinic_id,s.service_id,s.reviewed_at,s.execute_at,s.expires_at,
        s.state,s.failure_code,
        CASE WHEN s.state='staged' AND NOT COALESCE(a.enabled AND a.version=g.automation_version
            AND a.service_identity_id=g.service_identity_id,false) THEN 'authority_stale'
            WHEN s.state='staged' AND clock_timestamp()>=s.expires_at THEN 'execution_expired'
            ELSE NULL END AS blocking_reason,
        s.booking_series_id,s.occurrences
    FROM appointment_series_schedules s
    LEFT JOIN appointment_series_schedule_grants g ON g.schedule_id=s.id AND g.facility_id=s.facility_id
    LEFT JOIN appointment_series_automation a ON a.facility_id=s.facility_id
"#;

pub async fn list_series_schedules(
    pool: &PgPool,
    facility: Uuid,
    reviewer: Uuid,
    patient_id: Uuid,
    cursor: Option<care::CareCursor>,
    limit: i64,
) -> anyhow::Result<Vec<AppointmentSeriesSchedule>> {
    let sql = format!(
        "{PROJECTION} WHERE s.facility_id=$1 AND s.reviewed_by_user_id=$2 AND s.patient_id=$3
        AND ($4::timestamptz IS NULL OR (s.reviewed_at,s.id)<($4,$5))
        ORDER BY s.reviewed_at DESC,s.id DESC LIMIT $6"
    );
    let rows: Vec<ScheduleRow> = sqlx::query_as(&sql)
        .bind(facility)
        .bind(reviewer)
        .bind(patient_id)
        .bind(cursor.as_ref().map(|row| row.occurred_at))
        .bind(cursor.as_ref().map(|row| row.id))
        .bind(limit.clamp(1, 101))
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(Into::into).collect())
}

pub async fn series_schedule_patient(
    pool: &PgPool,
    facility: Uuid,
    reviewer: Uuid,
    schedule: Uuid,
) -> anyhow::Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT patient_id FROM appointment_series_schedules WHERE facility_id=$1 AND reviewed_by_user_id=$2 AND id=$3",
    ).bind(facility).bind(reviewer).bind(schedule).fetch_optional(pool).await?)
}

pub async fn series_schedule_receipt(
    pool: &PgPool,
    mut actor: care::lifecycle::CareActor,
    patient_id: Uuid,
    client_request_id: Uuid,
) -> anyhow::Result<Option<AppointmentSeriesScheduleReceipt>> {
    care::lifecycle::purpose(
        &actor,
        PermissionCode::AppointmentManage,
        FeatureKey::Appointments,
    )?;
    let facility_id = actor.identity.facility_id;
    let recorded_by_user_id = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    care::lifecycle::authority_tx(&mut tx, &mut actor).await?;
    care::lifecycle::local_patient_tx(&mut tx, facility_id, patient_id).await?;
    let key_hash = sha2::Sha256::digest(client_request_id.as_bytes());
    let sql = format!(
        "{PROJECTION} WHERE s.facility_id=$1 AND s.reviewed_by_user_id=$2 AND s.patient_id=$3
         AND s.request_key_hash=$4"
    );
    let saved = sqlx::query_as::<_, ScheduleRow>(&sql)
        .bind(facility_id)
        .bind(recorded_by_user_id)
        .bind(patient_id)
        .bind(&key_hash[..])
        .fetch_optional(&mut *tx)
        .await?
        .map(|row| AppointmentSeriesScheduleReceipt {
            client_request_id,
            facility_id,
            recorded_by_user_id,
            schedule: row.into(),
        });
    care::lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(saved)
}

async fn get_schedule_tx(
    tx: &mut Tx<'_>,
    id: Uuid,
    facility: Uuid,
    reviewer: Uuid,
) -> anyhow::Result<AppointmentSeriesSchedule> {
    let sql =
        format!("{PROJECTION} WHERE s.id=$1 AND s.facility_id=$2 AND s.reviewed_by_user_id=$3");
    let row: ScheduleRow = sqlx::query_as(&sql)
        .bind(id)
        .bind(facility)
        .bind(reviewer)
        .fetch_one(&mut **tx)
        .await?;
    Ok(row.into())
}

fn command(
    id: Uuid,
    patient_id: Uuid,
    clinic_id: Uuid,
    service_id: Uuid,
    slots: &[AppointmentSeriesScheduledOccurrence],
) -> CreateAppointmentSeriesRequest {
    CreateAppointmentSeriesRequest {
        patient_id,
        clinic_id,
        service_id,
        client_request_id: id,
        occurrences: slots
            .iter()
            .map(|o| AppointmentSeriesOccurrence {
                session_id: o.session_id,
                starts_at: o.starts_at,
                ends_at: o.ends_at,
                overbook_reason: None,
            })
            .collect(),
    }
}

pub async fn schedule_appointment_series(
    pool: &PgPool,
    mut actor: care::lifecycle::CareActor,
    mut data: CreateAppointmentSeriesScheduleRequest,
) -> anyhow::Result<AppointmentSeriesSchedule> {
    care::lifecycle::purpose(
        &actor,
        PermissionCode::AppointmentManage,
        FeatureKey::Appointments,
    )?;
    if data.execute_at.timestamp_subsec_nanos() % 1000 != 0
        || data.expires_at.timestamp_subsec_nanos() % 1000 != 0
        || data.execute_at >= data.expires_at
    {
        return Err(SeriesScheduleError::Invalid.into());
    }
    data.occurrences
        .sort_by_key(|o| (o.starts_at, o.ends_at, o.session_id));
    normalize(command(
        data.client_request_id,
        data.patient_id,
        data.clinic_id,
        data.service_id,
        &data.occurrences,
    ))
    .map_err(|_| SeriesScheduleError::Invalid)?;
    if data.occurrences[0].starts_at < data.expires_at {
        return Err(SeriesScheduleError::Invalid.into());
    }
    let facility = actor.identity.facility_id;
    let reviewer = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    care::lifecycle::authority_tx(&mut tx, &mut actor).await?;
    care::lifecycle::local_patient_tx(&mut tx, facility, data.patient_id).await?;
    let request = hash(data.client_request_id.as_bytes());
    // Separate from booking replay. This lock only guards callers sharing this exact review key.
    let review_lock =
        hash(format!("appointment-series-plan:{facility}:{reviewer}:{request}").as_bytes());
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))")
        .bind(review_lock)
        .execute(&mut *tx)
        .await?;
    let key_hash = sha2::Sha256::digest(data.client_request_id.as_bytes()).to_vec();
    let original: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM appointment_series_schedules WHERE facility_id=$1 AND reviewed_by_user_id=$2 AND request_key_hash=$3",
    ).bind(facility).bind(reviewer).bind(&key_hash).fetch_optional(&mut *tx).await?;
    if let Some(id) = original {
        let saved = get_schedule_tx(&mut tx, id, facility, reviewer).await?;
        if (
            saved.patient_id,
            saved.clinic_id,
            saved.service_id,
            saved.execute_at,
            saved.expires_at,
        ) != (
            data.patient_id,
            data.clinic_id,
            data.service_id,
            data.execute_at,
            data.expires_at,
        ) || serde_json::to_value(&saved.occurrences)?
            != serde_json::to_value(&data.occurrences)?
        {
            return Err(SeriesScheduleError::RequestConflict.into());
        }
        care::lifecycle::deadline_tx(&mut tx, &actor).await?;
        tx.commit().await?;
        return Ok(saved);
    }
    let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    if data.execute_at <= now
        || data
            .occurrences
            .last()
            .is_some_and(|slot| slot.ends_at > now + chrono::Duration::days(180))
    {
        return Err(SeriesScheduleError::Invalid.into());
    }
    let eligible: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM patients WHERE facility_id=$1 AND id=$2
           AND record_status='registered' AND vital_status<>'deceased')",
    )
    .bind(facility)
    .bind(data.patient_id)
    .fetch_one(&mut *tx)
    .await?;
    if !eligible {
        return Err(SeriesScheduleError::Invalid.into());
    }
    let settings: Automation = sqlx::query_as(
        "SELECT version,enabled,service_identity_id FROM appointment_series_automation WHERE facility_id=$1 AND enabled FOR SHARE",
    ).bind(facility).fetch_optional(&mut *tx).await?.ok_or(SeriesScheduleError::Disabled)?;
    let proof = actor
        .identity
        .authorization
        .as_ref()
        .ok_or(care::lifecycle::CareLifecycleError::Unavailable)?;
    let policy = proof
        .resolved_network_policy_version
        .filter(|v| *v > 0)
        .ok_or(SeriesScheduleError::Disabled)?;
    let id = Uuid::new_v4();
    let digest: Vec<u8> = sqlx::query_scalar(
        "INSERT INTO appointment_series_schedules(id,facility_id,patient_id,clinic_id,service_id,reviewed_by_user_id,request_key_hash,occurrences,execute_at,expires_at,service_identity_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING plan_digest",
    ).bind(id).bind(facility).bind(data.patient_id).bind(data.clinic_id).bind(data.service_id).bind(reviewer)
      .bind(&key_hash).bind(Json(&data.occurrences)).bind(data.execute_at).bind(data.expires_at).bind(settings.service_identity_id)
      .fetch_one(&mut *tx).await.map_err(issuance_error)?;
    sqlx::query(
        "INSERT INTO appointment_series_schedule_grants(schedule_id,facility_id,plan_digest,granted_by_user_id,reviewer_permission_version,automation_version,service_identity_id,deployment_profile,network_policy_version,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    ).bind(id).bind(facility).bind(digest).bind(reviewer).bind(proof.permission_version).bind(settings.version)
      .bind(settings.service_identity_id).bind(codec::encode(proof.active_profile)?).bind(policy).bind(data.expires_at)
      .execute(&mut *tx).await.map_err(issuance_error)?;
    audit(
        &mut tx,
        facility,
        Some(reviewer),
        None,
        "appointment.series_schedule_granted",
        id,
    )
    .await?;
    let saved = get_schedule_tx(&mut tx, id, facility, reviewer).await?;
    care::lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(saved)
}

use sha2::Digest;
fn issuance_error(error: sqlx::Error) -> anyhow::Error {
    if error.as_database_error().is_some_and(|db| {
        matches!(
            db.message(),
            "appointment_series_schedule_scope"
                | "appointment_series_schedule_slots_invalid"
                | "appointment_series_schedule_grant_scope"
        )
    }) {
        SeriesScheduleError::Invalid.into()
    } else {
        error.into()
    }
}

pub async fn revoke_appointment_series_schedule(
    pool: &PgPool,
    mut actor: care::lifecycle::CareActor,
    id: Uuid,
    patient_id: Uuid,
) -> anyhow::Result<Option<AppointmentSeriesSchedule>> {
    care::lifecycle::purpose(
        &actor,
        PermissionCode::AppointmentManage,
        FeatureKey::Appointments,
    )?;
    let facility = actor.identity.facility_id;
    let reviewer = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    care::lifecycle::authority_tx(&mut tx, &mut actor).await?;
    care::lifecycle::local_patient_tx(&mut tx, facility, patient_id).await?;
    let state: Option<String> = sqlx::query_scalar(
        "SELECT state FROM appointment_series_schedules WHERE id=$1 AND facility_id=$2 AND reviewed_by_user_id=$3 AND patient_id=$4 FOR UPDATE",
    ).bind(id).bind(facility).bind(reviewer).bind(patient_id).fetch_optional(&mut *tx).await?;
    match state.as_deref() {
        None => return Ok(None),
        Some("cancelled") => {}
        Some("staged") => {
            sqlx::query("UPDATE appointment_series_schedule_grants SET revoked_at=clock_timestamp(),revoked_by_user_id=$3 WHERE schedule_id=$1 AND facility_id=$2 AND revoked_at IS NULL")
                .bind(id).bind(facility).bind(reviewer).execute(&mut *tx).await?;
            sqlx::query("UPDATE appointment_series_schedules SET state='cancelled',decided_at=clock_timestamp() WHERE id=$1")
                .bind(id).execute(&mut *tx).await?;
            audit(
                &mut tx,
                facility,
                Some(reviewer),
                None,
                "appointment.series_schedule_revoked",
                id,
            )
            .await?;
        }
        _ => return Err(SeriesScheduleError::Final.into()),
    }
    let saved = get_schedule_tx(&mut tx, id, facility, reviewer).await?;
    care::lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(Some(saved))
}

async fn audit(
    tx: &mut Tx<'_>,
    facility: Uuid,
    reviewer: Option<Uuid>,
    worker: Option<Uuid>,
    event: &str,
    resource: Uuid,
) -> anyhow::Result<()> {
    sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,metadata)
        VALUES(gen_random_uuid(),$1,$2,$3,'appointment_series_schedule',$4,$5)")
        .bind(facility).bind(reviewer).bind(event).bind(resource)
        .bind(worker.map_or_else(|| json!({}), |id| json!({"service_identity_id":id})))
        .execute(&mut **tx).await?;
    Ok(())
}

#[derive(FromRow)]
struct DuePlan {
    id: Uuid,
    publication_id: Uuid,
    facility_id: Uuid,
    patient_id: Uuid,
    clinic_id: Uuid,
    service_id: Uuid,
    reviewed_by_user_id: Uuid,
    expires_at: DateTime<Utc>,
    attempts: i16,
    occurrences: Json<Occurrences>,
}

#[derive(FromRow)]
struct Grant {
    reviewer_permission_version: i64,
    automation_version: i64,
    deployment_profile: String,
    network_policy_version: i64,
    expires_at: DateTime<Utc>,
}

pub async fn run_appointment_scheduler_tick(
    pool: &PgPool,
    worker: Uuid,
    limit: usize,
) -> anyhow::Result<usize> {
    if worker.is_nil() {
        anyhow::bail!("appointment scheduler identity is invalid");
    }
    let mut count = 0;
    for _ in 0..limit.min(10) {
        if !process_next(pool, worker).await? {
            break;
        }
        count += 1;
    }
    Ok(count)
}

async fn process_next(pool: &PgPool, worker: Uuid) -> anyhow::Result<bool> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('statement_timeout','3s',true),set_config('lock_timeout','1s',true),set_config('idle_in_transaction_session_timeout','5s',true)")
        .execute(&mut *tx).await?;
    // Take one owned due schedule, then its grant. Revocation uses the same
    // order. Losing this connection rolls back every publication and claim.
    let due: Option<DuePlan> = sqlx::query_as(
        r#"SELECT s.id,s.publication_id,s.facility_id,s.patient_id,s.clinic_id,s.service_id,
                  s.reviewed_by_user_id,s.expires_at,s.attempts,s.occurrences
           FROM appointment_series_schedules s JOIN appointment_series_schedule_grants g
             ON g.schedule_id=s.id AND g.facility_id=s.facility_id AND g.plan_digest=s.plan_digest
           WHERE s.state='staged' AND s.service_identity_id=$1 AND g.service_identity_id=$1
             AND GREATEST(s.execute_at,s.next_attempt_at)<=statement_timestamp()
           ORDER BY GREATEST(s.execute_at,s.next_attempt_at),s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED"#,
    ).bind(worker).fetch_optional(&mut *tx).await?;
    let Some(due) = due else {
        return Ok(false);
    };
    let grant: Option<Grant> = sqlx::query_as(
        "SELECT reviewer_permission_version,automation_version,deployment_profile,network_policy_version,expires_at
         FROM appointment_series_schedule_grants WHERE schedule_id=$1 AND facility_id=$2
           AND service_identity_id=$3 AND granted_by_user_id=$4 AND revoked_at IS NULL FOR SHARE",
    ).bind(due.id).bind(due.facility_id).bind(worker).bind(due.reviewed_by_user_id)
        .fetch_optional(&mut *tx).await?;
    let outcome = if let Some(grant) = grant {
        try_book(&mut tx, pool, worker, &due, &grant).await?
    } else {
        Outcome::Blocked("authority_stale")
    };
    match outcome {
        Outcome::Booked => {}
        Outcome::Blocked(reason) => block(&mut tx, worker, &due, reason).await?,
        Outcome::Retry if due.attempts < 2 => {
            sqlx::query("UPDATE appointment_series_schedules SET attempts=attempts+1,next_attempt_at=clock_timestamp()+interval '30 seconds' WHERE id=$1")
                .bind(due.id).execute(&mut *tx).await?;
        }
        Outcome::Retry => block(&mut tx, worker, &due, "storage_failed").await?,
    }
    tx.commit().await?;
    Ok(true)
}

enum Outcome {
    Booked,
    Blocked(&'static str),
    Retry,
}

async fn try_book(
    tx: &mut Tx<'_>,
    pool: &PgPool,
    worker: Uuid,
    plan: &DuePlan,
    grant: &Grant,
) -> anyhow::Result<Outcome> {
    let actor = SeriesActor {
        facility_id: plan.facility_id,
        user_id: plan.reviewed_by_user_id,
        request_id: None,
    };
    let practitioners: Vec<_> = plan
        .occurrences
        .iter()
        .filter_map(|slot| slot.practitioner_user_id)
        .collect();
    // A savepoint keeps the enclosing schedule claim while allowing all
    // clinical writes and authority/capacity locks to roll back on refusal.
    let mut booking = tx.begin().await?;
    let result = async {
        crate::network::prelock_publication_users_tx(
            &mut booking,
            plan.facility_id,
            plan.reviewed_by_user_id,
            &practitioners,
        )
        .await?;
        if let Some(reason) = current_authority(&mut booking, worker, plan, grant).await? {
            return Ok(Outcome::Blocked(reason));
        }
        let data = command(
            plan.publication_id,
            plan.patient_id,
            plan.clinic_id,
            plan.service_id,
            &plan.occurrences,
        );
        let expected: HashMap<_, _> = plan
            .occurrences
            .iter()
            .map(|slot| (slot.session_id, slot.practitioner_user_id))
            .collect();
        let saved =
            create_series_tx(pool, &mut booking, &actor, data, Some((worker, &expected))).await?;
        sqlx::query("UPDATE appointment_series_schedules SET state='booked',decided_at=clock_timestamp(),booking_series_id=$2 WHERE id=$1")
            .bind(plan.id).bind(saved.id).execute(&mut *booking).await?;
        sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,metadata)
          VALUES(gen_random_uuid(),$1,NULL,'appointment.series_schedule_booked','appointment_series_schedule',$2,$3)")
            .bind(plan.facility_id).bind(plan.id)
            .bind(json!({"service_identity_id":worker,"reviewer_user_id":plan.reviewed_by_user_id}))
            .execute(&mut *booking).await?;
        if let Some(reason) = current_authority(&mut booking, worker, plan, grant).await? {
            return Ok(Outcome::Blocked(reason));
        }
        Ok::<_, anyhow::Error>(Outcome::Booked)
    }
    .await;
    match result {
        Ok(outcome @ Outcome::Booked) => {
            booking.commit().await?;
            Ok(outcome)
        }
        Ok(outcome) => {
            booking.rollback().await?;
            Ok(outcome)
        }
        Err(error) => {
            booking.rollback().await?;
            let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
                .fetch_one(&mut **tx)
                .await?;
            if now >= plan.expires_at.min(grant.expires_at) {
                return Ok(Outcome::Blocked("execution_expired"));
            }
            let outcome = match error.downcast_ref::<SeriesError>() {
                Some(SeriesError::RequestConflict) => Outcome::Blocked("request_conflict"),
                Some(SeriesError::Invalid | SeriesError::References | SeriesError::SlotChanged) => {
                    Outcome::Blocked("slot_unavailable")
                }
                _ => match error.downcast_ref::<care::BookingRejection>() {
                    Some(care::BookingRejection::BookingBusy) => Outcome::Retry,
                    Some(_) => Outcome::Blocked("slot_unavailable"),
                    None => Outcome::Retry,
                },
            };
            Ok(outcome)
        }
    }
}

async fn current_authority(
    tx: &mut Tx<'_>,
    worker: Uuid,
    plan: &DuePlan,
    grant: &Grant,
) -> anyhow::Result<Option<&'static str>> {
    let facility = plan.facility_id;
    let user = plan.reviewed_by_user_id;
    let profile: Option<String> = sqlx::query_scalar(
        "SELECT deployment_profile FROM facilities WHERE id=$1 AND is_active FOR SHARE",
    )
    .bind(facility)
    .fetch_optional(&mut **tx)
    .await?;
    if profile.as_deref() != Some(grant.deployment_profile.as_str()) {
        return Ok(Some("authority_stale"));
    }
    let actor: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM users WHERE facility_id=$1 AND id=$2 AND permission_version=$3
          AND is_active AND NOT password_change_required FOR SHARE",
    )
    .bind(facility)
    .bind(user)
    .bind(grant.reviewer_permission_version)
    .fetch_optional(&mut **tx)
    .await?;
    if actor.is_none() {
        return Ok(Some("authority_stale"));
    }

    // This fences post-review policy changes. It does not create an HTTP
    // RequestContext or reuse the reviewer's socket/session.
    let network: Option<i64> = sqlx::query_scalar(
        "SELECT version FROM facility_network_policies WHERE facility_id=$1 FOR SHARE",
    )
    .bind(facility)
    .fetch_optional(&mut **tx)
    .await?;
    if network != Some(grant.network_policy_version) {
        return Ok(Some("authority_stale"));
    }
    let settings: Option<Uuid> = sqlx::query_scalar(
        "SELECT facility_id FROM appointment_series_automation WHERE facility_id=$1
          AND enabled AND version=$2 AND service_identity_id=$3 FOR SHARE",
    )
    .bind(facility)
    .bind(grant.automation_version)
    .bind(worker)
    .fetch_optional(&mut **tx)
    .await?;
    if settings.is_none() {
        return Ok(Some("authority_stale"));
    }
    let profile: DeploymentProfile = codec::decode(&grant.deployment_profile)?;
    if let Err(error) = crate::clinical::medication_access::require_current_features_tx(
        tx,
        facility,
        profile,
        &[FeatureKey::Appointments],
    )
    .await
    {
        if error.is::<crate::clinical::medication_access::MedicationAccessError>() {
            return Ok(Some("authority_stale"));
        }
        return Err(error);
    }
    let patient: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND id=$2 AND record_status='registered'
          AND vital_status<>'deceased' FOR SHARE",
    )
    .bind(facility)
    .bind(plan.patient_id)
    .fetch_optional(&mut **tx)
    .await?;
    if patient.is_none() {
        return Ok(Some("authority_stale"));
    }

    let (allowed,in_time): (bool,bool) = sqlx::query_as(
        r#"WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at), effective AS (
          SELECT permission_code FROM user_permissions WHERE user_id=$2
          UNION SELECT p.permission_code FROM permission_assignments p CROSS JOIN point n
            WHERE p.facility_id=$1 AND p.grantee_user_id=$2 AND p.scope_type='facility'
              AND p.scope_id IS NULL AND p.status='active' AND p.starts_at<=n.at
              AND (p.ends_at IS NULL OR p.ends_at>n.at)
          UNION SELECT d.permission_code FROM delegations d CROSS JOIN point n
            WHERE d.facility_id=$1 AND d.delegate_user_id=$2 AND d.status='active'
              AND d.starts_at<=n.at AND (d.ends_at IS NULL OR d.ends_at>n.at)
        )
        SELECT EXISTS(SELECT 1 FROM effective WHERE permission_code='appointment.manage')
          AND EXISTS(SELECT 1 FROM effective WHERE permission_code='patient.demographics.view')
          AND EXISTS(SELECT 1 FROM effective_user_patient_visibility WHERE user_id=$2 AND visibility='demographics')
          AND EXISTS(SELECT 1 FROM effective_user_features WHERE user_id=$2 AND feature_key='appointments'),
          (SELECT at<$3 FROM point)"#,
    ).bind(facility).bind(user).bind(plan.expires_at.min(grant.expires_at))
        .fetch_one(&mut **tx).await?;
    Ok(if !in_time {
        Some("execution_expired")
    } else if !allowed {
        Some("authority_stale")
    } else {
        None
    })
}

async fn block(
    tx: &mut Tx<'_>,
    worker: Uuid,
    plan: &DuePlan,
    reason: &'static str,
) -> anyhow::Result<()> {
    sqlx::query("UPDATE appointment_series_schedules SET state='blocked',decided_at=clock_timestamp(),failure_code=$2 WHERE id=$1")
        .bind(plan.id).bind(reason).execute(&mut **tx).await?;
    audit(
        tx,
        plan.facility_id,
        None,
        Some(worker),
        "appointment.series_schedule_blocked",
        plan.id,
    )
    .await
}

/// Configured only in the worker process. This UUID names a non-login service,
/// and does not construct a user, session, or network request identity.
#[derive(Clone, Copy)]
pub struct AppointmentSchedulerServiceIdentity(Uuid);

impl AppointmentSchedulerServiceIdentity {
    pub fn from_setting(input: Option<&str>) -> anyhow::Result<Option<Self>> {
        let Some(input) = input.map(str::trim).filter(|value| !value.is_empty()) else {
            return Ok(None);
        };
        let id = Uuid::parse_str(input)
            .ok()
            .filter(|id| !id.is_nil())
            .ok_or_else(|| {
                anyhow::anyhow!("HMS_APPOINTMENT_SCHEDULER_SERVICE_ID must be a non-nil UUID")
            })?;
        Ok(Some(Self(id)))
    }

    pub fn id(self) -> Uuid {
        self.0
    }
}

#[cfg(test)]
mod config_tests {
    use super::*;

    #[test]
    fn appointment_scheduler_configuration_is_default_off_and_rejects_invalid_identity() {
        for input in [None, Some(""), Some("   ")] {
            assert!(AppointmentSchedulerServiceIdentity::from_setting(input)
                .unwrap()
                .is_none());
        }
        for input in ["invalid", "00000000-0000-0000-0000-000000000000"] {
            assert!(AppointmentSchedulerServiceIdentity::from_setting(Some(input)).is_err());
        }
        assert!(AppointmentSchedulerServiceIdentity::from_setting(Some(
            "00000000-0000-0000-0000-000000000001"
        ))
        .unwrap()
        .is_some());
    }
}
