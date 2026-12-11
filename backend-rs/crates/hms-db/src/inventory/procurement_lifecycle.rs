//! Facility-scoped purchase and receipt custody, separate from legacy inventory metadata.
mod commands;
mod posted_deliveries;
pub use commands::apply;
pub use posted_deliveries::{list_posted_deliveries, PostedLotCursor};

use super::{apply_cursor, items, read_access, InventoryCursor};
use crate::{clinical::prescription_courses::check_authorization, codec, PgPool};
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::inventory_procurement::*;
use sqlx::{types::Json, FromRow, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

type Tx<'a> = Transaction<'a, Postgres>;
const MAX_LINES: usize = 100;
const SUMMARY_FIELDS: &str = "id,requesting_location_id,status,version,created_at";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProcurementError {
    Invalid,
    Busy,
    RequestConflict,
    VersionConflict,
    ReferencesUnavailable,
    ReceiptMismatch,
    ExpiredStock,
    EvidenceUnavailable,
}

impl std::fmt::Display for ProcurementError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Procurement command could not be published.")
    }
}

impl std::error::Error for ProcurementError {}

fn lock_error(error: sqlx::Error) -> anyhow::Error {
    let code = error.as_database_error().and_then(|error| error.code());
    if matches!(code.as_deref(), Some("55P03" | "40P01")) {
        ProcurementError::Busy.into()
    } else {
        error.into()
    }
}

#[derive(FromRow)]
struct SummaryRow {
    id: Uuid,
    requesting_location_id: Uuid,
    status: String,
    version: i32,
    created_at: DateTime<Utc>,
}

impl SummaryRow {
    fn summary(self) -> anyhow::Result<ProcurementSummary> {
        Ok(ProcurementSummary {
            id: self.id,
            requesting_location_id: self.requesting_location_id,
            status: codec::decode(&self.status)?,
            version: self.version,
            created_at: self.created_at,
        })
    }
}

