//! Facility-scoped custody for reviewed, single-item stock transfer requests.
use super::items::{authority, InventoryItemActor};
use crate::{clinical::stock_basis::check_authorization, codec, PgPool};
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::inventory::{
    StockTransferAction, StockTransferCommandReceipt, StockTransferCommandRequest, TransferStatus,
};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

pub mod exceptions;

const MAX_ALLOCATIONS: usize = 500;
type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransferCommandError {
    Invalid,
    Busy,
    RequestConflict,
    StatusConflict,
    ReviewRequired,
    ReferencesUnavailable,
    UnitChanged,
    InsufficientStock,
    TooFragmented,
    IncompleteEvidence,
    ExpiredInTransit,
    IndependentReturnReviewRequired,
    ReturnExpiryUnverified,
}

impl TransferCommandError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid_stock_transfer_command",
            Self::Busy => "stock_transfer_busy",
            Self::RequestConflict => "stock_transfer_request_conflict",
            Self::StatusConflict => "stock_transfer_status_conflict",
            Self::ReviewRequired => "stock_transfer_review_required",
            Self::ReferencesUnavailable => "stock_transfer_references_unavailable",
            Self::UnitChanged => "stock_transfer_unit_changed",
            Self::InsufficientStock => "stock_transfer_insufficient_stock",
            Self::TooFragmented => "stock_transfer_too_fragmented",
            Self::IncompleteEvidence => "stock_transfer_incomplete_evidence",
            Self::ExpiredInTransit => "stock_transfer_expired_in_transit",
            Self::IndependentReturnReviewRequired => {
                "stock_transfer_independent_return_review_required"
            }
            Self::ReturnExpiryUnverified => "stock_transfer_return_expiry_unverified",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Invalid => "Provide a valid transfer command and request reference.",
            Self::Busy => "The transfer or its stock is in use. Refresh before trying again.",
            Self::RequestConflict => "This request reference belongs to a different command.",
            Self::StatusConflict => "The transfer status changed. Review the current transfer.",
            Self::ReviewRequired => "This transfer does not have a valid reviewed stock quantity and unit.",
            Self::ReferencesUnavailable => "This transfer requires active local locations and an active ordinary stock item.",
            Self::UnitChanged => "The current item's unit differs from the reviewed transfer unit.",
            Self::InsufficientStock => "The source does not have enough unexpired stock for the full transfer.",
            Self::TooFragmented => "This transfer requires more than 500 source lots.",
            Self::IncompleteEvidence => "The transfer is missing complete custody evidence and requires inventory review.",
            Self::IndependentReturnReviewRequired => "A different inventory manager must independently verify the exact isolated lot and count at the source.",
            Self::ReturnExpiryUnverified => "The original lot has no verified current expiry. Keep it isolated.",
            Self::ExpiredInTransit => "A lot expired in transit. Keep the stock out of available inventory and arrange inventory review.",
        }
    }
}

impl std::fmt::Display for TransferCommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}
impl std::error::Error for TransferCommandError {}

fn lock_error(error: sqlx::Error) -> anyhow::Error {
    if matches!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("55P03" | "40P01")
    ) {
        TransferCommandError::Busy.into()
    } else {
        error.into()
    }
}

#[derive(FromRow)]
struct RequestRow {
    item_id: Uuid,
    from_location_id: Uuid,
    to_location_id: Uuid,
    quantity: i64,
    requested_unit: Option<String>,
    status: String,
}

impl RequestRow {
    fn reviewed_unit(&self) -> anyhow::Result<&str> {
        if self.from_location_id == self.to_location_id
            || !(1..=9_007_199_254_740_991).contains(&self.quantity)
        {
            return Err(TransferCommandError::ReviewRequired.into());
        }
        self.requested_unit
            .as_deref()
            .filter(|unit| !unit.trim().is_empty())
            .ok_or_else(|| TransferCommandError::ReviewRequired.into())
    }
}

#[derive(FromRow)]
struct CommandRow {
    transfer_id: Uuid,
    actor_user_id: Uuid,
    action: String,
    expected_status: String,
    status: String,
    recorded_at: DateTime<Utc>,
}

impl CommandRow {
    fn receipt(self, client_request_id: Uuid) -> anyhow::Result<StockTransferCommandReceipt> {
        Ok(StockTransferCommandReceipt {
            client_request_id,
            transfer_id: self.transfer_id,
            action: codec::decode(&self.action)?,
            expected_status: codec::decode(&self.expected_status)?,
            status: codec::decode(&self.status)?,
            recorded_at: self.recorded_at,
        })
    }
}

