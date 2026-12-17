use chrono::{DateTime, Datelike, NaiveDate, Utc};
use hms_domain::billing::{
    CreateRemittanceImportRequest, NhisBatchSettlementReview, NhisBatchStatus,
    NhisBatchSubmissionReceipt, NhisBatchSubmissionResult, NhisRemittanceReceipt,
    NhisSettlementClaim, RecordNhisBatchSubmissionRequest,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use serde::Serialize;
use sqlx::{types::Json, FromRow, Postgres, Transaction};
use uuid::Uuid;

use super::{remittance_from_row, RemittanceRow};
use crate::auth::assurance::{self, BusinessFactorActor, FactorError, PrivilegedDeadline};
use crate::{codec, PgPool};

const MAX_BATCH_CLAIMS: usize = 100;
type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug)]
pub enum NhisSettlementConflict {
    BatchUnavailable,
    BatchIneligible,
    ClaimIneligible,
    ReviewChanged,
    InvalidInput,
    RequestConflict,
    ReferenceUsed,
}

impl std::fmt::Display for NhisSettlementConflict {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::BatchUnavailable => "The NHIS batch is unavailable.",
            Self::BatchIneligible => "The NHIS batch is not eligible for this action.",
            Self::ClaimIneligible => "One or more selected claims cannot accept the allocation.",
            Self::ReviewChanged => {
                "The reviewed NHIS record changed. Load it again before continuing."
            }
            Self::InvalidInput => "The NHIS submission or allocation details are invalid.",
            Self::RequestConflict => "This request identifier cannot be used for these details.",
            Self::ReferenceUsed => "This external reference has already been recorded.",
        })
    }
}

impl std::error::Error for NhisSettlementConflict {}

#[derive(FromRow)]
struct Batch {
    id: Uuid,
    batch_number: String,
    status: String,
    claim_count: i64,
    total_amount_minor: i64,
    currency: String,
    export_checksum: Option<String>,
    submitted_at: Option<DateTime<Utc>>,
    submitted_by_user_id: Option<Uuid>,
    submitted_reference: Option<String>,
    submitted_client_request_id: Option<Uuid>,
}

#[derive(FromRow)]
pub(super) struct Claim {
    claim_id: Uuid,
    pub(super) invoice_id: Uuid,
    claim_number: String,
    invoice_number: String,
    pub(super) status: String,
    pub(super) currency: String,
    pub(super) amount_minor: i64,
    payer_receivable_minor: i64,
}

#[derive(Serialize)]
struct AllocationPosting<'a> {
    adjustment_id: Uuid,
    claim_id: Uuid,
    invoice_id: Uuid,
    claim_number: &'a str,
    invoice_number: &'a str,
    paid_amount_minor: i64,
    paid_date: NaiveDate,
    remaining: i64,
}

#[derive(FromRow)]
struct SavedRemittance {
    #[sqlx(flatten)]
    remittance: RemittanceRow,
    imported_by_user_id: Uuid,
    reviewed_input: Json<CreateRemittanceImportRequest>,
}

async fn authorize(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
) -> anyhow::Result<PrivilegedDeadline> {
    let facility_id = actor.identity.facility_id;
    let user_id = actor.identity.user_id;
    let end = assurance::require_family_business_tx(
        tx,
        actor,
        facility_id,
        user_id,
        PermissionCode::NhisClaimManage,
        FeatureKey::Nhis,
    )
    .await?;
    assurance::require_current_feature_tx(tx, &actor.identity, FeatureKey::Billing).await?;
    let has_demographics: bool = sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM effective_user_permissions
             WHERE user_id = $1 AND permission_code = 'patient.demographics.view'
         ) AND EXISTS (
             SELECT 1 FROM effective_user_patient_visibility
             WHERE user_id = $1 AND visibility = 'demographics'
         )",
    )
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await?;
    if !has_demographics {
        return Err(FactorError::AuthorizationExpired.into());
    }
    Ok(end)
}

async fn batch(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    batch_id: Uuid,
    lock: bool,
) -> anyhow::Result<Option<Batch>> {
    let lock = if lock { "FOR UPDATE" } else { "FOR SHARE" };
    let query = format!(
        "SELECT id, batch_number, status, claim_count, total_amount_minor, currency,
                export_checksum, submitted_at, submitted_by_user_id, submitted_reference,
                submitted_client_request_id
         FROM nhis_batches WHERE facility_id = $1 AND id = $2 {lock}"
    );
    Ok(sqlx::query_as(&query)
        .bind(facility_id)
        .bind(batch_id)
        .fetch_optional(&mut **tx)
        .await?)
}

