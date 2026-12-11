use chrono::{DateTime, Datelike, Utc};
use hms_domain::admin::{
    AuditExportDownload, AuditExportEvent, AuditExportEventKind, AuditExportReceipt,
    PrepareAuditExport,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sqlx::{types::Json, FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    admin::{insert_audit_event_tx, NewAuditEvent},
    auth::assurance::{self, BusinessFactorActor, PrivilegedDeadline},
    codec, PgPool,
};

const MAX_EVENTS: usize = 250;
const MAX_ACTIVE_EXPORTS: i64 = 3;

#[derive(Debug, PartialEq, Eq)]
pub enum AuditExportError {
    InvalidRange,
    RequestConflict,
    TooManyEvents,
    Busy,
    Missing,
}

impl std::fmt::Display for AuditExportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Audit export could not be prepared or loaded.")
    }
}

impl std::error::Error for AuditExportError {}

type Tx<'a> = Transaction<'a, Postgres>;

async fn begin<'a>(
    pool: &'a PgPool,
    actor: &mut BusinessFactorActor,
) -> anyhow::Result<(Tx<'a>, PrivilegedDeadline)> {
    let mut tx = pool.begin().await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let end = assurance::require_family_business_tx(
        &mut tx,
        actor,
        facility,
        user,
        PermissionCode::AdminAuthorityManage,
        FeatureKey::Admin,
    )
    .await?;
    sqlx::query("SET LOCAL statement_timeout = '750ms'")
        .execute(&mut *tx)
        .await?;
    Ok((tx, end))
}

async fn finish(
    mut tx: Tx<'_>,
    end: PrivilegedDeadline,
    expires_at: DateTime<Utc>,
) -> anyhow::Result<()> {
    let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    end.check_at(now)?;
    if now >= expires_at {
        return Err(AuditExportError::Missing.into());
    }
    tx.commit().await?;
    Ok(())
}

#[derive(FromRow)]
struct ReceiptRow {
    request_id: Uuid,
    start_date: chrono::NaiveDate,
    end_date: chrono::NaiveDate,
    prepared_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
    event_count: i32,
}

impl From<ReceiptRow> for AuditExportReceipt {
    fn from(row: ReceiptRow) -> Self {
        Self {
            request_id: row.request_id,
            start_date: row.start_date,
            end_date: row.end_date,
            prepared_at: row.prepared_at,
            expires_at: row.expires_at,
            event_count: row.event_count,
        }
    }
}

async fn receipt(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    request_id: Uuid,
) -> anyhow::Result<Option<AuditExportReceipt>> {
    let saved = sqlx::query_as::<_, ReceiptRow>(
        "SELECT request_id, start_date, end_date, prepared_at, expires_at,
                jsonb_array_length(events) AS event_count
         FROM audit_export_results WHERE facility_id=$1 AND actor_user_id=$2 AND request_id=$3
           AND expires_at > clock_timestamp()",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(request_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(saved.map(Into::into))
}

pub async fn prepare(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    input: PrepareAuditExport,
    correlation_id: &str,
) -> anyhow::Result<AuditExportReceipt> {
    if input.request_id.is_nil()
        || !(1..=9999).contains(&input.start_date.year())
        || !(1..=9999).contains(&input.end_date.year())
        || !(0..=6).contains(&(input.end_date - input.start_date).num_days())
    {
        return Err(AuditExportError::InvalidRange.into());
    }
    let (mut tx, end) = begin(pool, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let available: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(hashtextextended(
            'hms.audit-export.v1:' || $1::uuid::text || ':' || $2::uuid::text, 0
         ))",
    )
    .bind(facility)
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    if !available {
        return Err(AuditExportError::Busy.into());
    }
    if let Some(saved) = receipt(&mut tx, &actor, input.request_id).await? {
        if (saved.start_date, saved.end_date) != (input.start_date, input.end_date) {
            return Err(AuditExportError::RequestConflict.into());
        }
        finish(tx, end, saved.expires_at).await?;
        return Ok(saved);
    }

    let historical: bool = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM audit_events WHERE facility_id=$1 AND actor_user_id=$2 AND resource_id=$3
                  AND event_type='admin.audit_export.prepared'
         )",
    )
    .bind(facility)
    .bind(user)
    .bind(input.request_id)
    .fetch_one(&mut *tx)
    .await?;
    if historical {
        return Err(AuditExportError::Missing.into());
    }
    let prepared_at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    if input.end_date > prepared_at.date_naive() {
        return Err(AuditExportError::InvalidRange.into());
    }
    sqlx::query(
        "DELETE FROM audit_export_results WHERE facility_id=$1 AND actor_user_id=$2
          AND request_id IN (
             SELECT request_id FROM audit_export_results WHERE facility_id=$1 AND actor_user_id=$2
               AND expires_at <= $3 ORDER BY expires_at LIMIT $4
               FOR UPDATE SKIP LOCKED
          )",
    )
    .bind(facility)
    .bind(user)
    .bind(prepared_at)
    .bind(MAX_ACTIVE_EXPORTS)
    .execute(&mut *tx)
    .await?;
    let active: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM (
            SELECT 1 FROM audit_export_results
            WHERE facility_id=$1 AND actor_user_id=$2 AND expires_at > $3 LIMIT $4
         ) active",
    )
    .bind(facility)
    .bind(user)
    .bind(prepared_at)
    .bind(MAX_ACTIVE_EXPORTS)
    .fetch_one(&mut *tx)
    .await?;
    if active == MAX_ACTIVE_EXPORTS {
        return Err(AuditExportError::Busy.into());
    }

    let event_types = AuditExportEventKind::ALL
        .into_iter()
        .map(codec::encode)
        .collect::<anyhow::Result<Vec<_>>>()?;
    let rows: Vec<(DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT occurred_at, event_type FROM audit_events
         WHERE facility_id=$1 AND occurred_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
           AND occurred_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
           AND occurred_at < $4 AND event_type = ANY($5)
         ORDER BY occurred_at DESC, id DESC LIMIT $6",
    )
    .bind(facility)
    .bind(input.start_date)
    .bind(input.end_date)
    .bind(prepared_at)
    .bind(event_types)
    .bind(MAX_EVENTS as i64 + 1)
    .fetch_all(&mut *tx)
    .await?;
    if rows.len() > MAX_EVENTS {
        return Err(AuditExportError::TooManyEvents.into());
    }
    let events = rows
        .into_iter()
        .map(|(occurred_at, kind)| {
            Ok(AuditExportEvent {
                occurred_at,
                event_type: codec::decode(&kind)?,
            })
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    let saved: ReceiptRow = sqlx::query_as(
        "INSERT INTO audit_export_results
             (facility_id, actor_user_id, request_id, start_date, end_date,
              prepared_at, expires_at, events)
         VALUES ($1,$2,$3,$4,$5,$6,$6::timestamptz + interval '15 minutes',$7)
         RETURNING request_id, start_date, end_date, prepared_at, expires_at,
                   jsonb_array_length(events) AS event_count",
    )
    .bind(facility)
    .bind(user)
    .bind(input.request_id)
    .bind(input.start_date)
    .bind(input.end_date)
    .bind(prepared_at)
    .bind(Json(events))
    .fetch_one(&mut *tx)
    .await?;
    let result = AuditExportReceipt::from(saved);
    audit(
        &mut tx,
        &actor,
        &result,
        correlation_id,
        "admin.audit_export.prepared",
    )
    .await?;
    finish(tx, end, result.expires_at).await?;
    Ok(result)
}

pub async fn own_receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    request_id: Uuid,
) -> anyhow::Result<AuditExportReceipt> {
    let (mut tx, end) = begin(pool, &mut actor).await?;
    let result = receipt(&mut tx, &actor, request_id)
        .await?
        .ok_or(AuditExportError::Missing)?;
    finish(tx, end, result.expires_at).await?;
    Ok(result)
}

