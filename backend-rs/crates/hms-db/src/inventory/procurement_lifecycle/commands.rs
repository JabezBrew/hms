use super::*;
use crate::admin::{insert_audit_event_tx, NewAuditEvent};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub async fn apply(
    pool: &PgPool,
    mut actor: items::InventoryItemActor,
    input: ProcurementCommand,
) -> anyhow::Result<Option<ProcurementCommandReceipt>> {
    let key = input.client_request_id;
    if key.is_nil() {
        return Err(ProcurementError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout = '500ms'")
        .execute(&mut *tx)
        .await?;
    let proof = items::authority(&mut tx, &mut actor).await?;
    let facility = actor.facility_id;
    let locked: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(
          ('x'||substr(encode(sha256(convert_to('hms.inventory-procurement.v1','UTF8')
            ||uuid_send($1)||uuid_send($2)),'hex'),1,16))::bit(64)::bigint)",
    )
    .bind(facility)
    .bind(key)
    .fetch_one(&mut *tx)
    .await?;
    if !locked {
        return Err(ProcurementError::Busy.into());
    }
    let reviewed = serde_json::to_value(&input.command)?;
    let previous: Option<(Uuid, Value, Json<ProcurementCommandReceipt>)> = sqlx::query_as(
        "SELECT actor_user_id,reviewed_command,receipt FROM inventory_procurement_commands
         WHERE facility_id=$1 AND client_request_id=$2",
    )
    .bind(facility)
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((original_actor, original_input, original_receipt)) = previous {
        if original_actor != actor.user_id || original_input != reviewed {
            return Err(ProcurementError::RequestConflict.into());
        }
        check_authorization(&mut tx, &proof).await?;
        tx.commit().await?;
        return Ok(Some(original_receipt.0));
    }
    let recorded_at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let result = match &input.command {
        ProcurementAction::Create {
            requesting_location_id,
            lines,
        } => create(&mut tx, &actor, *requesting_location_id, lines, recorded_at).await?,
        action => {
            let update = transition(action).ok_or(ProcurementError::Invalid)?;
            if update.id.is_nil() || update.expected_version <= 0 {
                return Err(ProcurementError::Invalid.into());
            }
            let Some(requisition) = header(&mut tx, facility, update.id, true).await? else {
                check_authorization(&mut tx, &proof).await?;
                return Ok(None);
            };
            if requisition.version != update.expected_version || requisition.status != update.before
            {
                return Err(ProcurementError::VersionConflict.into());
            }
            let mut case = load_case(&mut tx, facility, requisition).await?;
            let next_version = update
                .expected_version
                .checked_add(1)
                .ok_or(ProcurementError::EvidenceUnavailable)?;
            let after = apply_transition(&mut tx, &actor, &case, &input, recorded_at, next_version)
                .await?
                .unwrap_or(update.after);
            sqlx::query(
                "UPDATE inventory_purchase_requisitions SET status=$3,version=$4
                 WHERE facility_id=$1 AND id=$2",
            )
            .bind(facility)
            .bind(update.id)
            .bind(codec::encode(after)?)
            .bind(next_version)
            .execute(&mut *tx)
            .await
            .map_err(lock_error)?;
            case.requisition.status = after;
            case.requisition.version = next_version;
            load_case(&mut tx, facility, case.requisition).await?
        }
    };
    let action_name = reviewed["action"]
        .as_str()
        .ok_or(ProcurementError::Invalid)?;
    let receipt = ProcurementCommandReceipt {
        client_request_id: key,
        reviewed_command: input.command,
        result,
        recorded_at,
    };
    let requisition_id = receipt.result.requisition.id;
    sqlx::query(
        "INSERT INTO inventory_procurement_commands
          (facility_id,client_request_id,actor_user_id,requisition_id,reviewed_command,receipt,recorded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)",
    ).bind(facility).bind(key).bind(actor.user_id).bind(requisition_id)
        .bind(&reviewed).bind(Json(&receipt)).bind(recorded_at)
        .execute(&mut *tx).await.map_err(lock_error)?;
    insert_audit_event_tx(&mut tx, NewAuditEvent {
        facility_id: facility,
        actor_user_id: Some(actor.user_id),
        request_id: Some(actor.request_id),
        event_type: format!("inventory.procurement.{action_name}"),
        resource_type: "purchase_requisition".into(),
        resource_id: Some(requisition_id),
        metadata: json!({"version": receipt.result.requisition.version, "status": receipt.result.requisition.status}),
    }).await?;
    // Publish delivery constraints before the final expiration and authority checks.
    sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
        .execute(&mut *tx)
        .await
        .map_err(lock_error)?;
    if matches!(
        receipt.reviewed_command,
        ProcurementAction::PostReceipt { .. }
    ) {
        let through_commit_date: NaiveDate =
            sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date")
                .fetch_one(&mut *tx)
                .await?;
        expiry_check(order_receipt(&receipt.result)?.1, through_commit_date)?;
    }
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(Some(receipt))
}

struct Transition {
    id: Uuid,
    expected_version: i32,
    before: ProcurementStatus,
    after: ProcurementStatus,
}

fn transition(action: &ProcurementAction) -> Option<Transition> {
    use ProcurementAction::*;
    use ProcurementStatus::*;
    let (id, version, before, after) = match action {
        Create { .. } => return None,
        ApproveRequisition {
            requisition_id,
            expected_version,
        } => (
            requisition_id,
            expected_version,
            Requested,
            RequisitionApproved,
        ),
        Convert {
            requisition_id,
            expected_version,
            ..
        } => (
            requisition_id,
            expected_version,
            RequisitionApproved,
            OrderDraft,
        ),
        ApproveOrder {
            requisition_id,
            expected_version,
        } => (requisition_id, expected_version, OrderDraft, OrderApproved),
        MarkOrderSent {
            requisition_id,
            expected_version,
        } => (requisition_id, expected_version, OrderApproved, OrderSent),
        RecordReceipt {
            requisition_id,
            expected_version,
            ..
        } => (requisition_id, expected_version, OrderSent, ReceiptReview),
        CorrectReceipt {
            requisition_id,
            expected_version,
            ..
        } => (
            requisition_id,
            expected_version,
            ReceiptReview,
            ReceiptReview,
        ),
        RejectReceipt {
            requisition_id,
            expected_version,
            ..
        } => (requisition_id, expected_version, ReceiptReview, OrderSent),
        PostReceipt {
            requisition_id,
            expected_version,
        } => (requisition_id, expected_version, ReceiptReview, Completed),
    };
    Some(Transition {
        id: *id,
        expected_version: *version,
        before,
        after,
    })
}

async fn create(
    tx: &mut Tx<'_>,
    actor: &items::InventoryItemActor,
    location: Uuid,
    submitted: &[ProcurementRequestedLine],
    recorded_at: DateTime<Utc>,
) -> anyhow::Result<ProcurementCase> {
    let mut lines = submitted.iter().collect::<Vec<_>>();
    lines.sort_by_key(|line| line.item_id);
    if !(1..=MAX_LINES).contains(&lines.len())
        || lines
            .windows(2)
            .any(|pair| pair[0].item_id == pair[1].item_id)
        || lines.iter().any(|line| {
            line.item_id.is_nil()
                || line.expected_unit.trim().is_empty()
                || !(1..=9_007_199_254_740_991).contains(&line.quantity)
        })
    {
        return Err(ProcurementError::Invalid.into());
    }
    let ids = lines.iter().map(|line| line.item_id).collect::<Vec<_>>();
    let live = lock_items(tx, actor.facility_id, &ids).await?;
    if live
        .iter()
        .zip(&lines)
        .any(|(live, line)| live.2 != line.expected_unit)
    {
        return Err(ProcurementError::ReferencesUnavailable.into());
    }
    lock_location(tx, actor.facility_id, location).await?;
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO inventory_purchase_requisitions
          (facility_id,id,requesting_location_id,status,created_by_user_id,created_at)
         VALUES ($1,$2,$3,'requested',$4,$5)",
    )
    .bind(actor.facility_id)
    .bind(id)
    .bind(location)
    .bind(actor.user_id)
    .bind(recorded_at)
    .execute(&mut **tx)
    .await
    .map_err(lock_error)?;
    let names = live.iter().map(|row| &row.1).collect::<Vec<_>>();
    let units = live.iter().map(|row| &row.2).collect::<Vec<_>>();
    let quantities = lines.iter().map(|line| line.quantity).collect::<Vec<_>>();
    sqlx::query(
        "INSERT INTO inventory_purchase_requisition_lines (facility_id,requisition_id,item_id,item_name,unit,quantity)
         SELECT $1,$2,line.* FROM UNNEST($3::uuid[],$4::text[],$5::text[],$6::bigint[]) AS line",
    ).bind(actor.facility_id).bind(id).bind(ids).bind(names).bind(units).bind(quantities)
        .execute(&mut **tx).await.map_err(lock_error)?;
    load_case(
        tx,
        actor.facility_id,
        ProcurementSummary {
            id,
            requesting_location_id: location,
            status: ProcurementStatus::Requested,
            version: 1,
            created_at: recorded_at,
        },
    )
    .await
}

