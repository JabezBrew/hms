//! Publish the exact assessed triage episode and its clinic appointment together.
use hms_domain::care::{
    TriageClinicHandoffOriginalReceipt, TriageClinicHandoffReceipt, TriageClinicHandoffRequest,
    VisitStatus,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use super::{create_booked_appointment_in_transaction, insert_appointment_history, lifecycle};
use super::{load_clinic_session_for_update, NewBookedAppointment};
use crate::clinical::medication_access;
use crate::PgPool;

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HandoffError {
    NotFound,
    Unavailable,
    SourceChanged,
    InvalidBooking,
    AlreadyBooked,
    RequestConflict,
}

impl std::fmt::Display for HandoffError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::NotFound => "triage_handoff_not_found",
            Self::Unavailable => "triage_handoff_authority_unavailable",
            Self::SourceChanged => "triage_handoff_source_changed",
            Self::InvalidBooking => "triage_handoff_invalid_booking",
            Self::AlreadyBooked => "triage_handoff_already_booked",
            Self::RequestConflict => "triage_handoff_request_conflict",
        })
    }
}

impl std::error::Error for HandoffError {}

#[derive(FromRow)]
struct SavedHandoff {
    triage_id: Uuid,
    visit_id: Uuid,
    appointment_id: Uuid,
    request_fingerprint: Vec<u8>,
}

impl SavedHandoff {
    fn into_receipt(self) -> TriageClinicHandoffReceipt {
        TriageClinicHandoffReceipt {
            triage_id: self.triage_id,
            visit_id: self.visit_id,
            appointment_id: self.appointment_id,
        }
    }
}

