//! Exception counts retain physical custody outside available stock. Releasing a
//! verified return is a separate original command from a second actor.
use super::{
    authority, check_authorization, find_receipt, lock_error, lock_references, reserve_request_key,
    InventoryItemActor, RequestRow, TransferCommandError, Tx, MAX_ALLOCATIONS,
};
use crate::{admin::NewAuditEvent, codec, PgPool};
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::inventory::{
    StockTransferExceptionReason, StockTransferExceptionReceipt, StockTransferExceptionRequest,
    StockTransferExceptionReview, StockTransferExceptionReviewLot, StockTransferReturnRequest,
};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

#[derive(FromRow)]
struct SavedCommand {
    transfer_id: Uuid,
    actor_user_id: Uuid,
    command: Value,
    receipt: Value,
}

#[derive(FromRow)]
struct ReviewedLot {
    allocation_no: i16,
    source_batch_id: Uuid,
    batch_number: String,
    expires_on: Option<NaiveDate>,
    dispatched: i64,
    isolated_at_source: Option<i64>,
    isolated_at_destination: Option<i64>,
    unlocated: Option<i64>,
    source_return_released: bool,
}

async fn command_by_key(
    tx: &mut Tx<'_>,
    facility: Uuid,
    key: Uuid,
    actor: Option<Uuid>,
) -> anyhow::Result<Option<SavedCommand>> {
    Ok(sqlx::query_as(
        "SELECT transfer_id,actor_user_id,command,receipt FROM (
           SELECT transfer_id,actor_user_id,command,receipt FROM stock_transfer_exceptions
           WHERE facility_id=$1 AND client_request_id=$2
           UNION ALL
           SELECT transfer_id,actor_user_id,command,receipt FROM stock_transfer_return_releases
           WHERE facility_id=$1 AND client_request_id=$2
         ) c WHERE $3::uuid IS NULL OR actor_user_id=$3",
    )
    .bind(facility)
    .bind(key)
    .bind(actor)
    .fetch_optional(&mut **tx)
    .await?)
}

pub(super) async fn request_key_used(
    tx: &mut Tx<'_>,
    facility: Uuid,
    key: Uuid,
) -> anyhow::Result<bool> {
    Ok(command_by_key(tx, facility, key, None).await?.is_some())
}

pub(super) async fn transfer_closed(tx: &mut Tx<'_>, transfer: Uuid) -> anyhow::Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM stock_transfer_exceptions WHERE transfer_id=$1)",
    )
    .bind(transfer)
    .fetch_one(&mut **tx)
    .await?)
}

async fn locked_transfer(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
    lock: bool,
) -> anyhow::Result<Option<RequestRow>> {
    let sql = if lock {
        "SELECT item_id,from_location_id,to_location_id,quantity,requested_unit,status
         FROM stock_transfers WHERE facility_id=$1 AND id=$2 FOR UPDATE NOWAIT"
    } else {
        "SELECT item_id,from_location_id,to_location_id,quantity,requested_unit,status
         FROM stock_transfers WHERE facility_id=$1 AND id=$2 FOR SHARE NOWAIT"
    };
    sqlx::query_as(sql)
        .bind(facility)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(lock_error)
}

async fn lots(tx: &mut Tx<'_>, id: Uuid) -> anyhow::Result<Vec<ReviewedLot>> {
    Ok(sqlx::query_as(
        "SELECT d.allocation_no,d.source_batch_id,d.batch_number,d.expires_on,d.quantity AS dispatched,
                l.isolated_at_source,l.isolated_at_destination,l.unlocated,r.transfer_id IS NOT NULL AS source_return_released
         FROM stock_transfer_dispatch_allocations d
         LEFT JOIN stock_transfer_exception_lots l USING(transfer_id,allocation_no)
         LEFT JOIN stock_transfer_return_lots r USING(transfer_id,allocation_no)
         WHERE d.transfer_id=$1 ORDER BY d.allocation_no LIMIT 501",
    )
    .bind(id).fetch_all(&mut **tx).await?)
}

fn read_error(error: impl Into<anyhow::Error>) -> anyhow::Error {
    let error = error.into();
    let code = error
        .downcast_ref::<sqlx::Error>()
        .and_then(sqlx::Error::as_database_error)
        .and_then(sqlx::error::DatabaseError::code);
    if matches!(code.as_deref(), Some("55P03" | "40P01" | "57014")) {
        return TransferCommandError::Busy.into();
    }
    error
}

async fn read_transaction(pool: &PgPool) -> anyhow::Result<Tx<'static>> {
    let mut tx = pool.begin().await.map_err(read_error)?;
    crate::laboratory_catalog::budget(&mut tx)
        .await
        .map_err(read_error)?;
    Ok(tx)
}

