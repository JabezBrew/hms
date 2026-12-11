//! Physical stock allocation and immutable evidence for reviewed pharmacy issues.
use anyhow::Context;
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::pharmacy::{PharmacyIssueReceipt, PharmacyIssuedLot};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use super::{DispenseFulfillmentCommand, ReviewedFulfillmentIssue};

const MAX_LOTS: usize = 100;

#[derive(FromRow)]
struct StockBatch {
    id: Uuid,
    batch_number: String,
    expires_on: Option<NaiveDate>,
    quantity_on_hand: i64,
}

#[derive(FromRow)]
pub(super) struct SavedIssue {
    pub id: Uuid,
    pub fulfillment_id: Uuid,
    pub actor_user_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub client_request_id: Uuid,
    pub dose_count: i32,
    pub requested_dose_count: i32,
    pub dispensed_dose_count_after: i32,
    pub stock_units_per_dose: i64,
    pub stock_quantity: i64,
    pub stock_unit: String,
    pub recorded_at: DateTime<Utc>,
}

impl SavedIssue {
    pub fn acknowledge(
        &self,
        lots: Vec<PharmacyIssuedLot>,
        replayed: bool,
    ) -> PharmacyIssueReceipt {
        PharmacyIssueReceipt {
            issue_id: self.id,
            client_request_id: self.client_request_id,
            location_id: self.location_id,
            recorded_at: self.recorded_at,
            lots,
            replayed,
        }
    }

    pub fn matches(
        &self,
        command: &DispenseFulfillmentCommand,
        review: &ReviewedFulfillmentIssue,
    ) -> bool {
        self.fulfillment_id == command.fulfillment_id
            && self.actor_user_id == command.actor_user_id
            && self.item_id == command.item_id
            && self.location_id == command.location_id
            && i64::from(self.dose_count) == command.quantity
            && self.stock_unit == review.policy.stock_unit
            && self.stock_units_per_dose == review.policy.stock_units_per_dose
    }
}

pub(super) async fn lock_command(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    request: Uuid,
) -> anyhow::Result<()> {
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text, 214048))",
    )
    .bind(facility)
    .bind(request)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(super) async fn saved_issue(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    request: Uuid,
) -> anyhow::Result<Option<SavedIssue>> {
    Ok(sqlx::query_as(
        "SELECT id, fulfillment_id, actor_user_id, item_id, location_id, client_request_id,
                dose_count, requested_dose_count, dispensed_dose_count_after, stock_units_per_dose,
                stock_quantity, stock_unit, recorded_at
         FROM pharmacy_fulfillment_issues WHERE facility_id = $1 AND client_request_id = $2",
    )
    .bind(facility)
    .bind(request)
    .fetch_optional(&mut **tx)
    .await?)
}

pub(super) async fn saved_lots(
    tx: &mut Transaction<'_, Postgres>,
    issue: Uuid,
) -> anyhow::Result<Vec<PharmacyIssuedLot>> {
    let rows = sqlx::query_as::<_, (Uuid, String, Option<NaiveDate>, i64, i64, Uuid)>(
        "SELECT batch_id, batch_number, expires_on, quantity, balance_after, stock_movement_id
         FROM pharmacy_fulfillment_issue_lots WHERE issue_id = $1 ORDER BY sequence_number",
    )
    .bind(issue)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(batch_id, batch_number, expires_on, quantity, balance_after, stock_movement_id)| {
                PharmacyIssuedLot {
                    batch_id,
                    batch_number,
                    expires_on,
                    quantity,
                    balance_after,
                    stock_movement_id,
                }
            },
        )
        .collect())
}