pub async fn book(
    pool: &PgPool,
    mut triage_actor: lifecycle::CareActor,
    mut booking_actor: lifecycle::CareActor,
    triage_id: Uuid,
    patient_id: Uuid,
    input: TriageClinicHandoffRequest,
) -> anyhow::Result<TriageClinicHandoffReceipt> {
    let manual_reason = booking_reason(input.manual_booking_reason.as_deref())?;
    let overbook_reason = booking_reason(input.overbook_reason.as_deref())?;
    if input.client_request_id.is_nil()
        || input.starts_at >= input.ends_at
        || (input.session_id.is_none()
            && (manual_reason.is_none()
                || overbook_reason.is_some()
                || input.practitioner_user_id.is_some()))
    {
        return Err(HandoffError::InvalidBooking.into());
    }

    let facility = triage_actor.identity.facility_id;
    let user = triage_actor.identity.user_id;
    let fingerprint = Sha256::digest(serde_json::to_vec(&input)?).to_vec();
    let command_key = Sha256::digest(input.client_request_id.as_bytes()).to_vec();
    let mut tx = pool.begin().await?;

    // Prelock the possible scheduling participants before retaining network
    // proof. Recheck the locked session on new work before accepting its user.
    let session_practitioner = if let Some(session_id) = input.session_id {
        sqlx::query_scalar::<_, Option<Uuid>>(
            "SELECT practitioner_user_id FROM clinic_sessions WHERE facility_id=$1 AND id=$2",
        )
        .bind(facility)
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten()
    } else {
        None
    };
    let users: Vec<_> = input
        .practitioner_user_id
        .into_iter()
        .chain(session_practitioner)
        .collect();
    crate::network::prelock_publication_users_tx(&mut tx, facility, user, &users).await?;
    authorize(&mut tx, &mut triage_actor, &mut booking_actor).await?;

    let visit_id = source_visit(&mut tx, facility, triage_id, patient_id).await?;
    let patient_eligible: bool = sqlx::query_scalar(
        "SELECT record_status='registered' AND vital_status<>'deceased'
         FROM patients WHERE facility_id=$1 AND id=$2 FOR NO KEY UPDATE",
    )
    .bind(facility)
    .bind(patient_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(HandoffError::NotFound)?;
    let visit = lifecycle::lock_visit_tx(&mut tx, facility, patient_id, visit_id, false).await?;
    let assessed: bool = sqlx::query_scalar(
        "SELECT status='completed' FROM triage_queue
         WHERE facility_id=$1 AND id=$2 AND patient_id=$3 AND visit_id=$4 FOR UPDATE",
    )
    .bind(facility)
    .bind(triage_id)
    .bind(patient_id)
    .bind(visit.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(HandoffError::NotFound)?;

    if let Some(saved) = original_for_key(&mut tx, facility, user, &command_key).await? {
        if saved.triage_id != triage_id
            || saved.visit_id != visit.id
            || saved.request_fingerprint != fingerprint
        {
            return Err(HandoffError::RequestConflict.into());
        }
        finish(tx, &triage_actor, &booking_actor).await?;
        return Ok(saved.into_receipt());
    }
    if current_for_source(&mut tx, facility, triage_id, patient_id, visit.id)
        .await?
        .is_some()
    {
        return Err(HandoffError::AlreadyBooked.into());
    }
    if !patient_eligible
        || !assessed
        || !matches!(visit.status, VisitStatus::InTriage | VisitStatus::Triaged)
    {
        return Err(HandoffError::SourceChanged.into());
    }

    if let Some(session_id) = input.session_id {
        let session = load_clinic_session_for_update(&mut tx, facility, session_id).await?;
        if session
            .clinic_id
            .is_some_and(|clinic| clinic != input.clinic_id)
            || session.practitioner_user_id != session_practitioner
        {
            return Err(HandoffError::SourceChanged.into());
        }
    }
    retain_destination(
        &mut tx,
        facility,
        input.clinic_id,
        input.practitioner_user_id.or(session_practitioner),
    )
    .await?;

    let appointment = create_booked_appointment_in_transaction(
        pool,
        &mut tx,
        NewBookedAppointment {
            id: Uuid::new_v4(),
            facility_id: facility,
            patient_id,
            clinic_id: Some(input.clinic_id),
            clinic_session_id: input.session_id,
            appointment_type_id: Some(input.service_id),
            practitioner_user_id: input.practitioner_user_id,
            starts_at: input.starts_at,
            ends_at: input.ends_at,
            overbook_reason: overbook_reason.map(str::to_owned),
            series_id: None,
            created_by_user_id: user,
        },
    )
    .await?;
    let upcoming: bool = sqlx::query_scalar("SELECT $1::timestamptz >= clock_timestamp()")
        .bind(appointment.starts_at)
        .fetch_one(&mut *tx)
        .await?;
    if !upcoming {
        return Err(HandoffError::InvalidBooking.into());
    }
    if let Some(reason) = manual_reason {
        insert_appointment_history(
            &mut tx,
            facility,
            appointment.id,
            "manual_booked",
            user,
            Some(reason),
            None,
            None,
            Some(appointment.starts_at),
            Some(appointment.ends_at),
        )
        .await?;
    }

    let saved = sqlx::query_as::<_, SavedHandoff>(
        "INSERT INTO triage_clinic_handoffs
             (facility_id, triage_id, visit_id, patient_id, appointment_id, created_by_user_id,
              command_key_hash, request_fingerprint)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (facility_id, command_key_hash) DO NOTHING
         RETURNING triage_id, visit_id, appointment_id, request_fingerprint",
    )
    .bind(facility)
    .bind(triage_id)
    .bind(visit.id)
    .bind(patient_id)
    .bind(appointment.id)
    .bind(user)
    .bind(command_key)
    .bind(fingerprint)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(HandoffError::RequestConflict)?;

    sqlx::query(
        "INSERT INTO audit_events (id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata)
         VALUES (gen_random_uuid(), $1, $2, $3, 'triage.clinic_handoff_booked', 'triage', $4, '{}')",
    )
    .bind(facility)
    .bind(user)
    .bind(&triage_actor.identity.request_id)
    .bind(triage_id)
    .execute(&mut *tx)
    .await?;
    finish(tx, &triage_actor, &booking_actor).await?;
    Ok(saved.into_receipt())
}

pub async fn current(
    pool: &PgPool,
    mut triage_actor: lifecycle::CareActor,
    mut booking_actor: lifecycle::CareActor,
    triage_id: Uuid,
    patient_id: Uuid,
) -> anyhow::Result<Option<TriageClinicHandoffReceipt>> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut triage_actor, &mut booking_actor).await?;
    let facility = triage_actor.identity.facility_id;
    let visit = source_visit(&mut tx, facility, triage_id, patient_id).await?;
    let saved = current_for_source(&mut tx, facility, triage_id, patient_id, visit).await?;
    if saved.is_none() {
        let eligible: bool = sqlx::query_scalar(
            "SELECT EXISTS (
                SELECT 1 FROM triage_queue t
                JOIN visits v ON v.id=t.visit_id AND v.facility_id=t.facility_id AND v.patient_id=t.patient_id
                JOIN patients p ON p.id=t.patient_id AND p.facility_id=t.facility_id
                WHERE t.facility_id=$1 AND t.id=$2 AND t.patient_id=$3 AND t.visit_id=$4
                  AND t.status='completed' AND v.status IN ('in_triage', 'triaged')
                  AND p.record_status='registered' AND p.vital_status<>'deceased'
            )",
        )
        .bind(facility)
        .bind(triage_id)
        .bind(patient_id)
        .bind(visit)
        .fetch_one(&mut *tx)
        .await?;
        if !eligible {
            return Err(HandoffError::SourceChanged.into());
        }
    }
    finish(tx, &triage_actor, &booking_actor).await?;
    Ok(saved.map(SavedHandoff::into_receipt))
}

