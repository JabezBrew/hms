use chrono::{DateTime, Utc};
use hms_domain::billing::{
    CashMovement, CashMovementDirection, CashMovementKind, CashMovementReceipt,
    RecordCashMovementRequest,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sqlx::{FromRow, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

use super::{apply_cursor, fetch_cash_session_by_id, BillingCursor};
use crate::auth::assurance::{self, BusinessFactorActor, FactorError};
use crate::{codec, PgPool};

#[derive(Debug)]
pub enum CashMovementError {
    NotFound,
    NotOwner,
    Closed,
    InvalidInput,
    CurrencyChanged,
    InsufficientCash,
    RequestConflict,
}

impl std::fmt::Display for CashMovementError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NotFound => "cash session or movement not found",
            Self::NotOwner => "cash movement requires the session opener",
            Self::Closed => "cash session is closed",
            Self::InvalidInput => "invalid cash movement",
            Self::CurrencyChanged => "cash session currency changed",
            Self::InsufficientCash => "cash movement exceeds available cash",
            Self::RequestConflict => "cash movement request was already used",
        })
    }
}
impl std::error::Error for CashMovementError {}

type Tx<'a> = Transaction<'a, Postgres>;

const COLUMNS: &str =
    "id, cash_session_id, recorded_by_user_id, client_request_id, movement_type, direction,
     amount_minor, currency, reference, notes, recorded_at";

#[derive(FromRow)]
struct MovementRow {
    id: Uuid,
    cash_session_id: Uuid,
    recorded_by_user_id: Uuid,
    client_request_id: Uuid,
    movement_type: String,
    direction: String,
    amount_minor: i64,
    currency: String,
    reference: Option<String>,
    notes: Option<String>,
    recorded_at: DateTime<Utc>,
}

impl MovementRow {
    fn movement(&self) -> anyhow::Result<CashMovement> {
        Ok(CashMovement {
            id: self.id,
            cash_session_id: self.cash_session_id,
            recorded_by_user_id: self.recorded_by_user_id,
            movement_type: codec::decode(&self.movement_type)?,
            direction: codec::decode(&self.direction)?,
            amount_minor: self.amount_minor,
            currency: self.currency.clone(),
            reference: self.reference.clone(),
            notes: self.notes.clone(),
            recorded_at: self.recorded_at,
        })
    }

    fn receipt(self) -> anyhow::Result<CashMovementReceipt> {
        let result = self.movement()?;
        Ok(CashMovementReceipt {
            client_request_id: self.client_request_id,
            recorded_by_user_id: self.recorded_by_user_id,
            reviewed_input: RecordCashMovementRequest {
                client_request_id: self.client_request_id,
                movement_type: result.movement_type,
                direction: result.direction,
                amount_minor: self.amount_minor,
                currency: self.currency,
                reference: self.reference,
                notes: self.notes,
            },
            result,
        })
    }
}

async fn authorize(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
    permission: PermissionCode,
) -> anyhow::Result<()> {
    assurance::require_read_session_tx(tx, &mut actor.identity).await?;
    assurance::require_current_feature_tx(tx, &actor.identity, FeatureKey::Billing).await?;
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM effective_user_permissions WHERE user_id = $1 AND permission_code = $2
        ) AND EXISTS (
            SELECT 1 FROM effective_user_permissions
            WHERE user_id = $1 AND permission_code = 'patient.demographics.view'
        ) AND EXISTS (
            SELECT 1 FROM effective_user_patient_visibility WHERE user_id = $1 AND visibility = 'demographics'
        )",
    )
    .bind(actor.identity.user_id)
    .bind(codec::encode(permission)?)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(FactorError::AuthorizationExpired.into());
    }
    crate::network::require_publication_tx(
        tx,
        actor.identity.facility_id,
        actor.resolved_network_policy_version,
    )
    .await
}

async fn find_request(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    request_id: Uuid,
) -> anyhow::Result<Option<MovementRow>> {
    let query = format!(
        "SELECT {COLUMNS} FROM cash_session_movements
         WHERE facility_id = $1 AND recorded_by_user_id = $2 AND client_request_id = $3"
    );
    Ok(sqlx::query_as(&query)
        .bind(actor.identity.facility_id)
        .bind(actor.identity.user_id)
        .bind(request_id)
        .fetch_optional(&mut **tx)
        .await?)
}

