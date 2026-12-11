use chrono::{DateTime, Utc};
use hms_domain::billing::{
    AdmissionBillingBalance, AdmissionBillingCurrencyBalance, AdmissionBillingQueueItem,
};
use sqlx::FromRow;
use uuid::Uuid;

use crate::PgPool;

// Match the exact financial evidence, including cancellations and re-requests.
// Transaction start times cannot order concurrent approvals and refunds.
pub(crate) const BILLING_REVISION: &str = "encode(sha256(convert_to(
    string_agg(invoice_version, ',' ORDER BY invoice_id), 'UTF8')), 'hex')";

// Correlated with the exact discharge and admission. Explicit admission linkage
// wins over the encounter/visit fallback used for older independent invoices.
pub(crate) const DISCHARGE_INVOICES: &str = concat!(
    r#"
    SELECT i.currency, c.payer_receivable_minor AS insurer_due,
           CASE WHEN c.status = 'draft' AND c.patient_id = i.patient_id AND c.currency = i.currency
               AND c.amount_minor BETWEEN 0 AND i.gross_amount_minor THEN c.amount_minor END AS draft_claim,
           o.reason AS exception_reason, o.billing_revision AS approved_revision,
           i.id AS invoice_id,
           jsonb_build_array(discharge_cases.id, discharge_cases.admission_case_id,
               (SELECT max(revision) FROM discharge_cancellation_events
                WHERE facility_id = discharge_cases.facility_id AND discharge_case_id = discharge_cases.id),
               i.id, i.currency, i.status, i.gross_amount_minor, i.paid_amount_minor, extract(epoch FROM i.updated_at),
               c.id, c.patient_id = i.patient_id, c.status, c.currency, c.amount_minor, c.patient_liability_minor,
               c.payer_receivable_minor, c.written_off_minor, extract(epoch FROM c.updated_at))::text AS invoice_version,
    "#,
    include_str!("patient_due.sql"),
    r#" AS patient_due
    FROM invoices i
    LEFT JOIN nhis_claims c ON (c.facility_id, c.invoice_id) = (i.facility_id, i.id)
    LEFT JOIN discharge_blocker_overrides o
      ON o.facility_id = discharge_cases.facility_id AND o.discharge_case_id = discharge_cases.id
     AND o.blocker_type = 'billing_clearance' AND o.overridden_by_user_id IS NOT NULL
    WHERE i.facility_id = discharge_cases.facility_id AND i.patient_id = discharge_cases.patient_id
      AND i.status <> 'void'
      AND (i.admission_case_id = discharge_cases.admission_case_id OR
           (i.admission_case_id IS NULL AND CASE
                WHEN COALESCE(discharge_cases.encounter_id, admission_cases.encounter_id) IS NOT NULL
                THEN i.encounter_id = COALESCE(discharge_cases.encounter_id, admission_cases.encounter_id)
                ELSE i.visit_id = COALESCE(discharge_cases.visit_id, admission_cases.visit_id)
           END))
    "#
);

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
    let query = format!(
        r#"
        SELECT page.* FROM (VALUES ('requested'), ('completed')) AS states(status)
        CROSS JOIN LATERAL (
            SELECT discharge_cases.id AS discharge_case_id, discharge_cases.admission_case_id,
                   p.first_name || ' ' || p.last_name AS patient_display_name, discharge_cases.requested_at
            FROM discharge_cases
            JOIN admission_cases ON (admission_cases.facility_id, admission_cases.id, admission_cases.patient_id)
                                 = (discharge_cases.facility_id, discharge_cases.admission_case_id, discharge_cases.patient_id)
            JOIN patients p ON (p.facility_id, p.id) = (discharge_cases.facility_id, discharge_cases.patient_id)
            WHERE discharge_cases.facility_id = $1 AND discharge_cases.status = states.status
              AND ($2::timestamptz IS NULL OR (discharge_cases.requested_at, discharge_cases.id) < ($2, $3))
              AND EXISTS (
                  SELECT 1 FROM LATERAL ({DISCHARGE_INVOICES}) evidence
                  HAVING bool_or(patient_due IS NULL OR patient_due > 0)
                     AND (max(approved_revision) IS NULL OR max(approved_revision) <> {BILLING_REVISION})
              )
            ORDER BY discharge_cases.requested_at DESC, discharge_cases.id DESC LIMIT $4
        ) page
        ORDER BY page.requested_at DESC, page.discharge_case_id DESC LIMIT $4
        "#
    );
    let rows = sqlx::query_as::<_, QueueRow>(&query)
        .bind(facility)
        .bind(at)
        .bind(id)
        .bind(limit)
        .fetch_all(pool)
        .await?;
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

