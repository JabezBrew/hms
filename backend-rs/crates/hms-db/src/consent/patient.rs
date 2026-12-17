use super::{
    apply_revocation, insert_grant, patient_consent_from_row, ConsentCursor, ConsentGrantExpired,
    NewConsentGrant, PatientConsentRow, GRANT_PROJECTION,
};
use crate::auth::assurance::{self, BusinessFactorActor, FactorError, PrivilegedDeadline};
use crate::{network, PgPool};
use chrono::{DateTime, Utc};
use hms_domain::{
    consent::{
        ConsentCommandKind, ConsentGrantStatus, ConsentScope, PatientConsentCommandReceipt,
        PatientConsentGrant,
    },
    deployment::{FeatureKey, PermissionCode},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{types::Json, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug)]
pub enum ConsentCommandError {
    PatientNotFound,
    GrantNotFound,
    ReceiptNotFound,
    RequestReused,
}

impl std::fmt::Display for ConsentCommandError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Patient consent command could not be confirmed.")
    }
}

impl std::error::Error for ConsentCommandError {}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PatientConsentCommand {
    Grant {
        scope: ConsentScope,
        purpose: String,
        expires_at: Option<DateTime<Utc>>,
    },
    Revoke {
        grant_id: Uuid,
    },
}

async fn authorize(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
    patient_id: Uuid,
    require_factor: bool,
) -> anyhow::Result<Option<PrivilegedDeadline>> {
    let facility_id = actor.identity.facility_id;
    let user_id = actor.identity.user_id;
    let privileged_deadline = if require_factor {
        Some(
            assurance::require_family_business_tx(
                tx,
                actor,
                facility_id,
                user_id,
                PermissionCode::ConsentManage,
                FeatureKey::Patients,
            )
            .await?,
        )
    } else {
        assurance::require_read_session_tx(tx, &mut actor.identity).await?;
        assurance::require_current_feature_tx(tx, &actor.identity, FeatureKey::Patients).await?;
        network::require_publication_tx(tx, facility_id, actor.resolved_network_policy_version)
            .await?;
        None
    };
    let (permitted, boundary): (bool, Option<DateTime<Utc>>) = sqlx::query_as(
        "SELECT ((
            SELECT count(*) FROM effective_user_permissions
            WHERE user_id = $1 AND permission_code IN ('consent.manage', 'patient.demographics.view')
         ) = 2 AND EXISTS (
            SELECT 1 FROM effective_user_patient_visibility WHERE user_id = $1 AND visibility = 'demographics'
         )), (
            SELECT min(boundary)
            FROM user_authority_boundaries
            CROSS JOIN LATERAL (VALUES (starts_at), (ends_at)) AS boundaries(boundary)
            WHERE facility_id = $2 AND user_id = $1 AND boundary > transaction_timestamp()
         )",
    )
    .bind(user_id)
    .bind(facility_id)
    .fetch_one(&mut **tx)
    .await?;
    if !permitted {
        return Err(FactorError::AuthorizationExpired.into());
    }
    if let Some(boundary) = boundary {
        actor.identity.valid_until = actor.identity.valid_until.min(boundary);
    }
    let patient: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id = $1 AND id = $2 FOR KEY SHARE",
    )
    .bind(facility_id)
    .bind(patient_id)
    .fetch_optional(&mut **tx)
    .await?;
    check_deadline(tx, actor, privileged_deadline).await?;
    if patient.is_none() {
        return Err(ConsentCommandError::PatientNotFound.into());
    }
    Ok(privileged_deadline)
}

async fn check_deadline(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    privileged_deadline: Option<PrivilegedDeadline>,
) -> anyhow::Result<DateTime<Utc>> {
    let checked_at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut **tx)
        .await?;
    if checked_at >= actor.identity.valid_until {
        return Err(FactorError::AuthorizationExpired.into());
    }
    if let Some(end) = privileged_deadline {
        end.check_at(checked_at)?;
    }
    Ok(checked_at)
}

fn query_grants(facility_id: Uuid, patient_id: Uuid) -> QueryBuilder<'static, Postgres> {
    let mut query = QueryBuilder::new("SELECT ");
    query
        .push(GRANT_PROJECTION)
        .push(" FROM consent_grants WHERE facility_id = ")
        .push_bind(facility_id)
        .push(" AND patient_id = ")
        .push_bind(patient_id);
    query
}

async fn grant_by_id(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    patient_id: Uuid,
    grant_id: Uuid,
) -> anyhow::Result<PatientConsentGrant> {
    let mut query = query_grants(facility_id, patient_id);
    let row = query
        .push(" AND id = ")
        .push_bind(grant_id)
        .build_query_as::<PatientConsentRow>()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(ConsentCommandError::GrantNotFound)?;
    patient_consent_from_row(row)
}