pub(crate) async fn allocate_lots(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    item: Uuid,
    location: Uuid,
    quantity: i64,
    reviewed: bool,
) -> anyhow::Result<Vec<PharmacyIssuedLot>> {
    if quantity <= 0 {
        anyhow::bail!("quantity_must_be_positive");
    }
    let location = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM storage_locations WHERE facility_id = $1 AND id = $2 AND is_active FOR SHARE",
    )
    .bind(facility)
    .bind(location)
    .fetch_optional(&mut **tx)
    .await?;
    let location = location.context("dispensing_location_not_actionable")?;

    let query = if reviewed {
        // Lock only the FEFO prefix covering the requested physical amount.
        // The capped window uses numeric sums, so large balances cannot overflow.
        r#"
        WITH eligible AS (
            SELECT id, sum(quantity_on_hand) OVER (ORDER BY expires_on ASC NULLS LAST, received_at, id)
                - quantity_on_hand AS prior_quantity
            FROM (
                SELECT id, quantity_on_hand, expires_on, received_at
                FROM stock_batches
                WHERE facility_id = $1 AND item_id = $2 AND location_id = $3 AND quantity_on_hand > 0
                  AND (expires_on IS NULL OR expires_on >= (clock_timestamp() AT TIME ZONE 'UTC')::date)
                ORDER BY expires_on ASC NULLS LAST, received_at, id LIMIT 101
            ) AS candidates
        )
        SELECT b.id, b.batch_number, b.expires_on, b.quantity_on_hand
        FROM stock_batches b JOIN eligible e ON e.id = b.id
        WHERE e.prior_quantity < $4::bigint
        ORDER BY b.expires_on ASC NULLS LAST, b.received_at, b.id
        FOR UPDATE OF b
        "#
    } else {
        r#"
        SELECT id, batch_number, expires_on, quantity_on_hand
        FROM stock_batches
        WHERE facility_id = $1 AND item_id = $2 AND location_id = $3 AND quantity_on_hand >= $4
          AND (expires_on IS NULL OR expires_on >= (clock_timestamp() AT TIME ZONE 'UTC')::date)
        ORDER BY expires_on ASC NULLS LAST, received_at, id LIMIT 1 FOR UPDATE
        "#
    };
    let batches = sqlx::query_as::<_, StockBatch>(query)
        .bind(facility)
        .bind(item)
        .bind(location)
        .bind(quantity)
        .fetch_all(&mut **tx)
        .await?;
    let at: NaiveDate = sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date")
        .fetch_one(&mut **tx)
        .await?;
    let cap_reached = batches.len() > MAX_LOTS;
    let mut remaining = quantity;
    let mut lots = Vec::new();
    for batch in batches.into_iter().take(MAX_LOTS) {
        if batch.quantity_on_hand <= 0 || batch.expires_on.is_some_and(|date| date < at) {
            continue;
        }
        let allocated = remaining.min(batch.quantity_on_hand);
        remaining -= allocated;
        lots.push(PharmacyIssuedLot {
            batch_id: batch.id,
            batch_number: batch.batch_number,
            expires_on: batch.expires_on,
            quantity: allocated,
            balance_after: batch.quantity_on_hand - allocated,
            stock_movement_id: Uuid::new_v4(),
        });
        if remaining == 0 {
            return Ok(lots);
        }
    }
    if cap_reached {
        anyhow::bail!("pharmacy_issue_lot_limit");
    }
    anyhow::bail!("insufficient_stock")
}

pub(super) async fn apply_lot_movements(
    tx: &mut Transaction<'_, Postgres>,
    command: &DispenseFulfillmentCommand,
    unit: &str,
    lots: &[PharmacyIssuedLot],
) -> anyhow::Result<()> {
    apply_stock_lot_movements(
        tx,
        StockLotIssue {
            facility_id: command.facility_id,
            item_id: command.item_id,
            location_id: command.location_id,
            actor_user_id: command.actor_user_id,
            unit,
            reason: "pharmacy_fulfillment",
        },
        lots,
    )
    .await
}

pub(crate) struct StockLotIssue<'a> {
    pub facility_id: Uuid,
    pub item_id: Uuid,
    pub location_id: Uuid,
    pub actor_user_id: Uuid,
    pub unit: &'a str,
    pub reason: &'static str,
}