#[derive(FromRow)]
struct BalanceRow {
    patient_invoice_id: Option<Uuid>,
    revision: Option<String>,
    exception_approved: bool,
    currency: Option<String>,
    patient_due: String,
    insurer_due: String,
    draft_claim: String,
    review_count: i64,
}

pub async fn balances(
    pool: &PgPool,
    facility: Uuid,
    discharge: Uuid,
    target: AdmissionBillingTarget,
) -> anyhow::Result<Option<AdmissionBillingBalance>> {
    // Recheck the exact case in the same snapshot as the invoice and claim rows.
    let query = format!(
        r#"
        WITH evidence AS MATERIALIZED (
            SELECT evidence.*
            FROM discharge_cases
            JOIN admission_cases ON (admission_cases.facility_id, admission_cases.id, admission_cases.patient_id)
                                 = (discharge_cases.facility_id, discharge_cases.admission_case_id, discharge_cases.patient_id)
            LEFT JOIN LATERAL ({DISCHARGE_INVOICES}) evidence ON true
            WHERE discharge_cases.facility_id = $1 AND discharge_cases.id = $2
              AND discharge_cases.admission_case_id = $3 AND discharge_cases.patient_id = $4
              AND discharge_cases.status IN ('requested', 'completed')
        ), review AS (
            SELECT {BILLING_REVISION} AS revision, max(approved_revision) AS approved FROM evidence
        )
        SELECT (SELECT revision FROM review) AS revision,
               (SELECT COALESCE(approved = revision, false) FROM review) AS exception_approved,
               evidence.currency,
               COALESCE(sum(evidence.patient_due), 0)::text AS patient_due,
               COALESCE(sum(evidence.insurer_due) FILTER (WHERE evidence.patient_due IS NOT NULL), 0)::text AS insurer_due,
               COALESCE(sum(evidence.draft_claim), 0)::text AS draft_claim,
               count(evidence.currency) FILTER (WHERE evidence.patient_due IS NULL) AS review_count,
               CASE WHEN count(*) FILTER (WHERE patient_due > 0) = 1 AND count(patient_due) = count(*)
                    THEN (array_agg(invoice_id) FILTER (WHERE patient_due > 0))[1] END AS patient_invoice_id
        FROM evidence
        GROUP BY evidence.currency ORDER BY evidence.currency
        "#
    );
    // A missing scope yields no rows. A valid case without invoices yields one NULL currency.
    let rows = sqlx::query_as::<_, BalanceRow>(&query)
        .bind(facility)
        .bind(discharge)
        .bind(target.admission_case_id)
        .bind(target.patient_id)
        .fetch_all(pool)
        .await?;
    let Some(first) = rows.first() else {
        return Ok(None);
    };
    let billing_revision = first.revision.clone();
    let exception_approved = first.exception_approved;
    let currencies = rows
        .into_iter()
        .filter_map(|row| {
            Some(AdmissionBillingCurrencyBalance {
                patient_invoice_id: row.patient_invoice_id,
                currency: row.currency?,
                patient_due_minor: row.patient_due,
                insurer_due_minor: row.insurer_due,
                draft_claim_minor: row.draft_claim,
                review_required_count: row.review_count,
            })
        })
        .collect();
    Ok(Some(AdmissionBillingBalance {
        discharge_case_id: discharge,
        admission_case_id: target.admission_case_id,
        currencies,
        billing_revision,
        exception_approved,
    }))
}