pub async fn list(
    pool: &PgPool,
    mut actor: read_access::InventoryReadActor,
    cursor: Option<InventoryCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ProcurementSummary>> {
    let mut tx = pool.begin().await?;
    let proof = read_access::authority(&mut tx, &mut actor).await?;
    let mut query = QueryBuilder::new("SELECT ");
    query.push(SUMMARY_FIELDS);
    query.push(" FROM inventory_purchase_requisitions WHERE facility_id = ");
    query.push_bind(actor.facility_id);
    apply_cursor(&mut query, "created_at", "id", cursor);
    query.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    query.push_bind(limit.clamp(1, 101));
    let rows = query
        .build_query_as::<SummaryRow>()
        .fetch_all(&mut *tx)
        .await?;
    let output = rows
        .into_iter()
        .map(SummaryRow::summary)
        .collect::<anyhow::Result<_>>()?;
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(output)
}

pub async fn detail(
    pool: &PgPool,
    mut actor: read_access::InventoryReadActor,
    requisition_id: Uuid,
) -> anyhow::Result<Option<ProcurementCase>> {
    let mut tx = pool.begin().await?;
    let proof = read_access::authority(&mut tx, &mut actor).await?;
    let header = header(&mut tx, actor.facility_id, requisition_id, false).await?;
    let output = match header {
        Some(requisition) => Some(load_case(&mut tx, actor.facility_id, requisition).await?),
        None => None,
    };
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(output)
}

pub async fn original_receipt(
    pool: &PgPool,
    mut actor: items::InventoryItemActor,
    key: Uuid,
) -> anyhow::Result<Option<ProcurementCommandReceipt>> {
    if key.is_nil() {
        return Err(ProcurementError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    let proof = items::authority(&mut tx, &mut actor).await?;
    let result = sqlx::query_scalar::<_, Json<ProcurementCommandReceipt>>(
        "SELECT receipt FROM inventory_procurement_commands
         WHERE facility_id=$1 AND client_request_id=$2 AND actor_user_id=$3",
    )
    .bind(actor.facility_id)
    .bind(key)
    .bind(actor.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .map(|stored| stored.0);
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(result)
}

async fn header(
    tx: &mut Tx<'_>,
    facility: Uuid,
    requisition_id: Uuid,
    write: bool,
) -> anyhow::Result<Option<ProcurementSummary>> {
    let lock = if write {
        "FOR UPDATE NOWAIT"
    } else {
        "FOR SHARE NOWAIT"
    };
    sqlx::query_as::<_, SummaryRow>(&format!(
        "SELECT {SUMMARY_FIELDS} FROM inventory_purchase_requisitions
         WHERE facility_id=$1 AND id=$2 {lock}",
    ))
    .bind(facility)
    .bind(requisition_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(lock_error)?
    .map(SummaryRow::summary)
    .transpose()
}

async fn load_case(
    tx: &mut Tx<'_>,
    facility: Uuid,
    requisition: ProcurementSummary,
) -> anyhow::Result<ProcurementCase> {
    let id = requisition.id;
    let rows: Vec<(Uuid, String, String, i64, i64)> = sqlx::query_as(
        "SELECT line.item_id,line.item_name,line.unit,line.quantity,coalesce(progress.posted_quantity,0)
         FROM inventory_purchase_requisition_lines line
         LEFT JOIN inventory_procurement_delivery_progress progress
           USING (facility_id,requisition_id,item_id)
         WHERE line.facility_id=$1 AND line.requisition_id=$2 ORDER BY line.item_id LIMIT 101",
    )
    .bind(facility)
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    if !(1..=MAX_LINES).contains(&rows.len()) {
        return Err(ProcurementError::EvidenceUnavailable.into());
    }
    let mut lines = Vec::with_capacity(rows.len());
    let mut delivery_progress = Vec::with_capacity(rows.len());
    for (item_id, item_name, unit, quantity, posted_quantity) in rows {
        lines.push(ProcurementLine {
            item_id,
            item_name,
            unit,
            quantity,
        });
        delivery_progress.push(ProcurementDeliveryLine {
            item_id,
            posted_quantity,
            remaining_quantity: quantity - posted_quantity,
        });
    }
    let order = sqlx::query_as::<_, (Uuid, Uuid, String, Uuid)>(
        "SELECT id,supplier_id,supplier_name,delivery_location_id FROM inventory_procurement_orders
         WHERE facility_id=$1 AND requisition_id=$2",
    )
    .bind(facility)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .map(
        |(id, supplier_id, supplier_name, delivery_location_id)| ProcurementOrder {
            id,
            supplier_id,
            supplier_name,
            delivery_location_id,
        },
    );
    let receipt_status = match requisition.status {
        ProcurementStatus::ReceiptReview => Some("in_review"),
        ProcurementStatus::OrderSent | ProcurementStatus::Completed => Some("accepted"),
        _ => None,
    };
    let latest: Option<(Uuid, i32)> = if let Some(status) = receipt_status {
        sqlx::query_as(
            "SELECT id,version FROM inventory_procurement_receipts
             WHERE facility_id=$1 AND requisition_id=$2 AND status=$3
             ORDER BY posted_version DESC,id DESC LIMIT 1",
        )
        .bind(facility)
        .bind(id)
        .bind(status)
        .fetch_optional(&mut **tx)
        .await?
    } else {
        None
    };
    let receipt = if let Some((receipt_id, version)) = latest {
        let stored: Vec<(Uuid, String, Option<NaiveDate>, i64)> = sqlx::query_as(
            "SELECT item_id,batch_number,expires_on,quantity_received
             FROM inventory_procurement_receipt_lots
             WHERE facility_id=$1 AND receipt_id=$2 AND version=$3 ORDER BY item_id LIMIT 101",
        )
        .bind(facility)
        .bind(receipt_id)
        .bind(version)
        .fetch_all(&mut **tx)
        .await?;
        if !(1..=MAX_LINES).contains(&stored.len()) {
            return Err(ProcurementError::EvidenceUnavailable.into());
        }
        Some(ProcurementReceipt {
            id: receipt_id,
            version,
            lots: stored
                .into_iter()
                .map(|(item_id, batch_number, expires_on, quantity_received)| {
                    ProcurementReceiptLot {
                        item_id,
                        batch_number,
                        expires_on,
                        quantity_received,
                    }
                })
                .collect(),
        })
    } else {
        None
    };
    Ok(ProcurementCase {
        requisition,
        lines,
        order,
        receipt,
        delivery_progress: Some(delivery_progress),
    })
}