async fn apply_transition(
    tx: &mut Tx<'_>,
    actor: &items::InventoryItemActor,
    case: &ProcurementCase,
    input: &ProcurementCommand,
    recorded_at: DateTime<Utc>,
    next_version: i32,
) -> anyhow::Result<Option<ProcurementStatus>> {
    let facility = actor.facility_id;
    let requisition = case.requisition.id;
    let action = &input.command;
    use ProcurementAction::*;
    match action {
        Create { .. } => return Err(ProcurementError::Invalid.into()),
        RejectReceipt { reason, .. } => {
            if reason.trim().is_empty() || reason.len() > 1_000 {
                return Err(ProcurementError::Invalid.into());
            }
            let (_, receipt) = order_receipt(case)?;
            set_receipt_status(tx, facility, receipt.id, "rejected", None).await?;
            return Ok(None);
        }
        _ => {}
    }
    let reviewed_lots = match action {
        RecordReceipt { lots, .. } | CorrectReceipt { lots, .. } => Some(lots.as_slice()),
        PostReceipt { .. } => Some(order_receipt(case)?.1.lots.as_slice()),
        _ => None,
    };
    let delivery = reviewed_lots
        .map(|lots| validate_delivery(case, lots))
        .transpose()?;
    let units = match &delivery {
        Some(delivery) => delivery
            .iter()
            .map(|line| (line.item_id, line.unit.as_str()))
            .collect(),
        None => case
            .lines
            .iter()
            .map(|line| (line.item_id, line.unit.as_str()))
            .collect(),
    };
    check_units(tx, facility, units).await?;
    match action {
        ApproveRequisition { .. } => {
            lock_location(tx, facility, case.requisition.requesting_location_id).await?;
        }
        Convert {
            supplier_id,
            delivery_location_id,
            ..
        } => {
            lock_location(tx, facility, *delivery_location_id).await?;
            let supplier = lock_supplier(tx, facility, *supplier_id).await?;
            sqlx::query(
                "INSERT INTO inventory_procurement_orders
                  (facility_id,id,requisition_id,supplier_id,supplier_name,delivery_location_id,created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)",
            ).bind(facility).bind(Uuid::new_v4()).bind(requisition).bind(supplier_id)
                .bind(supplier).bind(delivery_location_id).bind(recorded_at)
                .execute(&mut **tx).await.map_err(lock_error)?;
        }
        ApproveOrder { .. } | MarkOrderSent { .. } => {
            let order = case
                .order
                .as_ref()
                .ok_or(ProcurementError::EvidenceUnavailable)?;
            lock_location(tx, facility, order.delivery_location_id).await?;
            lock_supplier(tx, facility, order.supplier_id).await?;
        }
        RecordReceipt { lots, .. } => {
            let order = case
                .order
                .as_ref()
                .ok_or(ProcurementError::EvidenceUnavailable)?;
            lock_location(tx, facility, order.delivery_location_id).await?;
            let receipt_id = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO inventory_procurement_receipts
                  (facility_id,id,order_id,requisition_id,status,created_at)
                 VALUES ($1,$2,$3,$4,'in_review',$5)",
            )
            .bind(facility)
            .bind(receipt_id)
            .bind(order.id)
            .bind(requisition)
            .bind(recorded_at)
            .execute(&mut **tx)
            .await
            .map_err(lock_error)?;
            save_lots(tx, facility, case, receipt_id, 1, lots).await?;
        }
        CorrectReceipt { lots, .. } => {
            let (order, receipt) = order_receipt(case)?;
            lock_location(tx, facility, order.delivery_location_id).await?;
            let next = receipt
                .version
                .checked_add(1)
                .ok_or(ProcurementError::EvidenceUnavailable)?;
            let updated = sqlx::query(
                "UPDATE inventory_procurement_receipts SET version=$3
                 WHERE facility_id=$1 AND id=$2 AND status='in_review'",
            )
            .bind(facility)
            .bind(receipt.id)
            .bind(next)
            .execute(&mut **tx)
            .await
            .map_err(lock_error)?;
            require_written(updated.rows_affected(), 1)?;
            save_lots(tx, facility, case, receipt.id, next, lots).await?;
        }
        PostReceipt { .. } => {
            let (order, receipt) = order_receipt(case)?;
            lock_location(tx, facility, order.delivery_location_id).await?;
            expiry_check(receipt, recorded_at.date_naive())?;
            let delivery = delivery.ok_or(ProcurementError::EvidenceUnavailable)?;
            post_stock(tx, actor, order.delivery_location_id, receipt, &delivery).await?;
            set_receipt_status(
                tx,
                facility,
                receipt.id,
                "accepted",
                Some((next_version, input.client_request_id)),
            )
            .await?;
            let complete = all_delivered(tx, facility, requisition).await?;
            return Ok(Some(if complete {
                ProcurementStatus::Completed
            } else {
                ProcurementStatus::OrderSent
            }));
        }
        Create { .. } | RejectReceipt { .. } => unreachable!("handled before source validation"),
    }
    Ok(None)
}

