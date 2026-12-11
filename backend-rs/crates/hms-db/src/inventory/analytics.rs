use chrono::{DateTime, Utc};
use hms_domain::inventory::PostedDispensingItem;
use sqlx::{FromRow, QueryBuilder};
use uuid::Uuid;

use super::{apply_cursor, read_access, InventoryCursor};
use crate::clinical::prescription_courses::check_authorization;

#[derive(FromRow)]
struct Posting {
    id: Uuid,
    item_name: String,
    location_name: String,
    quantity_issued: String,
    stock_unit: Option<String>,
    posted_at: DateTime<Utc>,
}

pub async fn posted_dispensing(
    pool: &crate::PgPool,
    mut actor: read_access::InventoryReadActor,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    cursor: Option<InventoryCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PostedDispensingItem>> {
    let mut tx = pool.begin().await?;
    let proof = read_access::authority(&mut tx, &mut actor).await?;
    let mut query = QueryBuilder::new(
        "SELECT movement.id, item.name AS item_name, location.name AS location_name,
               (-movement.quantity::numeric)::text AS quantity_issued, movement.stock_unit,
               movement.created_at AS posted_at
         FROM stock_movements movement
         JOIN inventory_items item
           ON item.id = movement.item_id AND item.facility_id = movement.facility_id
         JOIN storage_locations location
           ON location.id = movement.location_id AND location.facility_id = movement.facility_id
         LEFT JOIN stock_batches batch
           ON batch.id = movement.batch_id AND batch.facility_id = movement.facility_id
          AND batch.item_id = movement.item_id AND batch.location_id = movement.location_id
         WHERE (movement.batch_id IS NULL OR batch.id IS NOT NULL)
           AND movement.movement_type = 'dispense' AND movement.quantity < 0
           AND movement.facility_id = ",
    );
    query
        .push_bind(actor.facility_id)
        .push(" AND movement.created_at >= ")
        .push_bind(start)
        .push(" AND movement.created_at < ")
        .push_bind(end);
    apply_cursor(&mut query, "movement.created_at", "movement.id", cursor);
    query
        .push(" ORDER BY movement.created_at DESC, movement.id DESC LIMIT ")
        .push_bind(limit.clamp(1, 101));
    let rows = hms_observability::observe_db_query(
        "inventory.analytics.posted_dispensing",
        query.build_query_as::<Posting>().fetch_all(&mut *tx),
    )
    .await?;
    let output = rows
        .into_iter()
        .map(|row| PostedDispensingItem {
            id: row.id,
            item_name: row.item_name,
            location_name: row.location_name,
            quantity_issued: row.quantity_issued,
            stock_unit: row.stock_unit,
            posted_at: row.posted_at,
        })
        .collect();
    check_authorization(&mut tx, &proof).await?;
    tx.commit().await?;
    Ok(output)
}
