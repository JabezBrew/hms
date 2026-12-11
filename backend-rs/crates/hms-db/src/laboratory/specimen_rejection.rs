//! Exact, patient-scoped specimen rejection with immutable evidence.
use super::*;
use crate::care::lifecycle::{self, CareActor};

#[derive(Debug)]
pub enum SpecimenRejectionError {
    InvalidReason,
    Conflict,
}

impl std::fmt::Display for SpecimenRejectionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::InvalidReason => "A bounded rejection reason is required.",
            Self::Conflict => "This specimen cannot be rejected from its current state.",
        })
    }
}

impl std::error::Error for SpecimenRejectionError {}

pub async fn reject_specimen_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    context: SpecimenContext,
    reason: String,
) -> anyhow::Result<Option<SpecimenListItem>> {
    let reason = reason.trim();
    if reason.is_empty()
        || reason.len() > 4000
        || reason.chars().count() > 1000
        || reason.chars().any(char::is_control)
    {
        return Err(SpecimenRejectionError::InvalidReason.into());
    }

    let facility = actor.identity.facility_id;
    let mut tx = governed::begin(pool, &mut actor).await?;
    lifecycle::local_patient_tx(&mut tx, facility, context.patient_id).await?;
    let status: Option<String> = sqlx::query_scalar(
        r#"SELECT s.status FROM lab_specimens s WHERE s.id=$1 AND s.facility_id=$2
           AND s.order_id=$3 AND s.patient_id=$4 FOR NO KEY UPDATE OF s NOWAIT"#,
    )
    .bind(context.id)
    .bind(facility)
    .bind(context.order_id)
    .bind(context.patient_id)
    .fetch_optional(&mut *tx)
    .await?;
    let order_matches: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM lab_orders WHERE id=$1 AND facility_id=$2 AND patient_id=$3 FOR SHARE NOWAIT",
    )
    .bind(context.order_id)
    .bind(facility)
    .bind(context.patient_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(status) = status.filter(|_| order_matches.is_some()) else {
        return Ok(None);
    };

    match codec::decode::<SpecimenStatus>(&status)? {
        SpecimenStatus::Collected => {
            let at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
                .fetch_one(&mut *tx)
                .await?;
            sqlx::query("UPDATE lab_specimens SET status='rejected',updated_at=$2 WHERE id=$1")
                .bind(context.id)
                .bind(at)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                r#"INSERT INTO laboratory_specimen_rejections
                (specimen_id,facility_id,order_id,patient_id,actor_user_id,reason,recorded_at)
                VALUES($1,$2,$3,$4,$5,$6,$7)"#,
            )
            .bind(context.id)
            .bind(facility)
            .bind(context.order_id)
            .bind(context.patient_id)
            .bind(actor.identity.user_id)
            .bind(reason)
            .bind(at)
            .execute(&mut *tx)
            .await?;
            sqlx::query(r#"INSERT INTO audit_events
                (id,facility_id,actor_user_id,event_type,resource_type,resource_id,request_id,metadata)
                VALUES(gen_random_uuid(),$1,$2,'laboratory.specimen.rejected','lab_specimen',$3,$4,'{}'::jsonb)"#)
                .bind(facility).bind(actor.identity.user_id).bind(context.id).bind(&actor.identity.request_id)
                .execute(&mut *tx).await?;
        }
        SpecimenStatus::Rejected => {
            let replay: bool = sqlx::query_scalar(
                r#"SELECT EXISTS(SELECT 1 FROM laboratory_specimen_rejections
                   WHERE specimen_id=$1 AND facility_id=$2 AND order_id=$3 AND patient_id=$4
                     AND actor_user_id=$5 AND reason=$6)"#,
            )
            .bind(context.id)
            .bind(facility)
            .bind(context.order_id)
            .bind(context.patient_id)
            .bind(actor.identity.user_id)
            .bind(reason)
            .fetch_one(&mut *tx)
            .await?;
            if !replay {
                return Err(SpecimenRejectionError::Conflict.into());
            }
        }
        SpecimenStatus::Received => return Err(SpecimenRejectionError::Conflict.into()),
    }

    let saved = fetch_specimen_by_id(&mut *tx, facility, context.id)
        .await?
        .ok_or(SpecimenRejectionError::Conflict)?;
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(Some(saved))
}