pub async fn receipt(
    pool: &PgPool,
    mut triage_actor: lifecycle::CareActor,
    mut booking_actor: lifecycle::CareActor,
    triage_id: Uuid,
    patient_id: Uuid,
    client_request_id: Uuid,
) -> anyhow::Result<Option<TriageClinicHandoffOriginalReceipt>> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut triage_actor, &mut booking_actor).await?;
    let facility = triage_actor.identity.facility_id;
    let visit = source_visit(&mut tx, facility, triage_id, patient_id).await?;
    let command_key = Sha256::digest(client_request_id.as_bytes());
    let actor = triage_actor.identity.user_id;
    let saved = original_for_key(&mut tx, facility, actor, &command_key)
        .await?
        .filter(|receipt| receipt.triage_id == triage_id && receipt.visit_id == visit)
        .map(|receipt| TriageClinicHandoffOriginalReceipt {
            triage_id: receipt.triage_id,
            visit_id: receipt.visit_id,
            appointment_id: receipt.appointment_id,
            patient_id,
            facility_id: facility,
            recorded_by_user_id: actor,
            client_request_id,
            input_digest: receipt
                .request_fingerprint
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
        });
    finish(tx, &triage_actor, &booking_actor).await?;
    Ok(saved)
}

async fn authorize(
    tx: &mut Tx<'_>,
    triage_actor: &mut lifecycle::CareActor,
    booking_actor: &mut lifecycle::CareActor,
) -> anyhow::Result<()> {
    lifecycle::purpose(
        triage_actor,
        PermissionCode::NursingTaskManage,
        FeatureKey::Emergency,
    )?;
    lifecycle::purpose(
        booking_actor,
        PermissionCode::AppointmentManage,
        FeatureKey::Appointments,
    )?;
    let identity = &triage_actor.identity;
    if identity.facility_id != booking_actor.identity.facility_id
        || identity.user_id != booking_actor.identity.user_id
        || identity
            .authorization
            .as_ref()
            .map(|proof| proof.session_id)
            != booking_actor
                .identity
                .authorization
                .as_ref()
                .map(|proof| proof.session_id)
    {
        return Err(HandoffError::Unavailable.into());
    }
    lifecycle::authority_tx(tx, triage_actor).await?;
    lifecycle::authority_tx(tx, booking_actor).await?;
    let identity = &triage_actor.identity;
    let proof = identity
        .authorization
        .as_ref()
        .ok_or(HandoffError::Unavailable)?;
    medication_access::require_current_features_tx(
        tx,
        identity.facility_id,
        proof.active_profile,
        &[FeatureKey::Encounters],
    )
    .await
    .map_err(|error| {
        if error.is::<medication_access::MedicationAccessError>() {
            HandoffError::Unavailable.into()
        } else {
            error
        }
    })?;
    let user_entitled: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM effective_user_features WHERE user_id=$1 AND feature_key='encounters')",
    )
    .bind(identity.user_id)
    .fetch_one(&mut **tx)
    .await?;
    if !user_entitled {
        return Err(HandoffError::Unavailable.into());
    }
    Ok(())
}

