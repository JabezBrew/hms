use chrono::{DateTime, Duration, Utc};
use hms_domain::deployment::{DeploymentProfile, FeatureKey, PermissionCode};
use hms_domain::inventory::{
    ApproveControlledStockReconciliation, ControlledStockReconciliationBasis,
    ControlledStockReconciliationReceipt, ControlledStockReconciliationReview,
    PrepareControlledStockReconciliation,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{types::Json, FromRow, Postgres, Transaction};
use uuid::Uuid;

use super::{controlled_context_by_id, lock_controlled_location, lock_controlled_users, PgPool};
use crate::auth::assurance::{
    check_privileged_deadline_tx, require_family_business_tx, BusinessFactorActor, FactorError,
    PrivilegedDeadline,
};
use crate::auth::WebAuthnActor;

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReconciliationError {
    NotFound,
    InvalidInput,
    StaleBasis,
    NoRecordedBatchBasis,
    InvalidRegisterHistory,
    InvalidWitness,
    ReviewExpired,
    ReviewConflict,
}

impl std::fmt::Display for ReconciliationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Controlled-stock reconciliation could not be confirmed.")
    }
}

impl std::error::Error for ReconciliationError {}

/// Internal retention only. Access tokens and WebAuthn credential contents are
/// never recorded in the business review or response.
#[derive(Serialize, Deserialize)]
struct RetainedAuthority {
    session_id: Uuid,
    session_version: i64,
    permission_version: i64,
    active_profile: DeploymentProfile,
    valid_until: DateTime<Utc>,
    network_policy_version: i64,
}

impl RetainedAuthority {
    fn from(actor: &BusinessFactorActor, deadline: PrivilegedDeadline) -> Self {
        Self {
            session_id: actor.identity.session_id,
            session_version: actor.identity.session_version,
            permission_version: actor.identity.permission_version,
            active_profile: actor.identity.active_profile,
            valid_until: deadline.expires_at(),
            network_policy_version: actor.resolved_network_policy_version,
        }
    }

    fn as_actor(&self, facility: Uuid, user: Uuid, request_id: String) -> BusinessFactorActor {
        BusinessFactorActor {
            identity: WebAuthnActor {
                facility_id: facility,
                user_id: user,
                session_id: self.session_id,
                session_version: self.session_version,
                permission_version: self.permission_version,
                active_profile: self.active_profile,
                valid_until: self.valid_until,
                request_id,
            },
            resolved_network_policy_version: self.network_policy_version,
        }
    }
}

#[derive(FromRow)]
struct ReviewRow {
    prepared_by_user_id: Uuid,
    witness_user_id: Uuid,
    reviewed_input: Json<PrepareControlledStockReconciliation>,
    intent_digest: Vec<u8>,
    prepared_authority: Json<RetainedAuthority>,
    prepared_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

impl ReviewRow {
    fn view(self, receipt: Option<ReceiptRow>) -> ControlledStockReconciliationReview {
        ControlledStockReconciliationReview {
            input: self.reviewed_input.0,
            intent_digest: digest_hex(&self.intent_digest),
            prepared_by_user_id: self.prepared_by_user_id,
            prepared_at: self.prepared_at,
            expires_at: self.expires_at,
            receipt: receipt.map(Into::into),
        }
    }
}

#[derive(FromRow)]
struct ReceiptRow {
    entry_id: Uuid,
    witness_user_id: Uuid,
    witness_verified_at: DateTime<Utc>,
    approved_at: DateTime<Utc>,
    quantity_delta: i64,
    balance_after: i64,
}

impl From<ReceiptRow> for ControlledStockReconciliationReceipt {
    fn from(row: ReceiptRow) -> Self {
        Self {
            entry_id: row.entry_id,
            witness_user_id: row.witness_user_id,
            witness_verified_at: row.witness_verified_at,
            approved_at: row.approved_at,
            quantity_delta: row.quantity_delta,
            balance_after: row.balance_after,
        }
    }
}

#[derive(FromRow)]
struct BasisRow {
    latest_entry_id: Uuid,
    latest_entry_at: DateTime<Utc>,
    item_name: String,
    location_name: String,
    unit: String,
    register_balance: i64,
    computed_balance: i64,
    recorded_stock: i64,
    batch_count: i64,
    nonnegative_batches: bool,
}

fn digest_hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn input_digest(input: &PrepareControlledStockReconciliation) -> anyhow::Result<Vec<u8>> {
    let mut digest = Sha256::new();
    digest.update(b"hms.controlled-stock.reconciliation.v1:");
    digest.update(serde_json::to_vec(input)?);
    Ok(digest.finalize().to_vec())
}

async fn authority(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
) -> anyhow::Result<PrivilegedDeadline> {
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    require_family_business_tx(
        tx,
        actor,
        facility,
        user,
        PermissionCode::ControlledSubstanceManage,
        FeatureKey::Inventory,
    )
    .await
}

async fn database_now(tx: &mut Tx<'_>) -> anyhow::Result<DateTime<Utc>> {
    Ok(sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut **tx)
        .await?)
}