pub(crate) async fn apply_stock_lot_movements(
    tx: &mut Transaction<'_, Postgres>,
    stock: StockLotIssue<'_>,
    lots: &[PharmacyIssuedLot],
) -> anyhow::Result<()> {
    let batches: Vec<_> = lots.iter().map(|lot| lot.batch_id).collect();
    let balances: Vec<_> = lots.iter().map(|lot| lot.balance_after).collect();
    let quantities: Vec<_> = lots.iter().map(|lot| -lot.quantity).collect();
    let movements: Vec<_> = lots.iter().map(|lot| lot.stock_movement_id).collect();
    let count = sqlx::query(
        "UPDATE stock_batches b SET quantity_on_hand = lot.balance_after, updated_at = now()
         FROM unnest($4::uuid[], $5::bigint[]) AS lot(batch_id, balance_after)
         WHERE b.facility_id = $1 AND b.item_id = $2 AND b.location_id = $3 AND b.id = lot.batch_id
            AND (b.received_unit IS NULL OR b.received_unit = $6)",
    )
    .bind(stock.facility_id)
    .bind(stock.item_id)
    .bind(stock.location_id)
    .bind(&batches)
    .bind(&balances)
    .bind(stock.unit)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    if count != lots.len() as u64 {
        anyhow::bail!("pharmacy_issue_stock_changed");
    }
    sqlx::query(
        "INSERT INTO stock_movements (id, facility_id, item_id, batch_id, location_id,
                movement_type, quantity, balance_after, reason, created_by_user_id, stock_unit)
         SELECT lot.id, $1, $2, lot.batch_id, $3, 'dispense', lot.quantity, lot.balance_after,
                $6, $4, $5
         FROM unnest($7::uuid[], $8::uuid[], $9::bigint[], $10::bigint[]) AS lot(id, batch_id, quantity, balance_after)",
    )
    .bind(stock.facility_id).bind(stock.item_id).bind(stock.location_id)
    .bind(stock.actor_user_id).bind(stock.unit).bind(stock.reason)
    .bind(&movements).bind(&batches).bind(&quantities).bind(&balances)
    .execute(&mut **tx).await?;
    Ok(())
}

pub(super) async fn publish_receipt(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    saved: &SavedIssue,
    lots: Vec<PharmacyIssuedLot>,
) -> anyhow::Result<PharmacyIssueReceipt> {
    let batches: Vec<_> = lots.iter().map(|lot| lot.batch_id).collect();
    let numbers: Vec<_> = lots.iter().map(|lot| lot.batch_number.as_str()).collect();
    let expiries: Vec<_> = lots.iter().map(|lot| lot.expires_on).collect();
    let quantities: Vec<_> = lots.iter().map(|lot| lot.quantity).collect();
    let balances: Vec<_> = lots.iter().map(|lot| lot.balance_after).collect();
    let movements: Vec<_> = lots.iter().map(|lot| lot.stock_movement_id).collect();
    sqlx::query(
        "INSERT INTO pharmacy_fulfillment_issue_lots
            (issue_id, sequence_number, batch_id, batch_number, expires_on, quantity, balance_after, stock_movement_id)
         SELECT $1, lot.sequence_number, lot.batch_id, lot.batch_number, lot.expires_on,
                lot.quantity, lot.balance_after, lot.stock_movement_id
         FROM unnest($2::uuid[], $3::text[], $4::date[], $5::bigint[], $6::bigint[], $7::uuid[])
         WITH ORDINALITY AS lot(batch_id, batch_number, expires_on, quantity, balance_after, stock_movement_id, sequence_number)",
    )
    .bind(saved.id).bind(&batches).bind(&numbers).bind(&expiries).bind(&quantities)
    .bind(&balances).bind(&movements).execute(&mut **tx).await?;
    sqlx::query(
        "INSERT INTO pharmacy_fulfillment_issues (id, facility_id, fulfillment_id, actor_user_id,
                item_id, location_id, client_request_id, dose_count, requested_dose_count,
                dispensed_dose_count_after, stock_units_per_dose, stock_quantity, stock_unit, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
    )
    .bind(saved.id).bind(facility).bind(saved.fulfillment_id).bind(saved.actor_user_id)
    .bind(saved.item_id).bind(saved.location_id).bind(saved.client_request_id).bind(saved.dose_count)
    .bind(saved.requested_dose_count).bind(saved.dispensed_dose_count_after).bind(saved.stock_units_per_dose)
    .bind(saved.stock_quantity).bind(&saved.stock_unit).bind(saved.recorded_at)
    .execute(&mut **tx).await.context("pharmacy issue evidence could not be published")?;
    Ok(saved.acknowledge(lots, false))
}