pub async fn list(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    patient_id: Uuid,
    cursor: Option<ConsentCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PatientConsentGrant>> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, patient_id, false).await?;
    let mut query = query_grants(actor.identity.facility_id, patient_id);
    if let Some(cursor) = cursor {
        query
            .push(" AND (created_at, id) < (")
            .push_bind(cursor.occurred_at)
            .push(", ")
            .push_bind(cursor.id)
            .push(")");
    }
    let result = query
        .push(" ORDER BY created_at DESC, id DESC LIMIT ")
        .push_bind(limit)
        .build_query_as::<PatientConsentRow>()
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(patient_consent_from_row)
        .collect::<anyhow::Result<Vec<_>>>()?;
    check_deadline(&mut tx, &actor, None).await?;
    tx.commit().await?;
    Ok(result)
}

type StoredReceipt = (Vec<u8>, Option<Json<PatientConsentCommandReceipt>>);

async fn saved_request(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    patient_id: Uuid,
    request_id: Uuid,
) -> anyhow::Result<Option<StoredReceipt>> {
    Ok(sqlx::query_as(
        "SELECT payload_digest, CASE WHEN patient_id = $4 THEN receipt END
         FROM patient_consent_commands
         WHERE facility_id = $1 AND actor_user_id = $2 AND request_id = $3",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(request_id)
    .bind(patient_id)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn reserve_request(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    request_id: Uuid,
) -> anyhow::Result<()> {
    let mut key = Sha256::new();
    key.update(b"patient_consent_command");
    key.update(actor.identity.facility_id.as_bytes());
    key.update(actor.identity.user_id.as_bytes());
    key.update(request_id.as_bytes());
    let key = i64::from_be_bytes(key.finalize()[..8].try_into()?);
    let reserved = sqlx::query_scalar::<_, bool>("SELECT pg_try_advisory_xact_lock($1)")
        .bind(key)
        .fetch_one(&mut **tx)
        .await?;
    anyhow::ensure!(reserved, "the consent request may already be in progress");
    Ok(())
}

pub async fn dispatch(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    patient_id: Uuid,
    request_id: Uuid,
    command: PatientConsentCommand,
) -> anyhow::Result<PatientConsentCommandReceipt> {
    let digest = Sha256::digest(serde_json::to_vec(&(1, patient_id, &command))?).to_vec();
    let facility_id = actor.identity.facility_id;
    let user_id = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor, patient_id, true).await?;
    reserve_request(&mut tx, &actor, request_id).await?;
    if let Some((saved_digest, receipt)) =
        saved_request(&mut tx, &actor, patient_id, request_id).await?
    {
        let Some(Json(receipt)) = receipt else {
            return Err(ConsentCommandError::RequestReused.into());
        };
        if saved_digest != digest {
            return Err(ConsentCommandError::RequestReused.into());
        }
        check_deadline(&mut tx, &actor, end).await?;
        tx.commit().await?;
        return Ok(receipt);
    }

    let (kind, applied, grant_id) = match command {
        PatientConsentCommand::Grant {
            scope,
            purpose,
            expires_at,
        } => {
            let id = Uuid::new_v4();
            insert_grant(
                &mut tx,
                &NewConsentGrant {
                    id,
                    facility_id,
                    patient_id,
                    scope,
                    purpose,
                    expires_at,
                    created_by_user_id: user_id,
                },
            )
            .await?;
            (ConsentCommandKind::Grant, true, id)
        }
        PatientConsentCommand::Revoke { grant_id } => {
            let applied =
                apply_revocation(&mut tx, facility_id, Some(patient_id), grant_id, user_id).await?;
            (ConsentCommandKind::Revoke, applied, grant_id)
        }
    };
    let receipt = PatientConsentCommandReceipt {
        request_id,
        kind,
        applied,
        grant: grant_by_id(&mut tx, facility_id, patient_id, grant_id).await?,
    };
    anyhow::ensure!(
        applied || receipt.grant.status != ConsentGrantStatus::Active,
        "consent grant changed before revocation could be confirmed"
    );
    sqlx::query(
        "INSERT INTO patient_consent_commands
           (facility_id, patient_id, grant_id, actor_user_id, request_id, payload_digest, receipt)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(facility_id)
    .bind(patient_id)
    .bind(grant_id)
    .bind(user_id)
    .bind(request_id)
    .bind(digest)
    .bind(Json(&receipt))
    .execute(&mut *tx)
    .await?;
    let checked_at = check_deadline(&mut tx, &actor, end).await?;
    if kind == ConsentCommandKind::Grant
        && receipt
            .grant
            .expires_at
            .is_some_and(|expires_at| expires_at <= checked_at)
    {
        return Err(ConsentGrantExpired.into());
    }
    tx.commit().await?;
    Ok(receipt)
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    patient_id: Uuid,
    request_id: Uuid,
) -> anyhow::Result<PatientConsentCommandReceipt> {
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor, patient_id, true).await?;
    let Json(receipt) = sqlx::query_scalar::<_, Json<PatientConsentCommandReceipt>>(
        "SELECT receipt FROM patient_consent_commands
         WHERE facility_id = $1 AND patient_id = $2 AND actor_user_id = $3 AND request_id = $4",
    )
    .bind(actor.identity.facility_id)
    .bind(patient_id)
    .bind(actor.identity.user_id)
    .bind(request_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ConsentCommandError::ReceiptNotFound)?;
    check_deadline(&mut tx, &actor, end).await?;
    tx.commit().await?;
    Ok(receipt)
}
