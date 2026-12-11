use super::SeriesError;
use crate::{care::lifecycle, PgPool};
use chrono::{DateTime, Utc};
use hms_domain::{
    appointment_series::{
        AppointmentSeriesRecurrencePreview, AppointmentSeriesRecurrenceRequest,
        AppointmentSeriesRecurrenceSlot,
    },
    deployment::{FeatureKey, PermissionCode},
};
use uuid::Uuid;

pub async fn preview_recurrence(
    pool: &PgPool,
    mut actor: lifecycle::CareActor,
    rule: AppointmentSeriesRecurrenceRequest,
) -> anyhow::Result<AppointmentSeriesRecurrencePreview> {
    lifecycle::purpose(
        &actor,
        PermissionCode::AppointmentManage,
        FeatureKey::Appointments,
    )?;
    let facility = actor.identity.facility_id;
    let mut tx = pool.begin().await?;
    lifecycle::authority_tx(&mut tx, &mut actor).await?;
    lifecycle::local_patient_tx(&mut tx, facility, rule.patient_id).await?;
    let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let starts = rule.starts_at(now).ok_or(SeriesError::Invalid)?;
    let duration = rule.anchor_ends_at - rule.anchor_starts_at;
    let ends: Vec<_> = starts.iter().map(|start| *start + duration).collect();

    // Resolve at most two eligible candidates per UTC start. A second candidate
    // means the exact session must be selected manually, even if IDs sort stably.
    let candidates: Vec<(Uuid, String, DateTime<Utc>, DateTime<Utc>, Option<Uuid>)> = sqlx::query_as(
        r#"
        WITH anchor AS (
            SELECT s.practitioner_user_id
            FROM clinic_sessions s
            JOIN clinics c ON c.id=s.clinic_id AND c.facility_id=s.facility_id AND c.is_active
            JOIN appointment_types service ON service.id=$3 AND service.facility_id=s.facility_id
                AND service.is_active
            WHERE s.id=$4 AND s.facility_id=$1 AND s.clinic_id=$2 AND s.is_active
        ), sessions AS MATERIALIZED (
            SELECT s.id,s.name,s.facility_id,s.practitioner_user_id,s.mode,s.starts_at,s.ends_at,
                   s.slot_minutes,s.capacity
            FROM clinic_sessions s CROSS JOIN anchor
            WHERE s.facility_id=$1 AND s.clinic_id=$2 AND s.is_active
              AND s.practitioner_user_id IS NOT DISTINCT FROM anchor.practitioner_user_id
              AND s.starts_at<=($5::timestamptz[])[cardinality($5::timestamptz[])]
              AND s.ends_at>=($6::timestamptz[])[1]
              AND (s.practitioner_user_id IS NULL OR EXISTS (
                    SELECT 1 FROM users u WHERE u.id=s.practitioner_user_id
                      AND u.facility_id=s.facility_id AND u.is_active
                  ))
              AND (s.owner_type<>'facility' OR s.owner_id IS NULL OR s.owner_id=s.facility_id)
              AND (s.owner_type<>'service' OR EXISTS (
                    SELECT 1 FROM appointment_types owner WHERE owner.id=s.owner_id
                      AND owner.facility_id=s.facility_id AND owner.is_active
                  ))
              AND NOT EXISTS (
                  SELECT 1 FROM clinic_session_appointment_types allowed
                  JOIN appointment_types t ON t.id=allowed.appointment_type_id
                  WHERE allowed.clinic_session_id=s.id
                    AND (allowed.facility_id<>s.facility_id OR t.facility_id<>s.facility_id)
              )
              AND (NOT EXISTS (
                    SELECT 1 FROM clinic_session_appointment_types allowed
                    WHERE allowed.clinic_session_id=s.id AND allowed.facility_id=s.facility_id
                  ) OR EXISTS (
                    SELECT 1 FROM clinic_session_appointment_types allowed
                    WHERE allowed.clinic_session_id=s.id AND allowed.facility_id=s.facility_id
                      AND allowed.appointment_type_id=$3
                  ))
        )
        SELECT candidate.id,candidate.name,wanted.starts_at,wanted.ends_at,candidate.practitioner_user_id
        FROM unnest($5::timestamptz[],$6::timestamptz[]) WITH ORDINALITY
            AS wanted(starts_at,ends_at,position)
        CROSS JOIN LATERAL (
            SELECT s.id,s.name,s.practitioner_user_id
            FROM sessions s
            WHERE (wanted.position<>1 OR s.id=$4)
              AND s.starts_at<=wanted.starts_at AND s.ends_at>=wanted.ends_at
              AND ((s.mode='capacity_block' AND (s.starts_at,s.ends_at)=(wanted.starts_at,wanted.ends_at))
                OR (s.mode='fixed_slot'
                  AND mod(extract(epoch FROM wanted.starts_at-s.starts_at),
                    NULLIF(COALESCE(s.slot_minutes,30)::numeric * 60,0))=0
                  AND wanted.ends_at=LEAST(s.ends_at,
                    wanted.starts_at+make_interval(mins => COALESCE(s.slot_minutes,30)))))
              AND NOT EXISTS (
                  SELECT 1 FROM appointment_blocked_times b WHERE b.facility_id=s.facility_id
                    AND (b.clinic_session_id=s.id OR b.practitioner_user_id=s.practitioner_user_id)
                    AND b.starts_at<wanted.ends_at AND b.ends_at>wanted.starts_at
              )
              AND s.capacity > (
                  SELECT count(*) FROM appointments a
                  WHERE a.facility_id=s.facility_id AND a.clinic_session_id=s.id
                    AND a.status IN ('scheduled','checked_in')
                    AND (s.mode='capacity_block' OR (a.starts_at<wanted.ends_at AND a.ends_at>wanted.starts_at))
              )
            ORDER BY s.id LIMIT 2
        ) candidate
        ORDER BY wanted.position,candidate.id
        "#,
    )
    .bind(facility)
    .bind(rule.clinic_id)
    .bind(rule.service_id)
    .bind(rule.anchor_session_id)
    .bind(&starts)
    .bind(&ends)
    .fetch_all(&mut *tx)
    .await?;
    if !candidates.iter().map(|row| row.2).eq(starts) {
        return Err(SeriesError::RecurrenceUnavailable.into());
    }
    let slots = candidates
        .into_iter()
        .map(
            |(session_id, session_name, starts_at, ends_at, practitioner_user_id)| {
                AppointmentSeriesRecurrenceSlot {
                    session_id,
                    practitioner_user_id,
                    session_name,
                    starts_at,
                    ends_at,
                }
            },
        )
        .collect();
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(AppointmentSeriesRecurrencePreview { slots })
}