pub async fn download(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    request_id: Uuid,
    correlation_id: &str,
) -> anyhow::Result<(AuditExportDownload, DateTime<Utc>)> {
    let (mut tx, end) = begin(pool, &mut actor).await?;
    let receipt = receipt(&mut tx, &actor, request_id)
        .await?
        .ok_or(AuditExportError::Missing)?;
    let events: Json<Vec<AuditExportEvent>> = sqlx::query_scalar(
        "SELECT events FROM audit_export_results
         WHERE facility_id=$1 AND actor_user_id=$2 AND request_id=$3
           AND expires_at > clock_timestamp()",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(request_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AuditExportError::Missing)?;
    audit(
        &mut tx,
        &actor,
        &receipt,
        correlation_id,
        "admin.audit_export.downloaded",
    )
    .await?;
    finish(tx, end, receipt.expires_at).await?;
    let publication_expires_at = receipt.expires_at.min(end.expires_at());
    Ok((
        AuditExportDownload {
            receipt,
            events: events.0,
        },
        publication_expires_at,
    ))
}

/// Reclaim expired payloads without changing the original preparation evidence.
pub async fn prune_expired_results(pool: &PgPool, limit: i64) -> anyhow::Result<u64> {
    let mut tx = pool.begin().await?;
    sqlx::raw_sql(
        "SET LOCAL statement_timeout = '1s';
         SET LOCAL lock_timeout = '250ms';
         SET LOCAL idle_in_transaction_session_timeout = '3s'",
    )
    .execute(&mut *tx)
    .await?;
    let removed = sqlx::query(
        "WITH expired AS (
            SELECT facility_id, actor_user_id, request_id
            FROM audit_export_results
            WHERE expires_at <= statement_timestamp()
            ORDER BY expires_at, facility_id, actor_user_id, request_id
            LIMIT $1 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM audit_export_results AS result USING expired
         WHERE (result.facility_id, result.actor_user_id, result.request_id) =
               (expired.facility_id, expired.actor_user_id, expired.request_id)",
    )
    .bind(limit.clamp(1, 100))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(removed)
}

async fn audit(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    receipt: &AuditExportReceipt,
    correlation_id: &str,
    event_type: &str,
) -> anyhow::Result<()> {
    insert_audit_event_tx(
        tx,
        NewAuditEvent {
            facility_id: actor.identity.facility_id,
            actor_user_id: Some(actor.identity.user_id),
            request_id: Some(correlation_id.to_owned()),
            event_type: event_type.to_owned(),
            resource_type: "audit_export".to_owned(),
            resource_id: Some(receipt.request_id),
            metadata: serde_json::json!({"event_count": receipt.event_count}),
        },
    )
    .await
}
