use chrono::NaiveDate;
use hms_domain::capabilities::feature_flags_for_profile;
use hms_domain::deployment::FeatureKey;
use hms_domain::inventory_standing::GenerateStandingTemplateRequest;
use serde::Deserialize;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use super::standing_orders::{
    generate_standing_template_run_tx, StandingRunActor, StandingTemplateError,
};
use crate::{codec, PgPool};

const MAX_BATCH: usize = 25;

#[derive(Debug, Default)]
pub struct StandingStockPoll {
    pub queued: u64,
    pub processed: usize,
    pub failed: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DueSnapshot {
    facility_id: Uuid,
    template_id: Uuid,
    version: i64,
    scheduled_for: NaiveDate,
}

#[derive(FromRow)]
struct ClaimedJob {
    id: Uuid,
    payload: serde_json::Value,
    attempts: i32,
    lease: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum ProcessResult {
    Completed,
    LeaseLost,
    Blocked(&'static str),
}

/// Queues and processes bounded batches with the existing jobs table. A worker
/// owns only a time-limited attempt; generation and completion publish together.
pub async fn run_standing_stock_scheduler_tick(
    pool: &PgPool,
    worker_id: &str,
    batch_limit: usize,
) -> anyhow::Result<StandingStockPoll> {
    let limit = batch_limit.min(MAX_BATCH);
    let mut result = StandingStockPoll {
        queued: queue_due_snapshots(pool, limit as i64).await?,
        ..Default::default()
    };
    for _ in 0..limit {
        let Some(job) = claim_next(pool, worker_id).await? else {
            break;
        };
        result.processed += 1;
        let Some(lease) = job.lease.as_deref() else {
            result.failed += 1;
            continue;
        };
        let outcome = match serde_json::from_value::<DueSnapshot>(job.payload.clone()) {
            Ok(snapshot) if snapshot.version > 0 => process(pool, job.id, lease, &snapshot).await,
            _ => Ok(ProcessResult::Blocked("standing_stock_invalid_payload")),
        };
        let (reason, retry) = match outcome {
            Ok(ProcessResult::Completed | ProcessResult::LeaseLost) => continue,
            Ok(ProcessResult::Blocked(reason)) => (reason, false),
            Err(_) => ("standing_stock_requisition_failed", true),
        };
        if record_failure(pool, &job, lease, reason, retry).await? {
            result.failed += 1;
        }
    }
    Ok(result)
}

async fn begin(pool: &PgPool) -> anyhow::Result<Transaction<'_, Postgres>> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "SELECT set_config('statement_timeout','3s',true),
                        set_config('lock_timeout','1s',true),
                        set_config('idle_in_transaction_session_timeout','5s',true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

async fn queue_due_snapshots(pool: &PgPool, limit: i64) -> anyhow::Result<u64> {
    let mut tx = begin(pool).await?;
    // Advancing the indexed scan time visits past a blocked template even if it
    // has the oldest due date. Failed snapshots can be reconsidered after the
    // cooldown, using the same job row. A meaningful template edit clears it.
    let queued = sqlx::query(
        r#"
        WITH due AS MATERIALIZED (
            SELECT id, facility_id
            FROM inventory_standing_order_templates
            WHERE status = 'active'
              AND GREATEST(next_run_on::timestamp AT TIME ZONE 'UTC',
                           COALESCE(automatic_retry_at, '-infinity'::timestamptz)) <= now()
            ORDER BY GREATEST(next_run_on::timestamp AT TIME ZONE 'UTC',
                              COALESCE(automatic_retry_at, '-infinity'::timestamptz)), id
            LIMIT $1 FOR UPDATE SKIP LOCKED
        ), scanned AS (
            UPDATE inventory_standing_order_templates t
            SET automatic_retry_at = now() + interval '1 hour'
            FROM due WHERE t.id = due.id AND t.facility_id = due.facility_id
            RETURNING t.id, t.facility_id, t.version, t.next_run_on
        )
        INSERT INTO jobs (id, kind, payload)
        SELECT gen_random_uuid(), 'standing_stock_requisition',
               jsonb_build_object('facility_id', facility_id, 'template_id', id,
                                  'version', version, 'scheduled_for', next_run_on)
        FROM scanned WHERE TRUE
        ON CONFLICT ((payload ->> 'facility_id'), (payload ->> 'template_id'),
                     (payload ->> 'version'), (payload ->> 'scheduled_for'))
        WHERE kind = 'standing_stock_requisition'
        DO UPDATE SET status = 'queued', attempts = 0, available_at = now(),
                      last_error = NULL, updated_at = now()
        WHERE jobs.status = 'failed'
    "#,
    )
    .bind(limit)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(queued)
}

async fn claim_next(pool: &PgPool, worker_id: &str) -> anyhow::Result<Option<ClaimedJob>> {
    let mut tx = begin(pool).await?;
    // A running attempt's available_at is its lease end. Each claim receives a
    // new token even when replicas share a process ID or a failed job is reset.
    let job = sqlx::query_as(r#"
        WITH next_job AS (
            SELECT id FROM jobs
            WHERE kind = 'standing_stock_requisition' AND status IN ('queued', 'running')
              AND available_at <= now()
            ORDER BY available_at, created_at, id
            LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE jobs j
        SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'running' END,
            attempts = CASE WHEN attempts >= 3 THEN attempts ELSE attempts + 1 END,
            locked_by = CASE WHEN attempts >= 3 THEN NULL ELSE $1 || ':' || gen_random_uuid()::text END,
            locked_at = CASE WHEN attempts >= 3 THEN NULL ELSE clock_timestamp() END,
            available_at = CASE WHEN attempts >= 3 THEN available_at ELSE clock_timestamp() + interval '120 seconds' END,
            last_error = CASE WHEN attempts >= 3 THEN 'standing_stock_attempts_exhausted' ELSE last_error END,
            updated_at = clock_timestamp()
        FROM next_job WHERE j.id = next_job.id
        RETURNING j.id, j.payload, j.attempts, j.locked_by AS lease
    "#).bind(worker_id).fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    Ok(job)
}

async fn process(
    pool: &PgPool,
    id: Uuid,
    lease: &str,
    snapshot: &DueSnapshot,
) -> anyhow::Result<ProcessResult> {
    let mut tx = begin(pool).await?;
    if !inventory_available(&mut tx, snapshot.facility_id).await? {
        return Ok(ProcessResult::Blocked(
            "standing_stock_inventory_unavailable",
        ));
    }
    let input = GenerateStandingTemplateRequest {
        expected_version: snapshot.version,
        scheduled_for: snapshot.scheduled_for,
    };
    let generation = generate_standing_template_run_tx(
        &mut tx,
        StandingRunActor::Scheduler(snapshot.facility_id),
        snapshot.template_id,
        input,
    )
    .await;
    if let Err(error) = generation {
        use StandingTemplateError as E;
        match error.downcast_ref::<E>() {
            Some(E::VersionConflict | E::NotDue | E::OccurrenceChanged | E::Terminal) => {}
            Some(E::UnitChanged) => {
                return Ok(ProcessResult::Blocked("standing_stock_unit_changed"))
            }
            Some(E::ReferencesUnavailable) => {
                return Ok(ProcessResult::Blocked(
                    "standing_stock_references_unavailable",
                ))
            }
            Some(E::IncompleteSnapshot | E::InvalidInput) => {
                return Ok(ProcessResult::Blocked("standing_stock_snapshot_invalid"))
            }
            None => return Err(error),
        }
    }

    // Producer and consumer both lock the template before touching the job.
    // If another worker has already reclaimed this lease, discard all writes.
    let _ = sqlx::query(
        "SELECT id FROM jobs WHERE id = $1 AND kind = 'standing_stock_requisition' FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let completed = sqlx::query(
        r#"
        UPDATE jobs SET status = 'completed', locked_by = NULL, locked_at = NULL,
                        last_error = NULL, updated_at = clock_timestamp()
        WHERE id = $1 AND kind = 'standing_stock_requisition' AND status = 'running'
          AND locked_by = $2 AND available_at > clock_timestamp()
    "#,
    )
    .bind(id)
    .bind(lease)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if completed != 1 {
        tx.rollback().await?;
        return Ok(ProcessResult::LeaseLost);
    }
    tx.commit().await?;
    Ok(ProcessResult::Completed)
}

async fn inventory_available(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
) -> anyhow::Result<bool> {
    // Entitlement updates take this same parent lock even if inserting the
    // first override row. Read the override in a fresh statement after waits.
    let profile = sqlx::query_scalar::<_, String>(
        "SELECT deployment_profile FROM facilities WHERE id = $1 AND is_active FOR SHARE",
    )
    .bind(facility)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(profile) = profile else {
        return Ok(false);
    };
    let override_enabled = sqlx::query_scalar::<_, bool>("SELECT enabled FROM facility_feature_entitlements WHERE facility_id = $1 AND feature_key = 'inventory'")
        .bind(facility).fetch_optional(&mut **tx).await?;
    if let Some(enabled) = override_enabled {
        return Ok(enabled);
    }
    Ok(feature_flags_for_profile(codec::decode(&profile)?)
        .get(&FeatureKey::Inventory)
        .copied()
        .unwrap_or(false))
}

async fn record_failure(
    pool: &PgPool,
    job: &ClaimedJob,
    lease: &str,
    reason: &'static str,
    retry: bool,
) -> anyhow::Result<bool> {
    let mut tx = begin(pool).await?;
    let changed = sqlx::query(r#"
        UPDATE jobs
        SET status = CASE WHEN $4 AND attempts < 3 THEN 'queued' ELSE 'failed' END,
            available_at = CASE WHEN $4 AND attempts < 3 THEN clock_timestamp() + interval '30 seconds' ELSE available_at END,
            locked_by = NULL, locked_at = NULL, last_error = $5, updated_at = clock_timestamp()
        WHERE id = $1 AND kind = 'standing_stock_requisition' AND status = 'running'
          AND locked_by = $2 AND attempts = $3 AND available_at > clock_timestamp()
    "#).bind(job.id).bind(lease).bind(job.attempts).bind(retry).bind(reason).execute(&mut *tx).await?.rows_affected();
    tx.commit().await?;
    Ok(changed == 1)
}