async fn check_units(
    tx: &mut Tx<'_>,
    facility: Uuid,
    units: BTreeMap<Uuid, &str>,
) -> anyhow::Result<()> {
    let ids = units.keys().copied().collect::<Vec<_>>();
    let live = lock_items(tx, facility, &ids).await?;
    if live
        .iter()
        .any(|(id, _, unit)| units.get(id).copied() != Some(unit.as_str()))
    {
        return Err(ProcurementError::ReferencesUnavailable.into());
    }
    Ok(())
}

async fn lock_items(
    tx: &mut Tx<'_>,
    facility: Uuid,
    ids: &[Uuid],
) -> anyhow::Result<Vec<(Uuid, String, String)>> {
    let live = sqlx::query_as(
        "SELECT id,name,unit FROM inventory_items WHERE facility_id=$1 AND id=ANY($2)
           AND is_active AND NOT controlled AND item_type IN ('medication','supply')
         ORDER BY id FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(ids)
    .fetch_all(&mut **tx)
    .await
    .map_err(lock_error)?;
    let live: Vec<(Uuid, String, String)> = live;
    if live.len() != ids.len() {
        return Err(ProcurementError::ReferencesUnavailable.into());
    }
    Ok(live)
}

async fn lock_location(tx: &mut Tx<'_>, facility: Uuid, location: Uuid) -> anyhow::Result<()> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM storage_locations
         WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(location)
    .fetch_optional(&mut **tx)
    .await
    .map_err(lock_error)?
    .ok_or(ProcurementError::ReferencesUnavailable)?;
    Ok(())
}

async fn lock_supplier(tx: &mut Tx<'_>, facility: Uuid, supplier: Uuid) -> anyhow::Result<String> {
    sqlx::query_scalar(
        "SELECT name FROM inventory_suppliers
         WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(supplier)
    .fetch_optional(&mut **tx)
    .await
    .map_err(lock_error)?
    .ok_or_else(|| ProcurementError::ReferencesUnavailable.into())
}

fn order_receipt(
    case: &ProcurementCase,
) -> anyhow::Result<(&ProcurementOrder, &ProcurementReceipt)> {
    case.order
        .as_ref()
        .zip(case.receipt.as_ref())
        .ok_or_else(|| ProcurementError::EvidenceUnavailable.into())
}

fn expiry_check(receipt: &ProcurementReceipt, today: NaiveDate) -> anyhow::Result<()> {
    if receipt
        .lots
        .iter()
        .any(|lot| lot.expires_on.is_some_and(|expiry| expiry < today))
    {
        return Err(ProcurementError::ExpiredStock.into());
    }
    Ok(())
}

fn require_written(written: u64, expected: usize) -> anyhow::Result<()> {
    if written != expected as u64 {
        return Err(ProcurementError::EvidenceUnavailable.into());
    }
    Ok(())
}

fn validate_delivery<'a>(
    case: &'a ProcurementCase,
    lots: &[ProcurementReceiptLot],
) -> anyhow::Result<Vec<&'a ProcurementLine>> {
    let progress = case
        .delivery_progress
        .as_ref()
        .ok_or(ProcurementError::EvidenceUnavailable)?;
    let by_id: BTreeMap<_, _> = lots.iter().map(|lot| (lot.item_id, lot)).collect();
    if by_id.len() != lots.len() || !(1..=MAX_LINES).contains(&lots.len()) {
        return Err(ProcurementError::ReceiptMismatch.into());
    }

    let mut delivered = BTreeMap::new();
    for (line, pending) in case.lines.iter().zip(progress) {
        if let Some(lot) = by_id.get(&line.item_id) {
            if lot.batch_number.trim().is_empty()
                || lot.batch_number.len() > 120
                || !(1..=pending.remaining_quantity).contains(&lot.quantity_received)
            {
                return Err(ProcurementError::ReceiptMismatch.into());
            }
            delivered.insert(line.item_id, line);
        }
    }
    lots.iter()
        .map(|lot| {
            delivered
                .get(&lot.item_id)
                .copied()
                .ok_or_else(|| ProcurementError::ReceiptMismatch.into())
        })
        .collect()
}

