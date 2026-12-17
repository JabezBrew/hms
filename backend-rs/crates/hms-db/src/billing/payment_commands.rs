use chrono::{DateTime, Utc};
use hms_domain::billing::{
    PaymentCommandReceipt, PaymentCommandResult, PaymentCommandReviewedInput, PaymentStatus,
};
use hms_domain::deployment::FeatureKey;
use sqlx::{FromRow, PgExecutor, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::assurance::{self, BusinessFactorActor, FactorError};
use crate::{codec, network, PgPool};

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaymentCreateConflict {
    InvalidRequestId,
    RequestConflict,
    DrawerUnavailable,
    CashSessionRequired,
    DrawerCurrencyMismatch,
    InvoiceUnavailable,
    InvoiceVoid,
    BalanceChanged,
    ClaimBusy,
}

impl PaymentCreateConflict {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidRequestId => "invalid_billing_request",
            Self::RequestConflict => "payment_command_conflict",
            Self::DrawerUnavailable => "payment_drawer_unavailable",
            Self::CashSessionRequired => "payment_cash_session_required",
            Self::DrawerCurrencyMismatch => "payment_cash_session_currency_mismatch",
            Self::InvoiceUnavailable => "payment_invoice_unavailable",
            Self::InvoiceVoid => "payment_invoice_void",
            Self::BalanceChanged => "payment_balance_changed",
            Self::ClaimBusy => "payment_claim_busy",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidRequestId => "A valid payment request identifier is required.",
            Self::RequestConflict => "This payment request identifier is already bound.",
            Self::DrawerUnavailable => "The selected open cash session is unavailable.",
            Self::CashSessionRequired => "An open cash session is required for cash payments.",
            Self::DrawerCurrencyMismatch => "The cash session currency does not match the invoice.",
            Self::InvoiceUnavailable => "The invoice is unavailable.",
            Self::InvoiceVoid => "A void invoice cannot receive a new payment.",
            Self::BalanceChanged => "Check the current patient share before collecting payment.",
            Self::ClaimBusy => "The claim is being updated. Review the balance again.",
        }
    }
}

impl std::fmt::Display for PaymentCreateConflict {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message())
    }
}

impl std::error::Error for PaymentCreateConflict {}

#[derive(FromRow)]
struct SavedPaymentCommand {
    client_request_id: Uuid,
    command_actor_user_id: Uuid,
    invoice_id: Uuid,
    amount_minor: i64,
    method: String,
    cash_session_id: Option<Uuid>,
    id: Uuid,
    receipt_number: String,
    currency: String,
    paid_at: DateTime<Utc>,
}

impl SavedPaymentCommand {
    fn into_receipt(self) -> anyhow::Result<PaymentCommandReceipt> {
        Ok(PaymentCommandReceipt {
            actor_user_id: self.command_actor_user_id,
            reviewed_input: PaymentCommandReviewedInput {
                client_request_id: self.client_request_id,
                invoice_id: self.invoice_id,
                method: codec::decode(&self.method)?,
                amount_minor: self.amount_minor,
                cash_session_id: self.cash_session_id,
            },
            result: PaymentCommandResult {
                id: self.id,
                receipt_number: self.receipt_number,
                currency: self.currency,
                // The command receipt records the accepted posting. The live
                // payment status can change through an independent reversal.
                status: PaymentStatus::Recorded,
                paid_at: self.paid_at,
            },
        })
    }
}