pub async fn review(
    pool: &PgPool,
    mut actor: InventoryItemActor,
    id: Uuid,
) -> anyhow::Result<Option<StockTransferExceptionReview>> {
    let mut tx = read_transaction(pool).await?;
    let proof = authority(&mut tx, &mut actor).await.map_err(read_error)?;
    let Some(saved) = locked_transfer(&mut tx, actor.facility_id, id, false)
        .await
        .map_err(read_error)?
    else {
        check_authorization(&mut tx, &proof)
            .await
            .map_err(read_error)?;
        return Ok(None);
    };
    if saved.status != "in_transit" {
        return Err(TransferCommandError::StatusConflict.into());
    }
    let recorded: Option<(String, Uuid)> = sqlx::query_as(
        "SELECT reason,actor_user_id FROM stock_transfer_exceptions WHERE transfer_id=$1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(read_error)?;
    let reviewed = StockTransferExceptionReview {
        transfer_id: id,
        item_id: saved.item_id,
        from_location_id: saved.from_location_id,
        to_location_id: saved.to_location_id,
        requested_unit: saved.reviewed_unit()?.to_owned(),
        reason: recorded
            .as_ref()
            .map(|(reason, _)| codec::decode(reason))
            .transpose()?,
        recorded_by_current_actor: recorded.is_some_and(|(_, recorder)| recorder == actor.user_id),
        lots: lots(&mut tx, id)
            .await
            .map_err(read_error)?
            .into_iter()
            .map(|lot| StockTransferExceptionReviewLot {
                allocation_no: lot.allocation_no,
                source_batch_id: lot.source_batch_id,
                batch_number: lot.batch_number,
                expires_on: lot.expires_on,
                dispatched: lot.dispatched,
                isolated_at_source: lot.isolated_at_source,
                isolated_at_destination: lot.isolated_at_destination,
                unlocated: lot.unlocated,
                source_return_released: lot.source_return_released,
            })
            .collect(),
    };
    check_authorization(&mut tx, &proof)
        .await
        .map_err(read_error)?;
    tx.commit().await.map_err(read_error)?;
    Ok(Some(reviewed))
}

pub async fn original_receipt(
    pool: &PgPool,
    mut actor: InventoryItemActor,
    key: Uuid,
) -> anyhow::Result<Option<StockTransferExceptionReceipt>> {
    let mut tx = read_transaction(pool).await?;
    let proof = authority(&mut tx, &mut actor).await.map_err(read_error)?;
    let receipt = command_by_key(&mut tx, actor.facility_id, key, Some(actor.user_id))
        .await
        .map_err(read_error)?
        .map(|row| serde_json::from_value(row.receipt))
        .transpose()?;
    check_authorization(&mut tx, &proof)
        .await
        .map_err(read_error)?;
    tx.commit().await.map_err(read_error)?;
    Ok(receipt)
}

pub enum Command {
    Isolate(StockTransferExceptionRequest),
    Release(StockTransferReturnRequest),
}

impl Command {
    fn key(&self) -> Uuid {
        match self {
            Self::Isolate(x) => x.client_request_id,
            Self::Release(x) => x.client_request_id,
        }
    }

    fn expected_unit(&self) -> &str {
        match self {
            Self::Isolate(x) => &x.expected_unit,
            Self::Release(x) => &x.expected_unit,
        }
    }

    fn normalized(mut self) -> Result<Self, TransferCommandError> {
        let identities: Vec<(i16, Uuid)> = match &mut self {
            Self::Isolate(x) => {
                if x.lines.is_empty() || x.lines.len() > MAX_ALLOCATIONS {
                    return Err(TransferCommandError::Invalid);
                }
                x.lines.sort_unstable_by_key(|line| line.allocation_no);
                for line in &x.lines {
                    if [
                        line.isolated_at_source,
                        line.isolated_at_destination,
                        line.unlocated,
                    ]
                    .iter()
                    .any(|n| !(0..=9_007_199_254_740_991).contains(n))
                    {
                        return Err(TransferCommandError::Invalid);
                    }
                }
                x.lines
                    .iter()
                    .map(|line| (line.allocation_no, line.source_batch_id))
                    .collect()
            }
            Self::Release(x) => {
                if x.lines.is_empty() || x.lines.len() > MAX_ALLOCATIONS {
                    return Err(TransferCommandError::Invalid);
                }
                x.lines.sort_unstable_by_key(|line| line.allocation_no);
                if x.lines.iter().any(|line| {
                    !(1..=9_007_199_254_740_991).contains(&line.verified_physical_quantity)
                }) {
                    return Err(TransferCommandError::Invalid);
                }
                x.lines
                    .iter()
                    .map(|line| (line.allocation_no, line.source_batch_id))
                    .collect()
            }
        };
        if self.key().is_nil()
            || identities
                .iter()
                .any(|(id, batch)| !(1..=500).contains(id) || batch.is_nil())
            || identities.windows(2).any(|pair| pair[0].0 == pair[1].0)
        {
            return Err(TransferCommandError::Invalid);
        }
        Ok(self)
    }

    fn value(&self) -> anyhow::Result<Value> {
        match self {
            Self::Isolate(x) => Ok(serde_json::json!({"kind":"isolate","request":x})),
            Self::Release(x) => Ok(serde_json::json!({"kind":"release","request":x})),
        }
    }
}

pub async fn apply(
    pool: &PgPool,
    mut actor: InventoryItemActor,
    transfer: Uuid,
    input: Command,
) -> anyhow::Result<Option<StockTransferExceptionReceipt>> {
    let input = input.normalized()?;
    if transfer.is_nil() {
        return Err(TransferCommandError::Invalid.into());
    }
    if matches!(&input, Command::Release(_)) {
        actor.authorization.ordinary_reauth_required = true;
    }
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout='500ms'")
        .execute(&mut *tx)
        .await?;
    let proof = authority(&mut tx, &mut actor).await?;
    let facility = actor.facility_id;
    let key = input.key();
    let reviewed = input.value()?;
    reserve_request_key(&mut tx, facility, key).await?;
    if find_receipt(&mut tx, facility, key, None).await?.is_some() {
        return Err(TransferCommandError::RequestConflict.into());
    }
    if let Some(old) = command_by_key(&mut tx, facility, key, None).await? {
        if old.transfer_id != transfer
            || old.actor_user_id != actor.user_id
            || old.command != reviewed
        {
            return Err(TransferCommandError::RequestConflict.into());
        }
        let receipt = serde_json::from_value(old.receipt)?;
        check_authorization(&mut tx, &proof).await?;
        tx.commit().await?;
        return Ok(Some(receipt));
    }
    let Some(saved) = locked_transfer(&mut tx, facility, transfer, true).await? else {
        check_authorization(&mut tx, &proof).await?;
        return Ok(None);
    };
    if saved.status != "in_transit" {
        return Err(TransferCommandError::StatusConflict.into());
    }
    let unit = saved.reviewed_unit()?;
    if unit != input.expected_unit() {
        return Err(TransferCommandError::UnitChanged.into());
    }
    let dispatched = lots(&mut tx, transfer).await?;
    if dispatched.len() > MAX_ALLOCATIONS
        || dispatched
            .iter()
            .map(|lot| lot.dispatched)
            .try_fold(0_i64, i64::checked_add)
            != Some(saved.quantity)
    {
        return Err(TransferCommandError::IncompleteEvidence.into());
    }
    let at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let (receipt, event) = match input {
        Command::Isolate(input) => {
            if transfer_closed(&mut tx, transfer).await? {
                return Err(TransferCommandError::StatusConflict.into());
            }
            if input.lines.len() != dispatched.len()
                || input.lines.iter().zip(&dispatched).any(|(line, lot)| {
                    line.allocation_no != lot.allocation_no
                        || line.source_batch_id != lot.source_batch_id
                        || line.isolated_at_source + line.isolated_at_destination + line.unlocated
                            != lot.dispatched
                })
            {
                return Err(TransferCommandError::Invalid.into());
            }
            if input.reason == StockTransferExceptionReason::ExpiredInTransit
                && !dispatched.iter().any(|lot| {
                    lot.expires_on
                        .is_some_and(|expiry| expiry < at.date_naive())
                })
            {
                return Err(TransferCommandError::Invalid.into());
            }
            let reason = codec::encode(input.reason)?;
            let receipt = StockTransferExceptionReceipt::IsolationRecorded {
                transfer_id: transfer,
                recorded_at: at,
                reviewed: input,
            };
            sqlx::query(
                "INSERT INTO stock_transfer_exceptions (transfer_id,facility_id,client_request_id,actor_user_id,reason,command,receipt,recorded_at)
                 VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            ).bind(transfer).bind(facility).bind(key).bind(actor.user_id).bind(reason)
            .bind(reviewed).bind(serde_json::to_value(&receipt)?).bind(at).execute(&mut *tx).await?;
            if let StockTransferExceptionReceipt::IsolationRecorded { reviewed, .. } = &receipt {
                sqlx::query(
                    "INSERT INTO stock_transfer_exception_lots (transfer_id,allocation_no,isolated_at_source,isolated_at_destination,unlocated)
                     SELECT $1,x.allocation_no,x.isolated_at_source,x.isolated_at_destination,x.unlocated
                     FROM jsonb_to_recordset($2) AS x(allocation_no smallint,isolated_at_source bigint,isolated_at_destination bigint,unlocated bigint)",
                ).bind(transfer).bind(serde_json::to_value(&reviewed.lines)?).execute(&mut *tx).await?;
            }
            (receipt, "inventory.stock_transfer.exception_closed")
        }
        Command::Release(input) => {
            let independent: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM stock_transfer_exceptions
                 WHERE transfer_id=$1 AND facility_id=$2 AND actor_user_id<>$3 AND reason='quantity_discrepancy')",
            ).bind(transfer).bind(facility).bind(actor.user_id).fetch_one(&mut *tx).await?;
            if !independent {
                return Err(TransferCommandError::IndependentReturnReviewRequired.into());
            }
            lock_references(&mut tx, facility, &saved, unit).await?;
            let mut eligible = Vec::new();
            for line in &input.lines {
                let lot = dispatched
                    .iter()
                    .find(|lot| lot.allocation_no == line.allocation_no)
                    .ok_or(TransferCommandError::Invalid)?;
                if lot.source_batch_id != line.source_batch_id
                    || lot.source_return_released
                    || lot.isolated_at_source != Some(line.verified_physical_quantity)
                {
                    return Err(TransferCommandError::ReviewRequired.into());
                }
                let expiry = lot
                    .expires_on
                    .ok_or(TransferCommandError::ReturnExpiryUnverified)?;
                if expiry < at.date_naive() {
                    return Err(TransferCommandError::ExpiredInTransit.into());
                }
                eligible.push(lot);
            }
            let receipt = StockTransferExceptionReceipt::VerifiedSourceReturnReleased {
                transfer_id: transfer,
                recorded_at: at,
                reviewed: input,
            };
            sqlx::query(
                "INSERT INTO stock_transfer_return_releases(facility_id,client_request_id,transfer_id,actor_user_id,command,receipt,recorded_at)
                 VALUES($1,$2,$3,$4,$5,$6,$7)",
            ).bind(facility).bind(key).bind(transfer).bind(actor.user_id).bind(reviewed)
              .bind(serde_json::to_value(&receipt)?).bind(at).execute(&mut *tx).await?;
            publish_return(&mut tx, &actor, transfer, &saved, unit, key, &eligible).await?;
            (
                receipt,
                "inventory.stock_transfer.verified_source_return_released",
            )
        }
    };
    crate::admin::insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id: facility,
            actor_user_id: Some(actor.user_id),
            request_id: Some(actor.request_id),
            event_type: event.into(),
            resource_type: "stock_transfer".into(),
            resource_id: Some(transfer),
            metadata: serde_json::json!({}),
        },
    )
    .await?;
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(Some(receipt))
}

