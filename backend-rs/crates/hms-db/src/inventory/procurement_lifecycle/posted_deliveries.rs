use super::{header, ProcurementError};
use crate::{
    clinical::prescription_courses::check_authorization,
    inventory::read_access::{self, InventoryReadActor},
    PgPool,
};
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::inventory_procurement::ProcurementPostedLot;
use sqlx::FromRow;
use uuid::Uuid;

pub struct PostedLotCursor {
    pub posted_version: i32,
    pub item_id: Uuid,
}

#[derive(FromRow)]
struct PostedLotRow {
    receipt_id: Uuid,
    receipt_version: i32,
    posted_version: i32,
    item_id: Uuid,
    item_name: String,
    batch_number: String,
    expires_on: Option<NaiveDate>,
    quantity_received: i64,
    stock_unit: Option<String>,
    posting_recorded_at: Option<DateTime<Utc>>,
    evidence_complete: bool,
}

impl PostedLotRow {
    fn into_lot(self) -> anyhow::Result<ProcurementPostedLot> {
        if !self.evidence_complete {
            return Err(ProcurementError::EvidenceUnavailable.into());
        }
        Ok(ProcurementPostedLot {
            receipt_id: self.receipt_id,
            receipt_version: self.receipt_version,
            posted_version: self.posted_version,
            item_id: self.item_id,
            item_name: self.item_name,
            batch_number: self.batch_number,
            expires_on: self.expires_on,
            quantity_received: self.quantity_received,
            stock_unit: self.stock_unit,
            posting_recorded_at: self.posting_recorded_at,
        })
    }
}

pub async fn list_posted_deliveries(
    pool: &PgPool,
    mut actor: InventoryReadActor,
    requisition_id: Uuid,
    cursor: Option<PostedLotCursor>,
    limit: i64,
) -> anyhow::Result<Option<Vec<ProcurementPostedLot>>> {
    let mut tx = pool.begin().await?;
    let proof = read_access::authority(&mut tx, &mut actor).await?;
    if header(&mut tx, actor.facility_id, requisition_id, false)
        .await?
        .is_none()
    {
        check_authorization(&mut tx, &proof).await?;
        tx.commit().await?;
        return Ok(None);
    }

    // Every accepted root has a posted lot. The cursor can skip all lots of
    // only the cursor's receipt, so retain one extra root before paging lots.
    let rows: Vec<PostedLotRow> = sqlx::query_as(
        r#"
        WITH candidate_receipts AS MATERIALIZED (
            SELECT facility_id,requisition_id,order_id,id AS receipt_id,
                   version AS receipt_version,posted_version,posted_command_id
            FROM inventory_procurement_receipts
            WHERE facility_id=$1 AND requisition_id=$2 AND status='accepted'
              AND posted_version<=COALESCE($3::integer,2147483647)
            ORDER BY posted_version DESC,id DESC LIMIT ($5::bigint+1)
        ), page AS MATERIALIZED (
            SELECT receipt.*,lot.item_id,lot.batch_number,lot.expires_on,lot.quantity_received
            FROM candidate_receipts receipt
            JOIN inventory_procurement_receipt_lots lot
              ON (lot.facility_id,lot.requisition_id,lot.receipt_id,lot.version)
                =(receipt.facility_id,receipt.requisition_id,receipt.receipt_id,receipt.receipt_version)
            WHERE $3 IS NULL OR (receipt.posted_version,lot.item_id)<($3,$4::uuid)
            ORDER BY receipt.posted_version DESC,lot.item_id DESC LIMIT $5
        )
        SELECT page.receipt_id,page.receipt_version,page.posted_version,page.item_id,line.item_name,
               page.batch_number,page.expires_on,page.quantity_received,movement.stock_unit,
               command.recorded_at AS posting_recorded_at,
               (batch.id IS NOT NULL AND movement.id IS NOT NULL
                 AND (page.posted_command_id IS NULL OR command.client_request_id IS NOT NULL))
                 AS evidence_complete
        FROM page
        JOIN inventory_purchase_requisition_lines line USING (facility_id,requisition_id,item_id)
        JOIN inventory_procurement_orders purchase_order
          ON (purchase_order.facility_id,purchase_order.requisition_id,purchase_order.id)
            =(page.facility_id,page.requisition_id,page.order_id)
        LEFT JOIN inventory_procurement_posted_stock posting
          ON (posting.facility_id,posting.receipt_id,posting.version,posting.item_id)
            =(page.facility_id,page.receipt_id,page.receipt_version,page.item_id)
        LEFT JOIN stock_batches batch ON batch.id=posting.stock_batch_id
          AND ROW(batch.facility_id,batch.item_id,batch.location_id,batch.batch_number,batch.expires_on)
              IS NOT DISTINCT FROM ROW(page.facility_id,page.item_id,purchase_order.delivery_location_id,
                                       page.batch_number,page.expires_on)
          AND (batch.received_unit IS NULL OR batch.received_unit=line.unit)
        LEFT JOIN stock_movements movement ON movement.id=posting.stock_movement_id
          AND (movement.facility_id,movement.item_id,movement.location_id,movement.batch_id)
              =(page.facility_id,page.item_id,purchase_order.delivery_location_id,batch.id)
          AND movement.movement_type='receipt' AND movement.reason='procurement_receipt'
          AND movement.quantity=page.quantity_received AND movement.balance_after=page.quantity_received
          AND movement.created_by_user_id IS NOT NULL
          AND (movement.stock_unit IS NULL OR movement.stock_unit=line.unit)
        LEFT JOIN inventory_procurement_commands command
          ON (command.facility_id,command.requisition_id,command.client_request_id,command.actor_user_id)
            =(page.facility_id,page.requisition_id,page.posted_command_id,movement.created_by_user_id)
          AND command.reviewed_command = jsonb_build_object(
              'action','post_receipt','requisition_id',page.requisition_id,
              'expected_version',page.posted_version-1)
        ORDER BY page.posted_version DESC,page.item_id DESC
        "#,
    )
    .bind(actor.facility_id)
    .bind(requisition_id)
    .bind(cursor.as_ref().map(|cursor| cursor.posted_version))
    .bind(cursor.as_ref().map(|cursor| cursor.item_id))
    .bind(limit.clamp(1, 101))
    .fetch_all(&mut *tx)
    .await?;
    let output = rows
        .into_iter()
        .map(PostedLotRow::into_lot)
        .collect::<anyhow::Result<_>>();
    check_authorization(&mut tx, &proof).await?;
    let output = output?;
    tx.commit().await?;
    Ok(Some(output))
}