async fn all_delivered(tx: &mut Tx<'_>, facility: Uuid, requisition: Uuid) -> anyhow::Result<bool> {
    let complete = sqlx::query_scalar(
        "SELECT NOT EXISTS (
           SELECT 1 FROM inventory_purchase_requisition_lines line
           LEFT JOIN inventory_procurement_delivery_progress progress USING (facility_id,requisition_id,item_id)
           WHERE line.facility_id=$1 AND line.requisition_id=$2
             AND progress.posted_quantity IS DISTINCT FROM line.quantity
         )",
    )
    .bind(facility)
    .bind(requisition)
    .fetch_one(&mut **tx)
    .await?;
    Ok(complete)
}

async fn save_lots(
    tx: &mut Tx<'_>,
    facility: Uuid,
    case: &ProcurementCase,
    receipt: Uuid,
    version: i32,
    lots: &[ProcurementReceiptLot],
) -> anyhow::Result<()> {
    let ids = lots.iter().map(|lot| lot.item_id).collect::<Vec<_>>();
    let numbers = lots.iter().map(|lot| &lot.batch_number).collect::<Vec<_>>();
    let dates = lots.iter().map(|lot| lot.expires_on).collect::<Vec<_>>();
    let quantities = lots
        .iter()
        .map(|lot| lot.quantity_received)
        .collect::<Vec<_>>();
    let saved = sqlx::query(
        "INSERT INTO inventory_procurement_receipt_lots
          (facility_id,receipt_id,version,requisition_id,item_id,batch_number,expires_on,quantity_received)
         SELECT $1,$2,$3,$4,lot.* FROM UNNEST($5::uuid[],$6::text[],$7::date[],$8::bigint[]) AS lot",
    ).bind(facility).bind(receipt).bind(version).bind(case.requisition.id)
        .bind(ids).bind(numbers).bind(dates).bind(quantities)
        .execute(&mut **tx).await.map_err(lock_error)?;
    require_written(saved.rows_affected(), lots.len())
}