pub async fn list(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    session_id: Uuid,
    cursor: Option<BillingCursor>,
    limit: i64,
) -> anyhow::Result<Vec<CashMovement>> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, PermissionCode::BillingView).await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM cash_sessions WHERE facility_id = $1 AND id = $2)",
    )
    .bind(actor.identity.facility_id)
    .bind(session_id)
    .fetch_one(&mut *tx)
    .await?;
    if !exists {
        return Err(CashMovementError::NotFound.into());
    }
    let mut query = QueryBuilder::new(format!(
        "SELECT {COLUMNS} FROM cash_session_movements WHERE facility_id = "
    ));
    query.push_bind(actor.identity.facility_id);
    query.push(" AND cash_session_id = ");
    query.push_bind(session_id);
    apply_cursor(&mut query, "recorded_at", "id", cursor);
    query.push(" ORDER BY recorded_at DESC, id DESC LIMIT ");
    query.push_bind(limit);
    let result = query
        .build_query_as::<MovementRow>()
        .fetch_all(&mut *tx)
        .await?
        .iter()
        .map(MovementRow::movement)
        .collect::<anyhow::Result<_>>()?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn own_receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    session_id: Uuid,
    request_id: Uuid,
) -> anyhow::Result<CashMovementReceipt> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, PermissionCode::BillingManage).await?;
    let receipt = find_request(&mut tx, &actor, request_id)
        .await?
        .filter(|row| row.cash_session_id == session_id)
        .ok_or(CashMovementError::NotFound)?
        .receipt()?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(receipt)
}

fn validate(request: &RecordCashMovementRequest) -> Result<i64, CashMovementError> {
    let optional_text = |value: Option<&str>, limit| {
        value.is_none_or(|text| {
            !text.is_empty()
                && text == text.trim()
                && text.len() <= limit
                && !text
                    .chars()
                    .any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
        })
    };
    let correct_direction = match request.movement_type {
        CashMovementKind::FloatIn => request.direction == CashMovementDirection::In,
        CashMovementKind::FloatOut | CashMovementKind::CashDrop | CashMovementKind::Expense => {
            request.direction == CashMovementDirection::Out
        }
        CashMovementKind::Adjustment => true,
    };
    if request.client_request_id.is_nil()
        || !(1..=9_999_999_999).contains(&request.amount_minor)
        || !correct_direction
        || request.currency.len() != 3
        || !request
            .currency
            .bytes()
            .all(|byte| byte.is_ascii_uppercase())
        || !optional_text(request.reference.as_deref(), 100)
        || !optional_text(request.notes.as_deref(), 1000)
    {
        return Err(CashMovementError::InvalidInput);
    }
    Ok(match request.direction {
        CashMovementDirection::In => request.amount_minor,
        CashMovementDirection::Out => -request.amount_minor,
    })
}

pub async fn record(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    session_id: Uuid,
    request: RecordCashMovementRequest,
) -> anyhow::Result<CashMovementReceipt> {
    let signed = validate(&request)?;
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, PermissionCode::BillingManage).await?;
    let facility_id = actor.identity.facility_id;
    let user_id = actor.identity.user_id;
    let (opener, status, currency): (Uuid, String, String) = sqlx::query_as(
        "SELECT opened_by_user_id, status, currency
         FROM cash_sessions WHERE facility_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(facility_id)
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(CashMovementError::NotFound)?;
    if opener != user_id {
        return Err(CashMovementError::NotOwner.into());
    }
    if let Some(existing) = find_request(&mut tx, &actor, request.client_request_id).await? {
        let receipt = existing.receipt()?;
        if receipt.result.cash_session_id != session_id || receipt.reviewed_input != request {
            return Err(CashMovementError::RequestConflict.into());
        }
        assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
        tx.commit().await?;
        return Ok(receipt);
    }
    if status != "open" {
        return Err(CashMovementError::Closed.into());
    }
    if currency != request.currency {
        return Err(CashMovementError::CurrencyChanged.into());
    }
    let current = fetch_cash_session_by_id(&mut *tx, facility_id, session_id)
        .await?
        .ok_or(CashMovementError::NotFound)?;
    if current
        .expected_cash_minor
        .checked_add(signed)
        .is_none_or(|value| value < 0)
    {
        return Err(CashMovementError::InsufficientCash.into());
    }
    let statement = format!(
        "INSERT INTO cash_session_movements (
             id, facility_id, cash_session_id, recorded_by_user_id, client_request_id,
             movement_type, direction, amount_minor, currency, reference, notes
         ) VALUES (gen_random_uuid(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (facility_id, recorded_by_user_id, client_request_id) DO NOTHING
         RETURNING {COLUMNS}"
    );
    let row: MovementRow = sqlx::query_as(&statement)
        .bind(facility_id)
        .bind(session_id)
        .bind(user_id)
        .bind(request.client_request_id)
        .bind(codec::encode(request.movement_type)?)
        .bind(codec::encode(request.direction)?)
        .bind(request.amount_minor)
        .bind(&request.currency)
        .bind(&request.reference)
        .bind(&request.notes)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(CashMovementError::RequestConflict)?;
    sqlx::query(
        "INSERT INTO audit_events
         (id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata)
         VALUES (gen_random_uuid(), $1, $2, $3, 'billing.cash_movement.recorded',
                 'cash_movement', $4, '{}'::jsonb)",
    )
    .bind(facility_id)
    .bind(user_id)
    .bind(&actor.identity.request_id)
    .bind(row.id)
    .execute(&mut *tx)
    .await?;
    let receipt = row.receipt()?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(receipt)
}
