use chrono::{DateTime, Utc};
use hms_domain::billing::{
    AdmissionBillingBalance, AdmissionBillingCurrencyBalance, AdmissionBillingQueueItem,
};
use sqlx::FromRow;
use uuid::Uuid;

use crate::PgPool;

#[derive(FromRow)]
pub struct AdmissionBillingTarget {
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
}

pub async fn target(
    pool: &PgPool,
    facility: Uuid,
    discharge: Uuid,
) -> anyhow::Result<Option<AdmissionBillingTarget>> {
    Ok(sqlx::query_as("SELECT d.admission_case_id, d.patient_id FROM discharge_cases d JOIN admission_cases a ON (a.facility_id, a.id, a.patient_id) = (d.facility_id, d.admission_case_id, d.patient_id) WHERE d.facility_id = $1 AND d.id = $2 AND d.status IN ('requested', 'completed')")
        .bind(facility).bind(discharge).fetch_optional(pool).await?)
}

#[derive(FromRow)]
struct QueueRow {
    discharge_case_id: Uuid,
    admission_case_id: Uuid,
    patient_display_name: String,
    requested_at: DateTime<Utc>,
}

pub async fn queue(
    pool: &PgPool,
    facility: Uuid,
    cursor: Option<(DateTime<Utc>, Uuid)>,
    limit: i64,
) -> anyhow::Result<Vec<AdmissionBillingQueueItem>> {
    let (at, id) = cursor.unzip();
    let rows = sqlx::query_as::<_, QueueRow>(r#"
        SELECT page.* FROM (VALUES ('requested'), ('completed')) AS states(status)
        CROSS JOIN LATERAL (
            SELECT d.id AS discharge_case_id, d.admission_case_id, p.first_name || ' ' || p.last_name AS patient_display_name, d.requested_at
            FROM discharge_cases d
            JOIN admission_cases a ON (a.facility_id, a.id, a.patient_id) = (d.facility_id, d.admission_case_id, d.patient_id)
            JOIN patients p ON (p.facility_id, p.id) = (d.facility_id, d.patient_id)
            WHERE d.facility_id = $1 AND d.status = states.status
              AND ($2::timestamptz IS NULL OR (d.requested_at, d.id) < ($2, $3))
            ORDER BY d.requested_at DESC, d.id DESC LIMIT $4
        ) page
        ORDER BY page.requested_at DESC, page.discharge_case_id DESC LIMIT $4
    "#).bind(facility).bind(at).bind(id).bind(limit).fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|row| AdmissionBillingQueueItem {
            discharge_case_id: row.discharge_case_id,
            admission_case_id: row.admission_case_id,
            patient_display_name: row.patient_display_name,
            requested_at: row.requested_at,
        })
        .collect())
}

pub async fn balances(
    pool: &PgPool,
    facility: Uuid,
    discharge: Uuid,
    target: AdmissionBillingTarget,
) -> anyhow::Result<Option<AdmissionBillingBalance>> {
    // Recheck the exact case in the same snapshot as the invoice and claim rows.
    let rows = sqlx::query_as::<_, (bool, Option<String>, Option<String>, Option<String>, Option<String>, i64)>(r#"
        WITH scope AS MATERIALIZED (
            SELECT d.facility_id, d.admission_case_id, d.patient_id
            FROM discharge_cases d
            JOIN admission_cases a ON (a.facility_id, a.id, a.patient_id) = (d.facility_id, d.admission_case_id, d.patient_id)
            WHERE d.facility_id = $1 AND d.id = $2 AND d.admission_case_id = $3 AND d.patient_id = $4
              AND d.status IN ('requested', 'completed')
        ), evidence AS (
            SELECT i.currency, i.gross_amount_minor::numeric AS gross, i.paid_amount_minor::numeric AS paid,
                   c.id IS NOT NULL AS has_claim, c.amount_minor::numeric AS claim_amount,
                   c.status = 'draft' AND c.patient_id = i.patient_id AND c.currency = i.currency
                     AND c.amount_minor BETWEEN 0 AND i.gross_amount_minor AS valid_draft,
                   c.patient_liability_minor::numeric AS patient_liability, c.payer_receivable_minor::numeric AS insurer_due,
                   i.status NOT IN ('issued', 'partially_paid', 'paid') OR i.gross_amount_minor < 0
                     OR i.paid_amount_minor NOT BETWEEN 0 AND i.gross_amount_minor
                     OR (c.id IS NOT NULL AND (c.patient_id <> i.patient_id OR c.currency <> i.currency
                         OR c.status NOT IN ('ready', 'submitted', 'remitted')
                         OR c.amount_minor NOT BETWEEN 0 AND i.gross_amount_minor
                         OR c.patient_liability_minor < 0 OR c.payer_receivable_minor < 0 OR c.written_off_minor < 0
                         OR c.patient_liability_minor::numeric + c.payer_receivable_minor + c.written_off_minor > c.amount_minor
                         OR i.paid_amount_minor::numeric > i.gross_amount_minor::numeric - c.amount_minor + c.patient_liability_minor)) AS needs_review
            FROM scope s
            JOIN invoices i ON (i.facility_id, i.admission_case_id, i.patient_id) = (s.facility_id, s.admission_case_id, s.patient_id)
            LEFT JOIN nhis_claims c ON (c.facility_id, c.invoice_id) = (i.facility_id, i.id)
            WHERE i.status <> 'void'
        ), totals AS (
            SELECT currency,
              COALESCE(sum(CASE WHEN has_claim THEN gross - claim_amount + patient_liability - paid ELSE gross - paid END)
                FILTER (WHERE NOT needs_review), 0)::text AS patient_due,
              COALESCE(sum(insurer_due) FILTER (WHERE NOT needs_review AND has_claim), 0)::text AS insurer_due,
              COALESCE(sum(claim_amount) FILTER (WHERE valid_draft), 0)::text AS draft_claim,
              count(*) FILTER (WHERE needs_review) AS review_count
            FROM evidence GROUP BY currency
        )
        SELECT EXISTS (SELECT 1 FROM scope), totals.currency, totals.patient_due, totals.insurer_due, totals.draft_claim,
               COALESCE(totals.review_count, 0)
        FROM (VALUES (1)) AS root(anchor) LEFT JOIN totals ON true ORDER BY totals.currency
    "#).bind(facility).bind(discharge).bind(target.admission_case_id).bind(target.patient_id).fetch_all(pool).await?;
    if !rows.first().is_some_and(|(current, ..)| *current) {
        return Ok(None);
    }
    let currencies = rows
        .into_iter()
        .filter_map(
            |(
                _,
                currency,
                patient_due_minor,
                insurer_due_minor,
                draft_claim_minor,
                review_required_count,
            )| {
                Some(AdmissionBillingCurrencyBalance {
                    currency: currency?,
                    patient_due_minor: patient_due_minor?,
                    insurer_due_minor: insurer_due_minor?,
                    draft_claim_minor: draft_claim_minor?,
                    review_required_count,
                })
            },
        )
        .collect();
    Ok(Some(AdmissionBillingBalance {
        discharge_case_id: discharge,
        admission_case_id: target.admission_case_id,
        currencies,
    }))
}