pub(super) async fn verified_batch_members(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    batch_id: Uuid,
    claim_count: i64,
    lock: bool,
) -> anyhow::Result<Vec<Claim>> {
    // Count the bounded complete membership, including malformed foreign links.
    // The joined read must account for each entry and prove the entire patient,
    // invoice, claim and batch ownership graph before any write or publication.
    let member_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM (
             SELECT 1 FROM nhis_batch_claims WHERE batch_id = $1 LIMIT 101
         ) membership",
    )
    .bind(batch_id)
    .fetch_one(&mut **tx)
    .await?;
    if !(1..=MAX_BATCH_CLAIMS as i64).contains(&member_count) || member_count != claim_count {
        return Err(NhisSettlementConflict::BatchIneligible.into());
    }

    let lock = if lock {
        "FOR UPDATE OF claims FOR SHARE OF membership FOR KEY SHARE OF invoices, patients"
    } else {
        ""
    };
    let query = format!(
        "SELECT claims.id AS claim_id, invoices.id AS invoice_id, claims.claim_number,
                invoices.invoice_number, claims.status, claims.currency, claims.amount_minor,
                claims.payer_receivable_minor
         FROM nhis_batch_claims AS membership
         JOIN nhis_claims AS claims ON claims.id = membership.claim_id
             AND claims.facility_id = membership.facility_id
         JOIN invoices ON invoices.id = claims.invoice_id AND invoices.facility_id = claims.facility_id
             AND invoices.patient_id = claims.patient_id AND invoices.currency = claims.currency
         JOIN patients ON patients.id = claims.patient_id AND patients.facility_id = claims.facility_id
         WHERE membership.batch_id = $1 AND membership.facility_id = $2
         ORDER BY claims.id LIMIT 101 {lock}"
    );
    let claims = sqlx::query_as::<_, Claim>(&query)
        .bind(batch_id)
        .bind(facility_id)
        .fetch_all(&mut **tx)
        .await?;
    if claims.len() as i64 != member_count {
        return Err(NhisSettlementConflict::BatchIneligible.into());
    }
    Ok(claims)
}

async fn members(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    batch: &Batch,
    lock: bool,
) -> anyhow::Result<Vec<Claim>> {
    let claims = verified_batch_members(tx, facility_id, batch.id, batch.claim_count, lock).await?;
    let total = claims.iter().try_fold(0_i64, |total, claim| {
        if claim.amount_minor < 0
            || !(0..=claim.amount_minor).contains(&claim.payer_receivable_minor)
            || claim.currency != batch.currency
        {
            return None;
        }
        total.checked_add(claim.amount_minor)
    });
    if total != Some(batch.total_amount_minor) {
        return Err(NhisSettlementConflict::BatchIneligible.into());
    }

    Ok(claims)
}