async fn publish_return(
    tx: &mut Tx<'_>,
    actor: &InventoryItemActor,
    transfer: Uuid,
    saved: &RequestRow,
    unit: &str,
    key: Uuid,
    lots: &[&ReviewedLot],
) -> anyhow::Result<()> {
    let rows: Vec<_> = lots.iter().map(|lot| serde_json::json!({
        "allocation_no":lot.allocation_no,"quantity":lot.isolated_at_source,"lot":lot.batch_number,
        "expiry":lot.expires_on,"batch":Uuid::new_v4(),"movement":Uuid::new_v4(),
    })).collect();
    let inputs = serde_json::to_value(rows)?;
    sqlx::query(
        "INSERT INTO stock_batches(id,facility_id,item_id,location_id,batch_number,expires_on,quantity_on_hand,received_unit)
         SELECT x.batch,$1,$2,$3,x.lot,x.expiry,x.quantity,$4
         FROM jsonb_to_recordset($5) AS x(batch uuid,lot text,expiry date,quantity bigint)",
    ).bind(actor.facility_id).bind(saved.item_id).bind(saved.from_location_id).bind(unit)
      .bind(&inputs).execute(&mut **tx).await?;
    sqlx::query(
        "INSERT INTO stock_movements(id,facility_id,item_id,batch_id,location_id,movement_type,quantity,balance_after,reason,created_by_user_id,stock_unit)
         SELECT x.movement,$1,$2,x.batch,$3,'transfer_in',x.quantity,x.quantity,'stock_transfer_return_release',$4,$5
         FROM jsonb_to_recordset($6) AS x(movement uuid,batch uuid,quantity bigint)",
    ).bind(actor.facility_id).bind(saved.item_id).bind(saved.from_location_id).bind(actor.user_id)
      .bind(unit).bind(&inputs).execute(&mut **tx).await?;
    sqlx::query(
        "INSERT INTO stock_transfer_return_lots(transfer_id,allocation_no,facility_id,client_request_id,batch_id,movement_id)
         SELECT $1,x.allocation_no,$2,$3,x.batch,x.movement
         FROM jsonb_to_recordset($4) AS x(allocation_no smallint,batch uuid,movement uuid)",
    ).bind(transfer).bind(actor.facility_id).bind(key).bind(&inputs).execute(&mut **tx).await?;
    Ok(())
}