pub(super) async fn lock_payment_command(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    client_request_id: Uuid,
) -> anyhow::Result<()> {
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtextextended(
             'billing.payment.command:' || $1::uuid::text || ':' || $2::uuid::text, 0))",
    )
    .bind(facility_id)
    .bind(client_request_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(super) async fn retain_payment_authority(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
    facility_id: Uuid,
    user_id: Uuid,
) -> anyhow::Result<()> {
    let identity = &mut actor.identity;
    if identity.facility_id != facility_id || identity.user_id != user_id {
        return Err(FactorError::AuthorizationExpired.into());
    }
    assurance::require_read_session_tx(tx, identity).await?;
    network::require_publication_tx(tx, facility_id, actor.resolved_network_policy_version).await?;
    assurance::require_current_feature_tx(tx, identity, FeatureKey::Billing).await?;

    // Honor the same direct, facility assignment, and delegation grants as
    // the request context. Compute their cutoff from the live database clock.
    let (allowed, permission_deadline): (bool, Option<DateTime<Utc>>) = sqlx::query_as(
        r#"
        WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at),
        grants AS (
            SELECT permission_code, 'infinity'::timestamptz AS ends_at
            FROM user_permissions WHERE user_id=$2
            UNION ALL
            SELECT permission_code, COALESCE(ends_at, 'infinity'::timestamptz)
            FROM permission_assignments CROSS JOIN point
            WHERE facility_id=$1 AND grantee_user_id=$2 AND scope_type='facility' AND scope_id IS NULL
              AND status='active' AND starts_at<=point.at AND (ends_at IS NULL OR ends_at>point.at)
            UNION ALL
            SELECT permission_code, COALESCE(ends_at, 'infinity'::timestamptz)
            FROM delegations CROSS JOIN point
            WHERE facility_id=$1 AND delegate_user_id=$2 AND status='active'
              AND starts_at<=point.at AND (ends_at IS NULL OR ends_at>point.at)
        ), required AS (
            SELECT max(ends_at) AS ends_at FROM grants
            WHERE permission_code IN ('billing.manage', 'patient.demographics.view')
            GROUP BY permission_code
        )
        SELECT count(*)=2 AND EXISTS (
            SELECT 1 FROM effective_user_patient_visibility WHERE user_id=$2 AND visibility='demographics'
        ), NULLIF(min(ends_at), 'infinity'::timestamptz)
        FROM required
        "#,
    )
    .bind(facility_id)
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(FactorError::AuthorizationExpired.into());
    }
    if let Some(deadline) = permission_deadline {
        identity.valid_until = identity.valid_until.min(deadline);
    }
    payment_deadline(tx, actor).await
}

pub(super) async fn payment_deadline(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
) -> anyhow::Result<()> {
    assurance::check_session_deadline_tx(tx, actor.identity.valid_until).await
}

pub(super) async fn lock_payment_invoice_scope(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    invoice_id: Uuid,
) -> anyhow::Result<bool> {
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT i.id FROM invoices i JOIN patients p
         ON p.id=i.patient_id AND p.facility_id=i.facility_id
         WHERE i.facility_id=$1 AND i.id=$2 FOR SHARE OF i",
    )
    .bind(facility_id)
    .bind(invoice_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(found.is_some())
}

pub(super) async fn saved_payment_command<'a>(
    executor: impl PgExecutor<'a>,
    facility_id: Uuid,
    client_request_id: Uuid,
    invoice_id: Option<Uuid>,
    actor_user_id: Option<Uuid>,
) -> anyhow::Result<Option<PaymentCommandReceipt>> {
    sqlx::query_as::<_, SavedPaymentCommand>(
        "SELECT client_request_id, command_actor_user_id, invoice_id, amount_minor, method,
                cash_session_id, id, receipt_number, currency, paid_at
         FROM payments
         WHERE facility_id=$1 AND client_request_id=$2
           AND ($3::uuid IS NULL OR invoice_id=$3)
           AND ($4::uuid IS NULL OR command_actor_user_id=$4)",
    )
    .bind(facility_id)
    .bind(client_request_id)
    .bind(invoice_id)
    .bind(actor_user_id)
    .fetch_optional(executor)
    .await?
    .map(SavedPaymentCommand::into_receipt)
    .transpose()
}

pub async fn get_payment_command(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    invoice_id: Uuid,
    client_request_id: Uuid,
) -> anyhow::Result<Option<PaymentCommandReceipt>> {
    let facility_id = actor.identity.facility_id;
    let actor_user_id = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    retain_payment_authority(&mut tx, &mut actor, facility_id, actor_user_id).await?;
    let found = lock_payment_invoice_scope(&mut tx, facility_id, invoice_id).await?;
    payment_deadline(&mut tx, &actor).await?;
    if !found {
        return Err(PaymentCreateConflict::InvoiceUnavailable.into());
    }
    let result = saved_payment_command(
        &mut *tx,
        facility_id,
        client_request_id,
        Some(invoice_id),
        Some(actor_user_id),
    )
    .await?;
    payment_deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}
