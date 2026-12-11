use super::*;
use hms_observability::observe_db_query;
use sqlx::types::Json;

#[derive(Debug)]
pub struct ScheduleCommandBusy;

impl std::fmt::Display for ScheduleCommandBusy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("referral_schedule_command_busy")
    }
}

impl std::error::Error for ScheduleCommandBusy {}

#[derive(FromRow)]
struct SavedSchedule {
    patient_id: Uuid,
    referral_id: Uuid,
    actor_user_id: Uuid,
    payload_digest: Vec<u8>,
    receipt: Json<ReferralScheduleReceipt>,
}

// The browser uses the same ordered JSON array for the opaque recovery digest.
// Booking reasons are hashed in their submitted form and never returned in a receipt.
fn input_digest(input: &ReferralScheduleCommandRequest) -> anyhow::Result<Vec<u8>> {
    Ok(hash(serde_json::to_vec(&json!([
        input.expected_referral_updated_at,
        input.starts_at,
        input.ends_at,
        input.session_id,
        input.service_id,
        input.clinic_id,
        input.practitioner_user_id,
        input.overbook_reason,
        input.manual_booking_reason,
    ]))?))
}

async fn reserve(tx: &mut Tx<'_>, facility: Uuid, key: &[u8]) -> anyhow::Result<()> {
    let mut material = b"hms.referral.schedule.request.v1".to_vec();
    material.extend_from_slice(facility.as_bytes());
    material.extend_from_slice(key);
    let digest = hash(material);
    let mut lock = [0_u8; 8];
    lock.copy_from_slice(&digest[..8]);
    let acquired = observe_db_query(
        "referrals.schedule.command.reserve",
        sqlx::query_scalar::<_, bool>("SELECT pg_try_advisory_xact_lock($1)")
            .bind(i64::from_be_bytes(lock))
            .fetch_one(&mut **tx),
    )
    .await?;
    if !acquired {
        return Err(ScheduleCommandBusy.into());
    }
    Ok(())
}

pub async fn schedule_command(
    pool: &PgPool,
    mut actor: ReferralResponseActor,
    patient: Uuid,
    id: Uuid,
    input: ReferralScheduleCommandRequest,
) -> anyhow::Result<ReferralScheduleReceipt> {
    let request_id = input.client_request_id;
    if request_id.is_nil() || patient.is_nil() || id.is_nil() || input.ends_at <= input.starts_at {
        return Err(ResponseError::InvalidInput.into());
    }
    let payload_digest = input_digest(&input)?;
    let key = hash(request_id.as_bytes());
    let mut tx = pool.begin().await?;
    let r = root(&mut tx, &actor, Some(patient), id, true).await?;
    access::authority(&mut tx, &mut actor, false, true).await?;
    access::patient(&mut tx, &actor, &r, false).await?;
    reserve(&mut tx, actor.facility_id, &key).await?;

    let previous = observe_db_query(
        "referrals.schedule.command.existing",
        sqlx::query_as::<_, SavedSchedule>(
            "SELECT patient_id,referral_id,actor_user_id,payload_digest,receipt \
             FROM referral_schedule_commands WHERE facility_id=$1 AND request_key_hash=$2",
        )
        .bind(actor.facility_id)
        .bind(&key)
        .fetch_optional(&mut *tx),
    )
    .await?;
    if let Some(saved) = previous {
        if saved.patient_id != patient
            || saved.referral_id != id
            || saved.actor_user_id != actor.user_id
            || saved.payload_digest != payload_digest
        {
            return Err(ResponseError::RequestConflict.into());
        }
        let mut receipt = saved.receipt.0;
        receipt.replayed = true;
        access::deadline(&mut tx, &actor).await?;
        tx.commit().await?;
        return Ok(receipt);
    }
    if r.updated_at != input.expected_referral_updated_at || r.scheduled_appointment_id.is_some() {
        return Err(ResponseError::SourceChanged.into());
    }

    access::receiving_actor(&mut tx, &mut actor, id).await?;
    let (appointment, recorded_at, manual_booking_reason_present) =
        schedule::book(pool, &mut tx, &actor, &r, input.into()).await?;
    let receipt = ReferralScheduleReceipt {
        client_request_id: request_id,
        patient_id: patient,
        referral_id: id,
        recorded_by_user_id: actor.user_id,
        input_digest: payload_digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
        recorded_at,
        appointment: ReferralScheduledAppointment {
            id: appointment.id,
            clinic_id: appointment.clinic_id,
            session_id: appointment.clinic_session_id,
            service_id: appointment.appointment_type_id,
            practitioner_user_id: appointment.practitioner_user_id,
            starts_at: appointment.starts_at,
            ends_at: appointment.ends_at,
            overbook_reason_present: appointment.overbook_reason.is_some(),
            manual_booking_reason_present,
        },
        replayed: false,
    };
    observe_db_query(
        "referrals.schedule.command.publish",
        sqlx::query(
            "INSERT INTO referral_schedule_commands \
             (facility_id,request_key_hash,patient_id,referral_id,actor_user_id,appointment_id,payload_digest,recorded_at,receipt) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        )
        .bind(actor.facility_id)
        .bind(key)
        .bind(patient)
        .bind(id)
        .bind(actor.user_id)
        .bind(appointment.id)
        .bind(payload_digest)
        .bind(recorded_at)
        .bind(Json(&receipt))
        .execute(&mut *tx),
    )
    .await?;
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(receipt)
}

pub async fn schedule_receipt(
    pool: &PgPool,
    mut actor: ReferralResponseActor,
    patient: Uuid,
    id: Uuid,
    key: Uuid,
) -> anyhow::Result<ReferralScheduleReceipt> {
    if key.is_nil() || patient.is_nil() || id.is_nil() {
        return Err(ResponseError::InvalidInput.into());
    }
    let mut tx = pool.begin().await?;
    let r = root(&mut tx, &actor, Some(patient), id, false).await?;
    access::authority(&mut tx, &mut actor, false, true).await?;
    access::patient(&mut tx, &actor, &r, false).await?;
    let receipt = observe_db_query(
        "referrals.schedule.command.receipt",
        sqlx::query_scalar::<_, Json<ReferralScheduleReceipt>>(
            "SELECT receipt FROM referral_schedule_commands \
             WHERE facility_id=$1 AND request_key_hash=$2 AND patient_id=$3 AND referral_id=$4 AND actor_user_id=$5",
        )
        .bind(actor.facility_id)
        .bind(hash(key.as_bytes()))
        .bind(patient)
        .bind(id)
        .bind(actor.user_id)
        .fetch_optional(&mut *tx),
    )
    .await?
    .ok_or(ResponseError::NotFound)?;
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(receipt.0)
}