pub async fn review(
    pool: &PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<NhisBatchSettlementReview>> {
    let mut tx = pool.begin().await?;
    let Some(batch) = batch(&mut tx, facility_id, id, false).await? else {
        return Ok(None);
    };
    let claims = members(&mut tx, facility_id, &batch, false)
        .await?
        .into_iter()
        .map(|claim| {
            Ok(NhisSettlementClaim {
                claim_id: claim.claim_id,
                claim_number: claim.claim_number,
                invoice_number: claim.invoice_number,
                status: codec::decode(&claim.status)?,
                payer_receivable_minor: claim.payer_receivable_minor,
            })
        })
        .collect::<anyhow::Result<_>>()?;
    let review = NhisBatchSettlementReview {
        batch_id: batch.id,
        batch_number: batch.batch_number,
        status: codec::decode(&batch.status)?,
        currency: batch.currency,
        export_checksum: batch.export_checksum,
        submission_reference: batch.submitted_reference,
        claims,
    };
    tx.commit().await?;
    Ok(Some(review))
}

fn submission_receipt(batch: &Batch) -> anyhow::Result<NhisBatchSubmissionReceipt> {
    let (Some(id), Some(actor), Some(reference), Some(at), Some(checksum)) = (
        batch.submitted_client_request_id,
        batch.submitted_by_user_id,
        &batch.submitted_reference,
        batch.submitted_at,
        &batch.export_checksum,
    ) else {
        anyhow::bail!("NHIS submission evidence is incomplete");
    };
    Ok(NhisBatchSubmissionReceipt {
        client_request_id: id,
        recorded_by_user_id: actor,
        reviewed_input: RecordNhisBatchSubmissionRequest {
            client_request_id: id,
            expected_export_checksum: checksum.clone(),
            submission_reference: reference.clone(),
        },
        result: NhisBatchSubmissionResult {
            batch_id: batch.id,
            batch_number: batch.batch_number.clone(),
            export_checksum: checksum.clone(),
            submission_reference: reference.clone(),
            submitted_at: at,
            status: NhisBatchStatus::Submitted,
        },
    })
}

pub async fn own_submission_receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<Option<NhisBatchSubmissionReceipt>> {
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let batch: Option<Batch> = sqlx::query_as(
        "SELECT id, batch_number, status, claim_count, total_amount_minor, currency,
                export_checksum, submitted_at, submitted_by_user_id, submitted_reference,
                submitted_client_request_id
         FROM nhis_batches
         WHERE facility_id = $1 AND submitted_client_request_id = $2
             AND submitted_by_user_id = $3 FOR SHARE",
    )
    .bind(facility)
    .bind(id)
    .bind(actor.identity.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let receipt = if let Some(batch) = batch {
        members(&mut tx, facility, &batch, false).await?;
        Some(submission_receipt(&batch)?)
    } else {
        None
    };
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(receipt)
}

fn valid_reference(reference: &str) -> bool {
    !reference.is_empty()
        && reference == reference.trim()
        && reference.chars().count() <= 160
        && !reference.chars().any(char::is_control)
}

pub async fn record_submission(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    batch_id: Uuid,
    request: RecordNhisBatchSubmissionRequest,
    correlation_id: &str,
) -> anyhow::Result<NhisBatchSubmissionReceipt> {
    if request.client_request_id.is_nil()
        || !valid_reference(&request.submission_reference)
        || request.expected_export_checksum.len() != 64
        || !request
            .expected_export_checksum
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(NhisSettlementConflict::InvalidInput.into());
    }

    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let batch = batch(&mut tx, facility, batch_id, true)
        .await?
        .ok_or(NhisSettlementConflict::BatchUnavailable)?;
    if batch.submitted_client_request_id == Some(request.client_request_id) {
        let receipt = submission_receipt(&batch)?;
        if receipt.recorded_by_user_id != user || receipt.reviewed_input != request {
            return Err(NhisSettlementConflict::RequestConflict.into());
        }
        members(&mut tx, facility, &batch, false).await?;
        assurance::check_privileged_deadline_tx(&mut tx, end).await?;
        tx.commit().await?;
        return Ok(receipt);
    }
    if batch.status != "exported" || batch.submitted_at.is_some() {
        return Err(NhisSettlementConflict::BatchIneligible.into());
    }
    if batch.export_checksum.as_deref() != Some(request.expected_export_checksum.as_str()) {
        return Err(NhisSettlementConflict::ReviewChanged.into());
    }
    let claims = members(&mut tx, facility, &batch, true).await?;
    if claims
        .iter()
        .any(|claim| claim.status != "ready" || claim.payer_receivable_minor <= 0)
    {
        return Err(NhisSettlementConflict::ClaimIneligible.into());
    }
    let saved = sqlx::query_as::<_, Batch>(
        "UPDATE nhis_batches
         SET status = 'submitted', submitted_at = clock_timestamp(), submitted_by_user_id = $3,
             submitted_reference = $4, submitted_client_request_id = $5
         WHERE facility_id = $1 AND id = $2
         RETURNING id, batch_number, status, claim_count, total_amount_minor, currency,
                   export_checksum, submitted_at, submitted_by_user_id, submitted_reference,
                   submitted_client_request_id",
    )
    .bind(facility)
    .bind(batch_id)
    .bind(user)
    .bind(&request.submission_reference)
    .bind(request.client_request_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        match error
            .as_database_error()
            .and_then(|error| error.constraint())
        {
            Some("nhis_batches_submitted_reference_idx") => {
                NhisSettlementConflict::ReferenceUsed.into()
            }
            Some("nhis_batches_submitted_request_idx") => {
                NhisSettlementConflict::RequestConflict.into()
            }
            _ => anyhow::Error::from(error),
        }
    })?;
    let ids: Vec<_> = claims.iter().map(|claim| claim.claim_id).collect();
    sqlx::query(
        "UPDATE nhis_claims SET status = 'submitted', updated_at = clock_timestamp()
         WHERE facility_id = $1 AND id = ANY($2)",
    )
    .bind(facility)
    .bind(&ids)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        facility,
        user,
        correlation_id,
        "billing.nhis_batch.submission_recorded",
        "nhis_batch",
        batch_id,
        ids.len(),
    )
    .await?;

    let receipt = submission_receipt(&saved)?;
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(receipt)
}