fn next_status(
    action: StockTransferAction,
    status: TransferStatus,
) -> Result<TransferStatus, TransferCommandError> {
    use StockTransferAction::*;
    use TransferStatus::*;
    match (action, status) {
        (Approve, Requested) => Ok(Approved),
        (Dispatch, Approved) => Ok(InTransit),
        (Receive, InTransit) => Ok(Completed),
        (Cancel, Requested | Approved) => Ok(Cancelled),
        _ => Err(TransferCommandError::StatusConflict),
    }
}

async fn find_receipt(
    tx: &mut Tx<'_>,
    facility: Uuid,
    key: Uuid,
    actor: Option<Uuid>,
) -> anyhow::Result<Option<CommandRow>> {
    Ok(sqlx::query_as(
        "SELECT transfer_id, actor_user_id, action, expected_status, status, recorded_at
         FROM stock_transfer_commands WHERE facility_id=$1 AND client_request_id=$2
         AND ($3::uuid IS NULL OR actor_user_id=$3)",
    )
    .bind(facility)
    .bind(key)
    .bind(actor)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn reserve_request_key(tx: &mut Tx<'_>, facility: Uuid, key: Uuid) -> anyhow::Result<()> {
    let gate: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(
            ('x'||substr(encode(sha256(convert_to('hms.stock-transfer.command.v1','UTF8')
                ||uuid_send($1)||uuid_send($2)),'hex'),1,16))::bit(64)::bigint)",
    )
    .bind(facility)
    .bind(key)
    .fetch_one(&mut **tx)
    .await?;
    if !gate {
        return Err(TransferCommandError::Busy.into());
    }
    Ok(())
}

pub async fn get_transfer_command(
    pool: &PgPool,
    mut actor: InventoryItemActor,
    client_request_id: Uuid,
) -> anyhow::Result<Option<StockTransferCommandReceipt>> {
    if client_request_id.is_nil() {
        return Err(TransferCommandError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    let proof = authority(&mut tx, &mut actor).await?;
    let receipt = find_receipt(
        &mut tx,
        actor.facility_id,
        client_request_id,
        Some(actor.user_id),
    )
    .await?
    .map(|row| row.receipt(client_request_id))
    .transpose()?;
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(receipt)
}

pub async fn apply_transfer_command(
    pool: &PgPool,
    mut actor: InventoryItemActor,
    transfer_id: Uuid,
    input: StockTransferCommandRequest,
) -> anyhow::Result<Option<StockTransferCommandReceipt>> {
    if input.client_request_id.is_nil() || transfer_id.is_nil() {
        return Err(TransferCommandError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout = '500ms'")
        .execute(&mut *tx)
        .await?;
    let proof = authority(&mut tx, &mut actor).await?;
    let facility = actor.facility_id;
    reserve_request_key(&mut tx, facility, input.client_request_id).await?;
    if exceptions::request_key_used(&mut tx, facility, input.client_request_id).await? {
        return Err(TransferCommandError::RequestConflict.into());
    }
    if let Some(row) = find_receipt(&mut tx, facility, input.client_request_id, None).await? {
        if row.actor_user_id != actor.user_id {
            return Err(TransferCommandError::RequestConflict.into());
        }
        let receipt = row.receipt(input.client_request_id)?;
        if receipt.transfer_id != transfer_id
            || receipt.action != input.action
            || receipt.expected_status != input.expected_status
        {
            return Err(TransferCommandError::RequestConflict.into());
        }
        check_authorization(&mut tx, &proof).await?;
        tx.commit().await?;
        return Ok(Some(receipt));
    }
    let saved = sqlx::query_as::<_, RequestRow>(
        "SELECT item_id,from_location_id,to_location_id,quantity,requested_unit,status
         FROM stock_transfers WHERE facility_id=$1 AND id=$2 FOR UPDATE NOWAIT",
    )
    .bind(facility)
    .bind(transfer_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(lock_error)?;
    let Some(saved) = saved else {
        check_authorization(&mut tx, &proof).await?;
        return Ok(None);
    };
    if exceptions::transfer_closed(&mut tx, transfer_id).await? {
        return Err(TransferCommandError::StatusConflict.into());
    }
    let current = codec::decode(&saved.status)?;
    if input.expected_status != current {
        return Err(TransferCommandError::StatusConflict.into());
    }
    let status = next_status(input.action, current)?;
    let unit = saved.reviewed_unit()?;
    if current != TransferStatus::Requested {
        let evidence: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM stock_transfer_commands
             WHERE facility_id=$1 AND transfer_id=$2 AND status=$3)",
        )
        .bind(facility)
        .bind(transfer_id)
        .bind(&saved.status)
        .fetch_one(&mut *tx)
        .await?;
        if !evidence {
            return Err(TransferCommandError::IncompleteEvidence.into());
        }
    }
    if input.action != StockTransferAction::Cancel {
        lock_references(&mut tx, facility, &saved, unit).await?;
    }
    let recorded_at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    match input.action {
        StockTransferAction::Dispatch => {
            dispatch(
                &mut tx,
                &actor,
                transfer_id,
                &saved,
                unit,
                recorded_at.date_naive(),
            )
            .await?;
        }
        StockTransferAction::Receive => {
            receive(
                &mut tx,
                &actor,
                transfer_id,
                &saved,
                unit,
                recorded_at.date_naive(),
            )
            .await?;
        }
        StockTransferAction::Approve | StockTransferAction::Cancel => {}
    }

    let next = codec::encode(status)?;
    let action = codec::encode(input.action)?;
    let row = sqlx::query_as::<_, CommandRow>(
        "INSERT INTO stock_transfer_commands (
            facility_id,client_request_id,transfer_id,actor_user_id,action,expected_status,status,recorded_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING transfer_id,actor_user_id,action,expected_status,status,recorded_at",
    )
    .bind(facility)
    .bind(input.client_request_id)
    .bind(transfer_id)
    .bind(actor.user_id)
    .bind(&action)
    .bind(&saved.status)
    .bind(&next)
    .bind(recorded_at)
    .fetch_one(&mut *tx)
    .await
    .map_err(lock_error)?;
    let receipt = row.receipt(input.client_request_id)?;
    sqlx::query("UPDATE stock_transfers SET status=$3 WHERE facility_id=$1 AND id=$2")
        .bind(facility)
        .bind(transfer_id)
        .bind(&next)
        .execute(&mut *tx)
        .await
        .map_err(lock_error)?;
    crate::admin::insert_audit_event_tx(
        &mut tx,
        crate::admin::NewAuditEvent {
            facility_id: facility,
            actor_user_id: Some(actor.user_id),
            request_id: Some(actor.request_id),
            event_type: format!("inventory.stock_transfer.{action}"),
            resource_type: "stock_transfer".into(),
            resource_id: Some(transfer_id),
            metadata: serde_json::json!({"quantity":saved.quantity,"status":next}),
        },
    )
    .await?;
    if matches!(
        input.action,
        StockTransferAction::Dispatch | StockTransferAction::Receive
    ) {
        check_allocation_expiry(&mut tx, transfer_id, input.action).await?;
    }
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(Some(receipt))
}

async fn lock_references(
    tx: &mut Tx<'_>,
    facility: Uuid,
    saved: &RequestRow,
    unit: &str,
) -> anyhow::Result<()> {
    let live: Option<String> = sqlx::query_scalar(
        "SELECT unit FROM inventory_items WHERE facility_id=$1 AND id=$2
         AND is_active AND NOT controlled AND item_type IN ('medication','supply') FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(saved.item_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(lock_error)?;
    let live = live.ok_or(TransferCommandError::ReferencesUnavailable)?;
    if live != unit {
        return Err(TransferCommandError::UnitChanged.into());
    }
    let locations: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM storage_locations WHERE facility_id=$1 AND id IN ($2,$3)
         AND is_active ORDER BY id FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(saved.from_location_id)
    .bind(saved.to_location_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(lock_error)?;
    if locations.len() != 2 {
        return Err(TransferCommandError::ReferencesUnavailable.into());
    }
    Ok(())
}

async fn check_allocation_expiry(
    tx: &mut Tx<'_>,
    transfer: Uuid,
    action: StockTransferAction,
) -> anyhow::Result<()> {
    let expired: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM stock_transfer_dispatch_allocations
         WHERE transfer_id=$1 AND expires_on < (clock_timestamp() AT TIME ZONE 'UTC')::date)",
    )
    .bind(transfer)
    .fetch_one(&mut **tx)
    .await?;
    if expired {
        return Err(match action {
            StockTransferAction::Dispatch => TransferCommandError::InsufficientStock,
            _ => TransferCommandError::ExpiredInTransit,
        }
        .into());
    }
    Ok(())
}

#[derive(FromRow)]
struct SourceBatch {
    id: Uuid,
    batch_number: String,
    expires_on: Option<NaiveDate>,
    quantity_on_hand: i64,
}

struct Allocation {
    source: SourceBatch,
    quantity: i64,
    remaining_balance: i64,
    out_movement: Uuid,
}

async fn dispatch(
    tx: &mut Tx<'_>,
    actor: &InventoryItemActor,
    transfer: Uuid,
    saved: &RequestRow,
    unit: &str,
    today: NaiveDate,
) -> anyhow::Result<()> {
    // Clip the candidate scan before computing cumulative quantities. PostgreSQL
    // uses numeric window sums, so even large balances cannot overflow the prefix.
    let candidates = sqlx::query_as::<_, SourceBatch>(
        "WITH candidate AS MATERIALIZED (
            SELECT id,expires_on,received_at,quantity_on_hand FROM stock_batches
            WHERE facility_id=$1 AND item_id=$2 AND location_id=$3 AND quantity_on_hand>0
              AND (expires_on IS NULL OR expires_on >= $4)
              AND (received_unit IS NULL OR received_unit=$6)
            ORDER BY expires_on NULLS LAST,received_at,id LIMIT 501
         ), prefix AS (
            SELECT id,SUM(quantity_on_hand) OVER(ORDER BY expires_on NULLS LAST,received_at,id)
                - quantity_on_hand AS prior_quantity FROM candidate
         )
         SELECT b.id,b.batch_number,b.expires_on,b.quantity_on_hand FROM stock_batches b
         JOIN prefix p ON p.id=b.id
         WHERE p.prior_quantity < $5 AND b.facility_id=$1 AND b.item_id=$2 AND b.location_id=$3
           AND b.quantity_on_hand>0 AND (b.expires_on IS NULL OR b.expires_on >= $4)
           AND (b.received_unit IS NULL OR b.received_unit=$6)
         ORDER BY b.expires_on NULLS LAST,b.received_at,b.id FOR UPDATE OF b NOWAIT",
    )
    .bind(actor.facility_id)
    .bind(saved.item_id)
    .bind(saved.from_location_id)
    .bind(today)
    .bind(saved.quantity)
    .bind(unit)
    .fetch_all(&mut **tx)
    .await
    .map_err(lock_error)?;
    let mut allocations = Vec::new();
    let mut remaining = saved.quantity;
    for source in candidates {
        if remaining == 0 {
            break;
        }
        if allocations.len() == MAX_ALLOCATIONS {
            return Err(TransferCommandError::TooFragmented.into());
        }
        let quantity = remaining.min(source.quantity_on_hand);
        remaining -= quantity;
        let remaining_balance = source.quantity_on_hand - quantity;
        allocations.push(Allocation {
            source,
            quantity,
            remaining_balance,
            out_movement: Uuid::new_v4(),
        });
    }
    if remaining != 0 {
        return Err(TransferCommandError::InsufficientStock.into());
    }
    let sources: Vec<_> = allocations.iter().map(|row| row.source.id).collect();
    let balances: Vec<_> = allocations
        .iter()
        .map(|row| row.remaining_balance)
        .collect();
    let quantities: Vec<_> = allocations.iter().map(|row| row.quantity).collect();
    let movements: Vec<_> = allocations.iter().map(|row| row.out_movement).collect();
    let lots: Vec<_> = allocations
        .iter()
        .map(|row| row.source.batch_number.clone())
        .collect();
    let expires: Vec<_> = allocations
        .iter()
        .map(|row| row.source.expires_on)
        .collect();
    let ordinal: Vec<_> = (1..=allocations.len() as i16).collect();
    let changed = sqlx::query(
        "UPDATE stock_batches b SET quantity_on_hand=u.balance,updated_at=clock_timestamp()
         FROM UNNEST($4::uuid[],$5::bigint[]) AS u(id,balance)
         WHERE b.id=u.id AND b.facility_id=$1 AND b.item_id=$2 AND b.location_id=$3",
    )
    .bind(actor.facility_id)
    .bind(saved.item_id)
    .bind(saved.from_location_id)
    .bind(&sources)
    .bind(&balances)
    .execute(&mut **tx)
    .await
    .map_err(lock_error)?;
    if changed.rows_affected() != allocations.len() as u64 {
        return Err(TransferCommandError::IncompleteEvidence.into());
    }
    sqlx::query(
        "INSERT INTO stock_movements (id,facility_id,item_id,batch_id,location_id,movement_type,quantity,balance_after,reason,created_by_user_id,stock_unit)
         SELECT u.movement,$1,$2,u.batch,$3,'transfer_out',-u.quantity,u.balance,'stock_transfer_dispatch',$4,$9
         FROM UNNEST($5::uuid[],$6::uuid[],$7::bigint[],$8::bigint[]) AS u(movement,batch,quantity,balance)",
    )
    .bind(actor.facility_id).bind(saved.item_id).bind(saved.from_location_id).bind(actor.user_id)
    .bind(&movements).bind(&sources).bind(&quantities).bind(&balances).bind(unit)
    .execute(&mut **tx).await.map_err(lock_error)?;
    sqlx::query(
        "INSERT INTO stock_transfer_dispatch_allocations (transfer_id,allocation_no,source_batch_id,out_movement_id,quantity,batch_number,expires_on,source_balance_after)
         SELECT $1,u.ordinal,u.batch,u.movement,u.quantity,u.lot,u.expires,u.balance
         FROM UNNEST($2::smallint[],$3::uuid[],$4::uuid[],$5::bigint[],$6::text[],$7::date[],$8::bigint[])
           AS u(ordinal,batch,movement,quantity,lot,expires,balance)",
    )
    .bind(transfer).bind(ordinal).bind(sources).bind(movements).bind(quantities).bind(lots).bind(expires).bind(balances)
    .execute(&mut **tx).await.map_err(lock_error)?;
    Ok(())
}

#[derive(FromRow)]
struct TransitLot {
    allocation_no: i16,
    quantity: i64,
    batch_number: String,
    expires_on: Option<NaiveDate>,
}

async fn receive(
    tx: &mut Tx<'_>,
    actor: &InventoryItemActor,
    transfer: Uuid,
    saved: &RequestRow,
    unit: &str,
    today: NaiveDate,
) -> anyhow::Result<()> {
    let lots = sqlx::query_as::<_, TransitLot>(
        "SELECT d.allocation_no,d.quantity,d.batch_number,d.expires_on
         FROM stock_transfer_dispatch_allocations d
         WHERE d.transfer_id=$1 ORDER BY d.allocation_no",
    )
    .bind(transfer)
    .fetch_all(&mut **tx)
    .await?;
    let total = lots
        .iter()
        .try_fold(0_i64, |acc, row| acc.checked_add(row.quantity));
    if total != Some(saved.quantity) {
        return Err(TransferCommandError::IncompleteEvidence.into());
    }
    if lots
        .iter()
        .any(|row| row.expires_on.is_some_and(|date| date < today))
    {
        return Err(TransferCommandError::ExpiredInTransit.into());
    }
    let destinations: Vec<_> = lots.iter().map(|_| Uuid::new_v4()).collect();
    let movements: Vec<_> = lots.iter().map(|_| Uuid::new_v4()).collect();
    let numbers: Vec<_> = lots.iter().map(|row| row.batch_number.clone()).collect();
    let expires: Vec<_> = lots.iter().map(|row| row.expires_on).collect();
    let quantities: Vec<_> = lots.iter().map(|row| row.quantity).collect();
    let ordinal: Vec<_> = lots.iter().map(|row| row.allocation_no).collect();
    sqlx::query(
        "INSERT INTO stock_batches (id,facility_id,item_id,location_id,batch_number,expires_on,quantity_on_hand,received_unit)
         SELECT u.batch,$1,$2,$3,u.lot,u.expires,u.quantity,$8
         FROM UNNEST($4::uuid[],$5::text[],$6::date[],$7::bigint[]) AS u(batch,lot,expires,quantity)",
    )
    .bind(actor.facility_id).bind(saved.item_id).bind(saved.to_location_id)
    .bind(&destinations).bind(numbers).bind(expires).bind(&quantities).bind(unit)
    .execute(&mut **tx).await.map_err(lock_error)?;
    sqlx::query(
        "INSERT INTO stock_movements (id,facility_id,item_id,batch_id,location_id,movement_type,quantity,balance_after,reason,created_by_user_id,stock_unit)
         SELECT u.movement,$1,$2,u.batch,$3,'transfer_in',u.quantity,u.quantity,'stock_transfer_receive',$4,$8
         FROM UNNEST($5::uuid[],$6::uuid[],$7::bigint[]) AS u(movement,batch,quantity)",
    )
    .bind(actor.facility_id).bind(saved.item_id).bind(saved.to_location_id).bind(actor.user_id)
    .bind(&movements).bind(&destinations).bind(quantities).bind(unit)
    .execute(&mut **tx).await.map_err(lock_error)?;
    sqlx::query(
        "INSERT INTO stock_transfer_receipt_allocations (transfer_id,allocation_no,destination_batch_id,in_movement_id)
         SELECT $1,u.ordinal,u.batch,u.movement
         FROM UNNEST($2::smallint[],$3::uuid[],$4::uuid[]) AS u(ordinal,batch,movement)",
    )
    .bind(transfer).bind(ordinal).bind(destinations).bind(movements)
    .execute(&mut **tx).await.map_err(lock_error)?;
    Ok(())
}