/// The item lock serializes every controlled movement and physical writer.
/// No stock batches are created, consumed, or assigned a lot by reconciliation.
async fn current_basis(
    tx: &mut Tx<'_>,
    facility: Uuid,
    entry_id: Uuid,
) -> anyhow::Result<ControlledStockReconciliationBasis> {
    let context = controlled_context_by_id(&mut **tx, facility, entry_id)
        .await?
        .ok_or(ReconciliationError::NotFound)?;
    let item: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM inventory_items
         WHERE facility_id = $1 AND id = $2 AND is_active
           AND (controlled OR item_type = 'controlled_substance')
         FOR UPDATE",
    )
    .bind(facility)
    .bind(context.item_id)
    .fetch_optional(&mut **tx)
    .await?;
    item.ok_or(ReconciliationError::NotFound)?;
    lock_controlled_location(tx, facility, context.location_id).await?;
    let row = sqlx::query_as::<_, BasisRow>(
        "SELECT latest.id AS latest_entry_id, latest.created_at AS latest_entry_at, item.name AS item_name,
                loc.name AS location_name, item.unit, latest.balance_after AS register_balance,
                ledger.computed_balance, stock.recorded_stock, stock.batch_count,
                stock.nonnegative_batches
         FROM inventory_items item
         JOIN storage_locations loc ON loc.id = $3 AND loc.facility_id = item.facility_id
         CROSS JOIN LATERAL (
             SELECT id, created_at, balance_after FROM controlled_substance_register
             WHERE facility_id = $1 AND item_id = $2 AND location_id = $3
             ORDER BY created_at DESC, id DESC LIMIT 1
         ) latest
         CROSS JOIN LATERAL (
             SELECT SUM(quantity_delta)::bigint AS computed_balance
             FROM controlled_substance_register
             WHERE facility_id = $1 AND item_id = $2 AND location_id = $3
         ) ledger
         CROSS JOIN LATERAL (
             SELECT COALESCE(SUM(quantity_on_hand), 0)::bigint AS recorded_stock,
                    COUNT(*) AS batch_count, COALESCE(BOOL_AND(quantity_on_hand >= 0), false) AS nonnegative_batches
             FROM stock_batches
             WHERE facility_id = $1 AND item_id = $2 AND location_id = $3
         ) stock
         WHERE item.facility_id = $1 AND item.id = $2",
    )
    .bind(facility)
    .bind(context.item_id)
    .bind(context.location_id)
    .fetch_one(&mut **tx)
    .await?;
    if !row.nonnegative_batches {
        return Err(ReconciliationError::NoRecordedBatchBasis.into());
    }
    if row.register_balance < 0 || row.register_balance != row.computed_balance {
        return Err(ReconciliationError::InvalidRegisterHistory.into());
    }
    Ok(ControlledStockReconciliationBasis {
        latest_entry_id: row.latest_entry_id,
        latest_entry_at: row.latest_entry_at,
        item_id: context.item_id,
        item_name: row.item_name,
        location_id: context.location_id,
        location_name: row.location_name,
        unit: row.unit,
        register_balance: row.register_balance,
        recorded_stock: row.recorded_stock,
        batch_count: row.batch_count,
    })
}

pub async fn basis(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    entry_id: Uuid,
) -> anyhow::Result<ControlledStockReconciliationBasis> {
    let mut tx = pool.begin().await?;
    let end = authority(&mut tx, &mut actor).await?;
    let basis = current_basis(&mut tx, actor.identity.facility_id, entry_id).await?;
    check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(basis)
}