async fn saved_remittance(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<NhisRemittanceReceipt>> {
    let row = sqlx::query_as::<_, SavedRemittance>(
        "SELECT id, batch_id, reference, status, total_paid_minor, currency, imported_at,
                imported_by_user_id, reviewed_input
         FROM remittance_imports
         WHERE facility_id = $1 AND id = $2 AND reviewed_input IS NOT NULL",
    )
    .bind(facility_id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    row.map(|row| {
        Ok(NhisRemittanceReceipt {
            client_request_id: row.remittance.id,
            recorded_by_user_id: row.imported_by_user_id,
            reviewed_input: row.reviewed_input.0,
            result: remittance_from_row(row.remittance)?,
        })
    })
    .transpose()
}

pub async fn own_remittance_receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<Option<NhisRemittanceReceipt>> {
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let receipt = saved_remittance(&mut tx, facility, id)
        .await?
        .filter(|receipt| receipt.recorded_by_user_id == actor.identity.user_id);
    if let Some(receipt) = &receipt {
        let batch = batch(&mut tx, facility, receipt.result.batch_id, false)
            .await?
            .ok_or(NhisSettlementConflict::BatchUnavailable)?;
        members(&mut tx, facility, &batch, false).await?;
    }
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(receipt)
}

fn validate_request(request: &CreateRemittanceImportRequest) -> anyhow::Result<()> {
    if request.client_request_id.is_nil()
        || !valid_reference(&request.reference)
        || request.allocations.is_empty()
        || request.allocations.len() > MAX_BATCH_CLAIMS
    {
        return Err(NhisSettlementConflict::InvalidInput.into());
    }

    let mut seen = std::collections::HashSet::with_capacity(request.allocations.len());
    let total = request
        .allocations
        .iter()
        .try_fold(0_i64, |total, allocation| {
            if !seen.insert(allocation.claim_id)
                || allocation.paid_amount_minor <= 0
                || allocation.expected_payer_receivable_minor < allocation.paid_amount_minor
                || allocation.paid_date.year() < 1
            {
                return None;
            }
            total.checked_add(allocation.paid_amount_minor)
        });
    if total != Some(request.total_paid_minor) {
        return Err(NhisSettlementConflict::InvalidInput.into());
    }
    Ok(())
}

pub async fn allocate_remittance(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    request: CreateRemittanceImportRequest,
    correlation_id: &str,
) -> anyhow::Result<NhisRemittanceReceipt> {
    validate_request(&request)?;
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let batch = batch(&mut tx, facility, request.batch_id, true)
        .await?
        .ok_or(NhisSettlementConflict::BatchUnavailable)?;
    if let Some(receipt) = saved_remittance(&mut tx, facility, request.client_request_id).await? {
        if receipt.recorded_by_user_id != user || receipt.reviewed_input != request {
            return Err(NhisSettlementConflict::RequestConflict.into());
        }
        members(&mut tx, facility, &batch, false).await?;
        assurance::check_privileged_deadline_tx(&mut tx, end).await?;
        tx.commit().await?;
        return Ok(receipt);
    }
    if batch.status != "submitted" || batch.submitted_at.is_none() {
        return Err(NhisSettlementConflict::BatchIneligible.into());
    }
    if request.currency != batch.currency {
        return Err(NhisSettlementConflict::ReviewChanged.into());
    }
    let today: NaiveDate =
        sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date")
            .fetch_one(&mut *tx)
            .await?;
    let claims = members(&mut tx, facility, &batch, true).await?;
    let mut complete = claims
        .iter()
        .filter(|claim| claim.status == "remitted" && claim.payer_receivable_minor == 0)
        .count();
    let mut rows = Vec::with_capacity(request.allocations.len());
    for allocation in &request.allocations {
        if allocation.paid_date > today {
            return Err(NhisSettlementConflict::InvalidInput.into());
        }
        let claim = claims
            .binary_search_by_key(&allocation.claim_id, |claim| claim.claim_id)
            .map(|index| &claims[index])
            .map_err(|_| NhisSettlementConflict::ClaimIneligible)?;
        if claim.status != "submitted" {
            return Err(NhisSettlementConflict::ClaimIneligible.into());
        }
        if claim.payer_receivable_minor != allocation.expected_payer_receivable_minor {
            return Err(NhisSettlementConflict::ReviewChanged.into());
        }
        let remaining = claim.payer_receivable_minor - allocation.paid_amount_minor;
        complete += usize::from(remaining == 0);
        rows.push(AllocationPosting {
            adjustment_id: Uuid::new_v4(),
            claim_id: claim.claim_id,
            invoice_id: claim.invoice_id,
            claim_number: &claim.claim_number,
            invoice_number: &claim.invoice_number,
            paid_amount_minor: allocation.paid_amount_minor,
            paid_date: allocation.paid_date,
            remaining,
        });
    }

    sqlx::query(
        "INSERT INTO remittance_imports
            (id, facility_id, batch_id, reference, status, total_paid_minor, currency,
             imported_by_user_id, reviewed_input)
         VALUES ($1, $2, $3, $4, 'imported', $5, $6, $7, $8)",
    )
    .bind(request.client_request_id)
    .bind(facility)
    .bind(batch.id)
    .bind(&request.reference)
    .bind(request.total_paid_minor)
    .bind(&batch.currency)
    .bind(user)
    .bind(Json(&request))
    .execute(&mut *tx)
    .await
    .map_err(|error| {
        match error
            .as_database_error()
            .and_then(|error| error.constraint())
        {
            Some("remittance_imports_pkey") => NhisSettlementConflict::RequestConflict.into(),
            Some("remittance_imports_facility_id_reference_key") => {
                NhisSettlementConflict::ReferenceUsed.into()
            }
            _ => anyhow::Error::from(error),
        }
    })?;

    // Post reviewed amounts to the NHIS receivable only. Neither patient cash
    // nor provider settlement is a source of payer AR evidence.
    let posted = sqlx::query(
        "WITH allocations AS MATERIALIZED (
             SELECT * FROM jsonb_to_recordset($4::jsonb) AS reviewed(
                adjustment_id uuid, claim_id uuid, invoice_id uuid, claim_number text,
                invoice_number text, paid_amount_minor bigint, paid_date date, remaining bigint
             )
         ), posted AS (
             INSERT INTO nhis_claim_ar_adjustments
                 (id, facility_id, claim_id, adjustment_kind, amount_minor, reason, recorded_by_user_id)
             SELECT adjustment_id, $1, claim_id, 'remittance', paid_amount_minor,
                    'NHIS remittance allocation', $2 FROM allocations
             RETURNING id
         ), lines AS (
             INSERT INTO remittance_import_lines
                 (id, facility_id, import_id, claim_id, invoice_id, claim_number, invoice_number,
                  paid_amount_minor, paid_date, match_status, ar_adjustment_id)
             SELECT gen_random_uuid(), $1, $3, claim_id, invoice_id, claim_number, invoice_number,
                    paid_amount_minor, paid_date,
                    CASE WHEN remaining = 0 THEN 'matched' ELSE 'underpaid' END, adjustment_id
             FROM allocations JOIN posted ON allocations.adjustment_id = posted.id
             RETURNING claim_id
         )
         UPDATE nhis_claims
         SET payer_receivable_minor = allocations.remaining,
             status = CASE WHEN allocations.remaining = 0 THEN 'remitted' ELSE status END,
             updated_at = clock_timestamp()
         FROM allocations JOIN lines USING (claim_id)
         WHERE nhis_claims.facility_id = $1 AND nhis_claims.id = allocations.claim_id",
    )
    .bind(facility)
    .bind(user)
    .bind(request.client_request_id)
    .bind(Json(rows))
    .execute(&mut *tx)
    .await?;
    if posted.rows_affected() != request.allocations.len() as u64 {
        anyhow::bail!("NHIS remittance posting did not update every reviewed claim");
    }

    if complete == claims.len() {
        sqlx::query(
            "UPDATE nhis_batches SET status = 'remitted' WHERE facility_id = $1 AND id = $2",
        )
        .bind(facility)
        .bind(batch.id)
        .execute(&mut *tx)
        .await?;
    }
    audit(
        &mut tx,
        facility,
        user,
        correlation_id,
        "billing.nhis_remittance.allocated",
        "remittance_import",
        request.client_request_id,
        request.allocations.len(),
    )
    .await?;

    let receipt = saved_remittance(&mut tx, facility, request.client_request_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("NHIS remittance receipt is unavailable"))?;
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(receipt)
}

async fn audit(
    tx: &mut Tx<'_>,
    facility: Uuid,
    actor: Uuid,
    request: &str,
    event_type: &str,
    resource_type: &str,
    resource_id: Uuid,
    count: usize,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO audit_events
            (id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(facility)
    .bind(actor)
    .bind(request)
    .bind(event_type)
    .bind(resource_type)
    .bind(resource_id)
    .bind(serde_json::json!({ "claim_count": count }))
    .execute(&mut **tx)
    .await?;
    Ok(())
}