async fn finish(
    mut tx: Tx<'_>,
    triage_actor: &lifecycle::CareActor,
    booking_actor: &lifecycle::CareActor,
) -> anyhow::Result<()> {
    lifecycle::deadline_tx(&mut tx, triage_actor).await?;
    lifecycle::deadline_tx(&mut tx, booking_actor).await?;
    tx.commit().await?;
    Ok(())
}

async fn source_visit(
    tx: &mut Tx<'_>,
    facility: Uuid,
    triage: Uuid,
    patient: Uuid,
) -> anyhow::Result<Uuid> {
    let visit = sqlx::query_scalar(
        "SELECT t.visit_id FROM triage_queue t
         JOIN visits v ON v.id=t.visit_id AND v.facility_id=t.facility_id AND v.patient_id=t.patient_id
         JOIN patients p ON p.id=t.patient_id AND p.facility_id=t.facility_id
         WHERE t.facility_id=$1 AND t.id=$2 AND t.patient_id=$3",
    )
    .bind(facility)
    .bind(triage)
    .bind(patient)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(HandoffError::NotFound)?;
    Ok(visit)
}

async fn current_for_source(
    tx: &mut Tx<'_>,
    facility: Uuid,
    triage: Uuid,
    patient: Uuid,
    visit: Uuid,
) -> anyhow::Result<Option<SavedHandoff>> {
    Ok(sqlx::query_as::<_, SavedHandoff>(
        "SELECT triage_id, visit_id, appointment_id, request_fingerprint
         FROM triage_clinic_handoffs WHERE facility_id=$1 AND triage_id=$2 AND patient_id=$3 AND visit_id=$4",
    )
    .bind(facility).bind(triage).bind(patient).bind(visit).fetch_optional(&mut **tx).await?)
}

async fn original_for_key(
    tx: &mut Tx<'_>,
    facility: Uuid,
    user: Uuid,
    command_key: &[u8],
) -> anyhow::Result<Option<SavedHandoff>> {
    Ok(sqlx::query_as::<_, SavedHandoff>(
        "SELECT triage_id, visit_id, appointment_id, request_fingerprint
         FROM triage_clinic_handoffs WHERE facility_id=$1 AND created_by_user_id=$2 AND command_key_hash=$3",
    )
    .bind(facility).bind(user).bind(command_key).fetch_optional(&mut **tx).await?)
}

async fn retain_destination(
    tx: &mut Tx<'_>,
    facility: Uuid,
    clinic: Uuid,
    practitioner: Option<Uuid>,
) -> anyhow::Result<()> {
    let active_clinic: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM clinics WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE",
    )
    .bind(facility)
    .bind(clinic)
    .fetch_optional(&mut **tx)
    .await?;
    if active_clinic.is_none() {
        return Err(HandoffError::SourceChanged.into());
    }
    if let Some(user) = practitioner {
        let active_participant: Option<Uuid> = sqlx::query_scalar(
            "SELECT u.id FROM users u
             JOIN staff_profiles s ON s.user_id=u.id AND s.facility_id=u.facility_id
             JOIN practitioner_profiles p ON p.staff_id=s.id AND p.facility_id=s.facility_id
             WHERE u.facility_id=$1 AND u.id=$2 AND u.is_active FOR SHARE OF u,s,p",
        )
        .bind(facility)
        .bind(user)
        .fetch_optional(&mut **tx)
        .await?;
        if active_participant.is_none() {
            return Err(HandoffError::SourceChanged.into());
        }
    }
    Ok(())
}

fn booking_reason(value: Option<&str>) -> Result<Option<&str>, HandoffError> {
    value
        .map(str::trim)
        .map(|reason| {
            if reason.is_empty() || reason.chars().count() > 1000 {
                return Err(HandoffError::InvalidBooking);
            }
            Ok(reason)
        })
        .transpose()
}