async fn load_review(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<ReviewRow>> {
    Ok(sqlx::query_as(
        "SELECT prepared_by_user_id, witness_user_id, reviewed_input, intent_digest,
                prepared_authority, prepared_at, expires_at
         FROM controlled_stock_reconciliation_reviews WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn load_receipt(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<ReceiptRow>> {
    Ok(sqlx::query_as(
        "SELECT entry_id, witness_user_id, witness_verified_at, approved_at,
                quantity_delta, balance_after
         FROM controlled_stock_reconciliation_receipts WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?)
}

pub async fn prepare(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    input: PrepareControlledStockReconciliation,
) -> anyhow::Result<ControlledStockReconciliationReview> {
    let user = actor.identity.user_id;
    let facility = actor.identity.facility_id;
    let id = input.client_request_id;
    if id.is_nil() || input.counted_quantity < 0 || input.witness_user_id == user {
        return Err(ReconciliationError::InvalidInput.into());
    }
    let mut tx = pool.begin().await?;
    lock_controlled_users(&mut tx, facility, user, Some(input.witness_user_id)).await?;
    let end = authority(&mut tx, &mut actor).await?;
    let digest = input_digest(&input)?;
    if let Some(review) = load_review(&mut tx, facility, id).await? {
        if review.prepared_by_user_id != user || review.intent_digest != digest {
            return Err(ReconciliationError::ReviewConflict.into());
        }
        let receipt = load_receipt(&mut tx, facility, id).await?;
        check_privileged_deadline_tx(&mut tx, end).await?;
        tx.commit().await?;
        return Ok(review.view(receipt));
    }
    let witness_allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM effective_user_permissions
                       WHERE user_id = $1 AND permission_code = 'controlled_substance.manage')",
    )
    .bind(input.witness_user_id)
    .fetch_one(&mut *tx)
    .await?;
    if !witness_allowed {
        return Err(ReconciliationError::InvalidWitness.into());
    }

    let basis = current_basis(&mut tx, facility, input.basis.latest_entry_id).await?;
    if basis != input.basis {
        return Err(ReconciliationError::StaleBasis.into());
    }
    if basis.register_balance == basis.recorded_stock
        || input.counted_quantity != basis.recorded_stock
    {
        return Err(ReconciliationError::InvalidInput.into());
    }
    let at = database_now(&mut tx).await?;
    let expires = end.expires_at().min(at + Duration::minutes(10));
    if at >= expires {
        return Err(ReconciliationError::ReviewExpired.into());
    }
    let review = ReviewRow {
        prepared_by_user_id: user,
        witness_user_id: input.witness_user_id,
        reviewed_input: Json(input),
        intent_digest: digest,
        prepared_authority: Json(RetainedAuthority::from(&actor, end)),
        prepared_at: at,
        expires_at: expires,
    };
    let result = sqlx::query(
        "INSERT INTO controlled_stock_reconciliation_reviews
            (facility_id, id, prepared_by_user_id, witness_user_id, original_entry_id,
             reviewed_input, intent_digest, prepared_authority, prepared_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (facility_id, id) DO NOTHING",
    )
    .bind(facility)
    .bind(id)
    .bind(user)
    .bind(review.witness_user_id)
    .bind(basis.latest_entry_id)
    .bind(&review.reviewed_input)
    .bind(&review.intent_digest)
    .bind(&review.prepared_authority)
    .bind(at)
    .bind(expires)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(ReconciliationError::ReviewConflict.into());
    }
    audit(
        &mut tx,
        &actor,
        id,
        "controlled_stock.reconciliation.prepared",
        json!({}),
    )
    .await?;
    check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(review.view(None))
}

pub async fn review(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<ControlledStockReconciliationReview> {
    let mut tx = pool.begin().await?;
    let end = authority(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let row = load_review(&mut tx, facility, id)
        .await?
        .filter(|row| {
            [row.prepared_by_user_id, row.witness_user_id].contains(&actor.identity.user_id)
        })
        .ok_or(ReconciliationError::NotFound)?;
    let receipt = load_receipt(&mut tx, facility, id).await?;
    check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(row.view(receipt))
}

pub async fn approve(
    pool: &PgPool,
    mut witness: BusinessFactorActor,
    id: Uuid,
    approval: ApproveControlledStockReconciliation,
) -> anyhow::Result<ControlledStockReconciliationReview> {
    let facility = witness.identity.facility_id;
    let user = witness.identity.user_id;
    let mut tx = pool.begin().await?;
    // The immutable review can identify both users before we acquire their
    // sorted locks. Those locks serialize every approval of this review.
    let row = load_review(&mut tx, facility, id)
        .await?
        .filter(|row| row.witness_user_id == user)
        .ok_or(ReconciliationError::NotFound)?;
    lock_controlled_users(&mut tx, facility, row.prepared_by_user_id, Some(user)).await?;
    let witness_end = authority(&mut tx, &mut witness).await?;
    let reviewed = &row.reviewed_input.0;
    if approval.client_request_id != id
        || approval.intent_digest != digest_hex(&row.intent_digest)
        || approval.witnessed_count != reviewed.counted_quantity
    {
        return Err(ReconciliationError::ReviewConflict.into());
    }
    if let Some(saved) = load_receipt(&mut tx, facility, id).await? {
        check_privileged_deadline_tx(&mut tx, witness_end).await?;
        tx.commit().await?;
        return Ok(row.view(Some(saved)));
    }
    let passkey = witness_end.factor_verified_at();
    let witness_verified_at = passkey.unwrap_or(witness_end.password_verified_at);
    if witness_verified_at <= row.prepared_at {
        return Err(if passkey.is_some() {
            FactorError::FactorRequired
        } else {
            FactorError::PasswordConfirmationRequired
        }
        .into());
    }
    if database_now(&mut tx).await? >= row.expires_at {
        return Err(ReconciliationError::ReviewExpired.into());
    }
    let mut initiator = row.prepared_authority.0.as_actor(
        facility,
        row.prepared_by_user_id,
        witness.identity.request_id.clone(),
    );
    let initiator_end = authority(&mut tx, &mut initiator).await?;
    let basis = current_basis(&mut tx, facility, reviewed.basis.latest_entry_id).await?;
    if basis != reviewed.basis {
        return Err(ReconciliationError::StaleBasis.into());
    }
    let at = database_now(&mut tx).await?;
    if at >= row.expires_at {
        return Err(ReconciliationError::ReviewExpired.into());
    }
    if at <= basis.latest_entry_at {
        return Err(ReconciliationError::InvalidRegisterHistory.into());
    }

    let saved = ReceiptRow {
        entry_id: Uuid::new_v4(),
        witness_user_id: user,
        witness_verified_at,
        approved_at: at,
        quantity_delta: basis.recorded_stock - basis.register_balance,
        balance_after: basis.recorded_stock,
    };
    sqlx::query(
        "INSERT INTO controlled_substance_register (
            id, facility_id, item_id, location_id, movement_type, quantity_delta,
            balance_after, witness_user_id, created_by_user_id, created_at
         ) VALUES ($1, $2, $3, $4, 'reconciliation', $5, $6, $7, $8, $9)",
    )
    .bind(saved.entry_id)
    .bind(facility)
    .bind(basis.item_id)
    .bind(basis.location_id)
    .bind(saved.quantity_delta)
    .bind(saved.balance_after)
    .bind(user)
    .bind(row.prepared_by_user_id)
    .bind(at)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO controlled_stock_reconciliation_receipts (
            facility_id, id, entry_id, witness_user_id, witness_verified_at,
            approved_at, quantity_delta, balance_after
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(facility)
    .bind(id)
    .bind(saved.entry_id)
    .bind(user)
    .bind(saved.witness_verified_at)
    .bind(at)
    .bind(saved.quantity_delta)
    .bind(saved.balance_after)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &witness,
        id,
        "controlled_stock.reconciliation.approved",
        json!({ "entry_id": saved.entry_id, "quantity_delta": saved.quantity_delta,
            "witness_method": if passkey.is_some() { "passkey" } else { "password" } }),
    )
    .await?;
    check_privileged_deadline_tx(&mut tx, initiator_end).await?;
    check_privileged_deadline_tx(&mut tx, witness_end).await?;
    if database_now(&mut tx).await? >= row.expires_at {
        return Err(ReconciliationError::ReviewExpired.into());
    }
    tx.commit().await?;
    Ok(row.view(Some(saved)))
}

async fn audit(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    id: Uuid,
    event: &str,
    metadata: serde_json::Value,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO audit_events (id, facility_id, actor_user_id, request_id, event_type,
                                   resource_type, resource_id, metadata)
         VALUES ($1, $2, $3, $4, $5, 'controlled_stock_reconciliation', $6, $7)",
    )
    .bind(Uuid::new_v4())
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(&actor.identity.request_id)
    .bind(event)
    .bind(id)
    .bind(metadata)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