async fn set_receipt_status(
    tx: &mut Tx<'_>,
    facility: Uuid,
    receipt: Uuid,
    status: &str,
    posting: Option<(i32, Uuid)>,
) -> anyhow::Result<()> {
    let updated = sqlx::query(
        "UPDATE inventory_procurement_receipts SET status=$3,posted_version=$4,posted_command_id=$5
         WHERE facility_id=$1 AND id=$2 AND status='in_review'",
    )
    .bind(facility)
    .bind(receipt)
    .bind(status)
    .bind(posting.map(|(version, _)| version))
    .bind(posting.map(|(_, command)| command))
    .execute(&mut **tx)
    .await
    .map_err(lock_error)?;
    require_written(updated.rows_affected(), 1)
}

async fn post_stock(
    tx: &mut Tx<'_>,
    actor: &items::InventoryItemActor,
    location_id: Uuid,
    receipt: &ProcurementReceipt,
    lines: &[&ProcurementLine],
) -> anyhow::Result<()> {
    let facility = actor.facility_id;
    let units = lines
        .iter()
        .map(|line| line.unit.as_str())
        .collect::<Vec<_>>();
    let item_ids = receipt
        .lots
        .iter()
        .map(|lot| lot.item_id)
        .collect::<Vec<_>>();
    let batch_ids = receipt
        .lots
        .iter()
        .map(|_| Uuid::new_v4())
        .collect::<Vec<_>>();
    let movement_ids = receipt
        .lots
        .iter()
        .map(|_| Uuid::new_v4())
        .collect::<Vec<_>>();
    let numbers = receipt
        .lots
        .iter()
        .map(|lot| &lot.batch_number)
        .collect::<Vec<_>>();
    let dates = receipt
        .lots
        .iter()
        .map(|lot| lot.expires_on)
        .collect::<Vec<_>>();
    let quantities = receipt
        .lots
        .iter()
        .map(|lot| lot.quantity_received)
        .collect::<Vec<_>>();
    let expected = receipt.lots.len();
    let batches = sqlx::query(
        "INSERT INTO stock_batches (facility_id,location_id,id,item_id,batch_number,expires_on,quantity_on_hand,received_unit)
         SELECT $1,$2,lot.* FROM UNNEST($3::uuid[],$4::uuid[],$5::text[],$6::date[],$7::bigint[],$8::text[]) AS lot",
    ).bind(facility).bind(location_id).bind(&batch_ids).bind(&item_ids)
        .bind(numbers).bind(dates).bind(&quantities).bind(&units)
        .execute(&mut **tx).await.map_err(lock_error)?;
    require_written(batches.rows_affected(), expected)?;
    let movements = sqlx::query(
        "INSERT INTO stock_movements
          (facility_id,location_id,id,item_id,batch_id,movement_type,quantity,balance_after,reason,created_by_user_id,stock_unit)
         SELECT $1,$2,lot.movement_id,lot.item_id,lot.batch_id,'receipt',lot.quantity,lot.quantity,'procurement_receipt',$3,lot.unit
         FROM UNNEST($4::uuid[],$5::uuid[],$6::uuid[],$7::bigint[],$8::text[]) AS lot(movement_id,item_id,batch_id,quantity,unit)",
    ).bind(facility).bind(location_id).bind(actor.user_id).bind(&movement_ids).bind(&item_ids)
        .bind(&batch_ids).bind(quantities).bind(units).execute(&mut **tx).await.map_err(lock_error)?;
    require_written(movements.rows_affected(), expected)?;
    let posted = sqlx::query(
        "INSERT INTO inventory_procurement_posted_stock
          (facility_id,receipt_id,version,item_id,stock_batch_id,stock_movement_id)
         SELECT $1,$2,$3,lot.* FROM UNNEST($4::uuid[],$5::uuid[],$6::uuid[]) AS lot",
    )
    .bind(facility)
    .bind(receipt.id)
    .bind(receipt.version)
    .bind(item_ids)
    .bind(batch_ids)
    .bind(movement_ids)
    .execute(&mut **tx)
    .await
    .map_err(lock_error)?;
    require_written(posted.rows_affected(), expected)
}
