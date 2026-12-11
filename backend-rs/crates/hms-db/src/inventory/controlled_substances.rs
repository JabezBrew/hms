use chrono::{DateTime, Utc};
use hms_domain::inventory::{
    ControlledDiscrepancyListItem, ControlledMovementType, ControlledSubstanceBalanceValidation,
    ControlledSubstanceRegisterEntryItem, ControlledSubstanceRegisterItem,
};
use serde_json::json;
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use super::{
    apply_cursor, apply_forward_cursor, apply_stock_delta_tx, ControlledRegisterFilters,
    InventoryCursor, NewControlledCount, NewControlledMovement,
};
use crate::codec;
use crate::PgPool;

pub mod reconciliation;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ControlledWriteError {
    InvalidWitness,
    InvalidLocation,
    BalanceReviewRequired,
    CountRequiresDedicatedCommand,
    ReconciliationRequiresApproval,
    InvalidMovementQuantity,
}
impl std::fmt::Display for ControlledWriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidWitness => "A distinct active local witness is required.",
            Self::InvalidLocation => "An active local stock location is required.",
            Self::BalanceReviewRequired => {
                "The saved register and physical stock require governed reconciliation."
            }
            Self::CountRequiresDedicatedCommand => "Record counts through the count command.",
            Self::ReconciliationRequiresApproval => "Reconciliation requires witness approval.",
            Self::InvalidMovementQuantity => "The quantity is invalid for this movement type.",
        })
    }
}
impl std::error::Error for ControlledWriteError {}

/// Canonical facility -> sorted actor/witness users -> exact actor proof.
/// Witness identity is metadata, not a separate authenticated attestation.
async fn lock_controlled_users(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility: Uuid,
    actor: Uuid,
    witness: Option<Uuid>,
) -> anyhow::Result<()> {
    if witness == Some(actor) {
        return Err(ControlledWriteError::InvalidWitness.into());
    }
    let active: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM facilities WHERE id=$1 AND is_active FOR SHARE")
            .bind(facility)
            .fetch_optional(&mut **tx)
            .await?;
    if active.is_none() {
        return Err(crate::auth::assurance::FactorError::AuthorizationExpired.into());
    }
    let mut ids = vec![actor];
    if let Some(witness) = witness {
        ids.push(witness);
    }
    ids.sort_unstable();
    let found:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM users WHERE facility_id=$1 AND id=ANY($2) AND is_active ORDER BY id FOR NO KEY UPDATE").bind(facility).bind(&ids).fetch_all(&mut **tx).await?;
    if !found.contains(&actor) {
        return Err(crate::auth::assurance::FactorError::AuthorizationExpired.into());
    }
    if found != ids {
        return Err(ControlledWriteError::InvalidWitness.into());
    }
    Ok(())
}
async fn lock_controlled_location(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility: Uuid,
    location: Uuid,
) -> anyhow::Result<()> {
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM storage_locations WHERE facility_id=$1 AND id=$2 AND is_active FOR SHARE",
    )
    .bind(facility)
    .bind(location)
    .fetch_optional(&mut **tx)
    .await?;
    if found.is_none() {
        return Err(ControlledWriteError::InvalidLocation.into());
    }
    Ok(())
}

/// The item parent is held by every public physical writer. Never infer an
/// opening ledger balance or reinterpret a divergent legacy stock history.
async fn require_coupled_controlled_stock(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility: Uuid,
    item: Uuid,
    location: Uuid,
    ledger: i64,
) -> anyhow::Result<()> {
    let coupled:bool=sqlx::query_scalar("SELECT COALESCE(sum(quantity_on_hand),0)=$4::numeric FROM stock_batches WHERE facility_id=$1 AND item_id=$2 AND location_id=$3")
        .bind(facility).bind(item).bind(location).bind(ledger).fetch_one(&mut **tx).await?;
    if !coupled {
        return Err(ControlledWriteError::BalanceReviewRequired.into());
    }
    Ok(())
}

#[derive(Clone, Debug, FromRow)]
struct ControlledRow {
    id: Uuid,
    item_id: Uuid,
    item_name: String,
    location_id: Uuid,
    location_name: String,
    movement_type: String,
    quantity_delta: i64,
    balance_after: i64,
    current_balance: i64,
    unit_of_measure: String,
    entry_count: i64,
    total_dispensed: i64,
    total_received: i64,
    total_wastage: i64,
    has_discrepancy: bool,
    discrepancy_count: i64,
    last_counted_at: Option<DateTime<Utc>>,
    witness_user_id: Option<Uuid>,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ControlledEntryRow {
    id: Uuid,
    entry_number: i64,
    entry_type: String,
    quantity: i64,
    balance_before: i64,
    balance_after: i64,
    witness_user_id: Option<Uuid>,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ControlledContextRow {
    item_id: Uuid,
    location_id: Uuid,
}

#[derive(Clone, Debug, FromRow)]
struct ControlledBalanceRow {
    current_balance: i64,
    computed_balance: i64,
}

#[derive(Clone, Debug, FromRow)]
struct ControlledDiscrepancyRow {
    id: Uuid,
    register_entry_id: Uuid,
    category: String,
    expected_balance: i64,
    actual_count: i64,
    quantity_delta: i64,
    reason: String,
    status: String,
    severity: String,
    created_at: DateTime<Utc>,
}

pub async fn list_controlled_register(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<InventoryCursor>,
    limit: i64,
    filters: ControlledRegisterFilters,
) -> anyhow::Result<Vec<ControlledSubstanceRegisterItem>> {
    let mut query = QueryBuilder::new(
        r#"
        WITH candidate_registers AS (
            SELECT csr.id,
                   csr.facility_id,
                   csr.item_id,
                   inventory_items.name AS item_name,
                   csr.location_id,
                   storage_locations.name AS location_name,
                   csr.movement_type,
                   csr.quantity_delta,
                   csr.balance_after,
                   inventory_items.unit AS unit_of_measure,
                   csr.witness_user_id,
                   csr.created_at
            FROM controlled_substance_register csr
            INNER JOIN inventory_items
                ON inventory_items.id = csr.item_id
               AND inventory_items.facility_id = csr.facility_id
            INNER JOIN storage_locations
                ON storage_locations.id = csr.location_id
               AND storage_locations.facility_id = csr.facility_id
            WHERE csr.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push(
        r#"
              AND NOT EXISTS (
                  SELECT 1
                  FROM controlled_substance_register newer
                  WHERE newer.facility_id = csr.facility_id
                    AND newer.item_id = csr.item_id
                    AND newer.location_id = csr.location_id
                    AND (newer.created_at, newer.id) > (csr.created_at, csr.id)
              )
        "#,
    );
    if let Some(pattern) = lower_like_contains_pattern(filters.search.as_deref()) {
        query.push(" AND (LOWER(inventory_items.name) LIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR storage_locations.name ILIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR LOWER(inventory_items.code) LIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }
    if let Some(location_id) = filters.location_id {
        query.push(" AND csr.location_id = ");
        query.push_bind(location_id);
    }
    if let Some(has_discrepancy) = filters.has_discrepancy {
        push_controlled_discrepancy_filter(&mut query, has_discrepancy);
    }
    if let Some(audit_due) = filters.audit_due {
        push_controlled_audit_due_filter(&mut query, audit_due);
    }
    apply_cursor(&mut query, "csr.created_at", "csr.id", cursor);
    query.push(" ORDER BY csr.created_at DESC, csr.id DESC LIMIT ");
    query.push_bind(limit);
    query.push(
        r#"
        )
        SELECT csr.id,
               csr.item_id,
               csr.item_name,
               csr.location_id,
               csr.location_name,
               csr.movement_type,
               csr.quantity_delta,
               csr.balance_after,
               csr.balance_after AS current_balance,
               csr.unit_of_measure,
               register_stats.entry_count,
               register_stats.total_dispensed,
               register_stats.total_received,
               register_stats.total_wastage,
               register_stats.discrepancy_count > 0 AS has_discrepancy,
               register_stats.discrepancy_count,
               register_stats.last_counted_at,
               csr.witness_user_id,
               csr.created_at
        FROM candidate_registers csr
        INNER JOIN LATERAL (
            SELECT count(*)::bigint AS entry_count,
                   coalesce(sum(CASE WHEN stats.movement_type = 'dispense' THEN abs(stats.quantity_delta) ELSE 0 END), 0)::bigint AS total_dispensed,
                   coalesce(sum(CASE WHEN stats.movement_type = 'receipt' THEN stats.quantity_delta ELSE 0 END), 0)::bigint AS total_received,
                   coalesce(sum(CASE WHEN stats.movement_type = 'adjustment' AND stats.quantity_delta < 0 THEN abs(stats.quantity_delta) ELSE 0 END), 0)::bigint AS total_wastage,
                   count(*) FILTER (WHERE stats.movement_type = 'count' AND stats.quantity_delta <> 0)::bigint AS discrepancy_count,
                   max(stats.created_at) FILTER (WHERE stats.movement_type = 'count') AS last_counted_at
            FROM controlled_substance_register stats
            WHERE stats.facility_id = csr.facility_id
              AND stats.item_id = csr.item_id
              AND stats.location_id = csr.location_id
        ) register_stats ON TRUE
        ORDER BY csr.created_at DESC, csr.id DESC
        "#,
    );
    let rows = hms_observability::observe_db_query(
        "inventory.controlled_register.list",
        query.build_query_as::<ControlledRow>().fetch_all(pool),
    )
    .await?;
    rows.into_iter().map(controlled_from_row).collect()
}

pub async fn get_controlled_register_entry(
    pool: &PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<ControlledSubstanceRegisterItem>> {
    fetch_controlled_by_id(pool, facility_id, id).await
}

pub async fn list_controlled_register_entries(
    pool: &PgPool,
    facility_id: Uuid,
    register_entry_id: Uuid,
    cursor: Option<InventoryCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ControlledSubstanceRegisterEntryItem>> {
    let mut query = QueryBuilder::new(
        r#"
        WITH target AS (
            SELECT register.item_id, register.location_id
            FROM controlled_substance_register AS register
            INNER JOIN inventory_items AS item
                ON item.id = register.item_id AND item.facility_id = register.facility_id
            INNER JOIN storage_locations AS location
                ON location.id = register.location_id AND location.facility_id = register.facility_id
            WHERE register.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push(" AND register.id = ");
    query.push_bind(register_entry_id);
    query.push(
        r#"
        ),
        ledger AS (
            SELECT controlled_substance_register.id,
                   row_number() OVER (
                       ORDER BY controlled_substance_register.created_at ASC,
                                controlled_substance_register.id ASC
                   )::bigint AS entry_number,
                   controlled_substance_register.movement_type AS entry_type,
                   controlled_substance_register.quantity_delta AS quantity,
                   coalesce(lag(controlled_substance_register.balance_after) OVER (
                       ORDER BY controlled_substance_register.created_at ASC,
                                controlled_substance_register.id ASC
                   ), 0)::bigint AS balance_before,
                   controlled_substance_register.balance_after,
                   controlled_substance_register.witness_user_id,
                   controlled_substance_register.created_at
            FROM controlled_substance_register
            INNER JOIN target ON target.item_id = controlled_substance_register.item_id
                AND target.location_id = controlled_substance_register.location_id
            WHERE controlled_substance_register.facility_id = "#,
    );
    query.push_bind(facility_id);
    query.push("\n        )\n        SELECT * FROM ledger WHERE TRUE");
    apply_forward_cursor(&mut query, "created_at", "id", cursor);
    query.push(" ORDER BY created_at ASC, id ASC LIMIT ");
    query.push_bind(limit);
    let rows = hms_observability::observe_db_query(
        "inventory.controlled_register.entries",
        query.build_query_as::<ControlledEntryRow>().fetch_all(pool),
    )
    .await?;
    rows.into_iter().map(controlled_entry_from_row).collect()
}

pub async fn validate_controlled_register_balance(
    pool: &PgPool,
    facility_id: Uuid,
    register_entry_id: Uuid,
) -> anyhow::Result<Option<ControlledSubstanceBalanceValidation>> {
    let Some(context) = controlled_context_by_id(pool, facility_id, register_entry_id).await?
    else {
        return Ok(None);
    };
    let row = hms_observability::observe_db_query(
        "inventory.controlled_register.validate_balance",
        sqlx::query_as::<_, ControlledBalanceRow>(
            r#"
        WITH ledger AS (
            SELECT quantity_delta, balance_after, created_at, id
            FROM controlled_substance_register
            WHERE facility_id = $1 AND item_id = $2 AND location_id = $3
        ),
        current_row AS (
            SELECT balance_after AS current_balance
            FROM ledger
            ORDER BY created_at DESC, id DESC
            LIMIT 1
        )
        SELECT coalesce((SELECT current_balance FROM current_row), 0)::bigint AS current_balance,
               coalesce((SELECT sum(quantity_delta) FROM ledger), 0)::bigint AS computed_balance
        "#,
        )
        .bind(facility_id)
        .bind(context.item_id)
        .bind(context.location_id)
        .fetch_one(pool),
    )
    .await?;

    Ok(Some(ControlledSubstanceBalanceValidation {
        register_id: register_entry_id,
        current_balance: row.current_balance,
        computed_balance: row.computed_balance,
        valid: row.current_balance == row.computed_balance,
        checked_at: chrono::Utc::now(),
    }))
}

pub async fn create_controlled_count(
    pool: &PgPool,
    count: NewControlledCount,
) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    create_controlled_count_inner(pool, count, None).await
}

pub async fn create_controlled_count_authorized(
    pool: &PgPool,
    count: NewControlledCount,
    authorization: crate::auth::assurance::BusinessFactorActor,
) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    create_controlled_count_inner(pool, count, Some(authorization)).await
}

async fn create_controlled_count_inner(
    pool: &PgPool,
    count: NewControlledCount,
    authorization: Option<crate::auth::assurance::BusinessFactorActor>,
) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    if count.actual_count < 0 {
        anyhow::bail!("controlled count cannot be negative");
    }
    if count.reason.trim().is_empty() {
        anyhow::bail!("controlled discrepancy reason is required");
    }

    let mut tx = pool.begin().await?;
    lock_controlled_users(
        &mut tx,
        count.facility_id,
        count.actor_user_id,
        Some(count.witness_user_id),
    )
    .await?;
    let privileged_deadline = if let Some(mut actor) = authorization {
        Some(
            crate::auth::assurance::require_family_business_tx(
                &mut tx,
                &mut actor,
                count.facility_id,
                count.actor_user_id,
                hms_domain::deployment::PermissionCode::ControlledSubstanceManage,
                hms_domain::deployment::FeatureKey::Inventory,
            )
            .await?,
        )
    } else {
        None
    };
    let context = controlled_context_by_id(&mut *tx, count.facility_id, count.register_entry_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("controlled register entry was not found"))?;
    sqlx::query("SELECT id FROM inventory_items WHERE facility_id=$1 AND id=$2 FOR UPDATE")
        .bind(count.facility_id)
        .bind(context.item_id)
        .fetch_one(&mut *tx)
        .await?;
    lock_controlled_location(&mut tx, count.facility_id, context.location_id).await?;
    let current_balance = current_controlled_balance(
        &mut *tx,
        count.facility_id,
        context.item_id,
        context.location_id,
    )
    .await?;
    require_coupled_controlled_stock(
        &mut tx,
        count.facility_id,
        context.item_id,
        context.location_id,
        current_balance,
    )
    .await?;
    let quantity_delta = count
        .actual_count
        .checked_sub(current_balance)
        .ok_or_else(|| anyhow::anyhow!("controlled quantity is outside the supported range"))?;
    let movement = NewControlledMovement {
        id: count.id,
        facility_id: count.facility_id,
        item_id: context.item_id,
        location_id: context.location_id,
        movement_type: ControlledMovementType::Count,
        quantity_delta,
        witness_user_id: Some(count.witness_user_id),
        actor_user_id: count.actor_user_id,
        request_id: count.request_id.clone(),
    };
    insert_controlled_movement_tx(&mut tx, movement.clone(), current_balance).await?;
    insert_controlled_movement_audit_tx(&mut tx, &movement, count.actual_count).await?;

    if quantity_delta != 0 {
        let discrepancy_id = Uuid::new_v4();
        sqlx::query(
            r#"
            INSERT INTO controlled_substance_discrepancies (
                id, facility_id, register_entry_id, category, expected_balance, actual_count,
                quantity_delta, reason, status, severity, created_by_user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'logged', 'high', $9)
            "#,
        )
        .bind(discrepancy_id)
        .bind(count.facility_id)
        .bind(count.id)
        .bind(codec::encode(count.category)?)
        .bind(current_balance)
        .bind(count.actual_count)
        .bind(quantity_delta)
        .bind(count.reason.trim())
        .bind(count.actor_user_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO audit_events (
                id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(Uuid::new_v4())
        .bind(count.facility_id)
        .bind(count.actor_user_id)
        .bind(count.request_id.clone())
        .bind("controlled_substance.discrepancy.logged")
        .bind("controlled_substance_discrepancy")
        .bind(discrepancy_id)
        .bind(json!({
            "severity": "high",
            "category": count.category,
            "expected_balance": current_balance,
            "actual_count": count.actual_count,
            "quantity_delta": quantity_delta,
        }))
        .execute(&mut *tx)
        .await?;
    }

    let result = fetch_controlled_by_id(&mut *tx, count.facility_id, count.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("created controlled count was not found"))?;
    if let Some(end) = privileged_deadline {
        crate::auth::assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    }
    tx.commit().await?;
    Ok(result)
}

pub async fn create_controlled_movement(
    pool: &PgPool,
    movement: NewControlledMovement,
) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    create_controlled_movement_inner(pool, movement, None).await
}

pub async fn create_controlled_movement_authorized(
    pool: &PgPool,
    movement: NewControlledMovement,
    authorization: crate::auth::assurance::BusinessFactorActor,
) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    create_controlled_movement_inner(pool, movement, Some(authorization)).await
}

async fn create_controlled_movement_inner(
    pool: &PgPool,
    movement: NewControlledMovement,
    authorization: Option<crate::auth::assurance::BusinessFactorActor>,
) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    let valid_quantity = match movement.movement_type {
        ControlledMovementType::Count => {
            return Err(ControlledWriteError::CountRequiresDedicatedCommand.into());
        }
        ControlledMovementType::Reconciliation => {
            return Err(ControlledWriteError::ReconciliationRequiresApproval.into());
        }
        ControlledMovementType::Receipt => movement.quantity_delta > 0,
        ControlledMovementType::Dispense => movement.quantity_delta < 0,
        ControlledMovementType::Adjustment => movement.quantity_delta != 0,
    };
    if !valid_quantity {
        return Err(ControlledWriteError::InvalidMovementQuantity.into());
    }
    let mut tx = pool.begin().await?;
    lock_controlled_users(
        &mut tx,
        movement.facility_id,
        movement.actor_user_id,
        movement.witness_user_id,
    )
    .await?;
    let privileged_deadline = if let Some(mut actor) = authorization {
        Some(
            crate::auth::assurance::require_family_business_tx(
                &mut tx,
                &mut actor,
                movement.facility_id,
                movement.actor_user_id,
                hms_domain::deployment::PermissionCode::ControlledSubstanceManage,
                hms_domain::deployment::FeatureKey::Inventory,
            )
            .await?,
        )
    } else {
        None
    };
    // Hold the physical item basis before any first-entry metadata is read.
    let controlled:Option<bool>=sqlx::query_scalar("SELECT (controlled OR item_type='controlled_substance') FROM inventory_items WHERE facility_id=$1 AND id=$2 AND is_active FOR UPDATE")
        .bind(movement.facility_id).bind(movement.item_id).fetch_optional(&mut *tx).await?;
    if controlled != Some(true) {
        anyhow::bail!("controlled register requires a controlled item");
    }
    if movement.quantity_delta < 0 && movement.witness_user_id.is_none() {
        return Err(ControlledWriteError::InvalidWitness.into());
    }
    lock_controlled_location(&mut tx, movement.facility_id, movement.location_id).await?;
    let current_balance = current_controlled_balance(
        &mut *tx,
        movement.facility_id,
        movement.item_id,
        movement.location_id,
    )
    .await?;
    require_coupled_controlled_stock(
        &mut tx,
        movement.facility_id,
        movement.item_id,
        movement.location_id,
        current_balance,
    )
    .await?;
    let next_balance = current_balance
        .checked_add(movement.quantity_delta)
        .ok_or_else(|| anyhow::anyhow!("controlled quantity is outside the supported range"))?;
    if next_balance < 0 {
        anyhow::bail!("controlled balance cannot become negative");
    }

    insert_controlled_movement_tx(&mut tx, movement.clone(), current_balance).await?;
    insert_controlled_movement_audit_tx(&mut tx, &movement, next_balance).await?;
    let result = fetch_controlled_by_id(&mut *tx, movement.facility_id, movement.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("created controlled register entry was not found"))?;
    if let Some(end) = privileged_deadline {
        crate::auth::assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    }
    tx.commit().await?;
    Ok(result)
}

async fn insert_controlled_movement_audit_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    movement: &NewControlledMovement,
    balance_after: i64,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO audit_events (
            id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(Uuid::new_v4())
    .bind(movement.facility_id)
    .bind(movement.actor_user_id)
    .bind(movement.request_id.as_deref())
    .bind("controlled_substance.movement.recorded")
    .bind("controlled_substance_register")
    .bind(movement.id)
    .bind(json!({
        "severity": "high",
        "movement_type": movement.movement_type,
        "quantity_delta": movement.quantity_delta,
        "balance_after": balance_after,
    }))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn list_controlled_discrepancies(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<InventoryCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ControlledDiscrepancyListItem>> {
    list_discrepancies(pool, facility_id, None, cursor, limit).await
}

pub async fn list_controlled_register_discrepancies(
    pool: &PgPool,
    facility_id: Uuid,
    register_id: Uuid,
    cursor: Option<InventoryCursor>,
    limit: i64,
) -> anyhow::Result<Option<Vec<ControlledDiscrepancyListItem>>> {
    let Some(register) = controlled_context_by_id(pool, facility_id, register_id).await? else {
        return Ok(None);
    };
    list_discrepancies(pool, facility_id, Some(register), cursor, limit)
        .await
        .map(Some)
}

async fn list_discrepancies(
    pool: &PgPool,
    facility_id: Uuid,
    register: Option<ControlledContextRow>,
    cursor: Option<InventoryCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ControlledDiscrepancyListItem>> {
    let mut query = QueryBuilder::new(
        r#"
        SELECT discrepancy.id, discrepancy.register_entry_id, discrepancy.category,
               discrepancy.expected_balance, discrepancy.actual_count, discrepancy.quantity_delta,
               discrepancy.reason, discrepancy.status, discrepancy.severity, discrepancy.created_at
        FROM controlled_substance_discrepancies AS discrepancy
        INNER JOIN controlled_substance_register AS register
            ON register.id = discrepancy.register_entry_id
           AND register.facility_id = discrepancy.facility_id
        INNER JOIN inventory_items AS item
            ON item.id = register.item_id AND item.facility_id = register.facility_id
        INNER JOIN storage_locations AS location
            ON location.id = register.location_id AND location.facility_id = register.facility_id
        WHERE discrepancy.facility_id =
        "#,
    );
    query.push_bind(facility_id);
    if let Some(register) = register {
        query
            .push(" AND register.item_id = ")
            .push_bind(register.item_id)
            .push(" AND register.location_id = ")
            .push_bind(register.location_id);
    }
    apply_cursor(
        &mut query,
        "discrepancy.created_at",
        "discrepancy.id",
        cursor,
    );
    query.push(" ORDER BY discrepancy.created_at DESC, discrepancy.id DESC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<ControlledDiscrepancyRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(discrepancy_from_row).collect()
}

async fn insert_controlled_movement_tx(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    movement: NewControlledMovement,
    current_balance: i64,
) -> anyhow::Result<()> {
    let next_balance = current_balance
        .checked_add(movement.quantity_delta)
        .ok_or_else(|| anyhow::anyhow!("controlled quantity is outside the supported range"))?;
    if next_balance < 0 {
        anyhow::bail!("controlled balance cannot become negative");
    }
    hms_observability::observe_db_query(
        "inventory.controlled_register.insert_movement",
        sqlx::query(
            r#"
            INSERT INTO controlled_substance_register (
                id, facility_id, item_id, location_id, movement_type, quantity_delta,
                balance_after, witness_user_id, created_by_user_id, created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, clock_timestamp())
            "#,
        )
        .bind(movement.id)
        .bind(movement.facility_id)
        .bind(movement.item_id)
        .bind(movement.location_id)
        .bind(codec::encode(movement.movement_type)?)
        .bind(movement.quantity_delta)
        .bind(next_balance)
        .bind(movement.witness_user_id)
        .bind(movement.actor_user_id)
        .execute(&mut **tx),
    )
    .await?;
    apply_stock_delta_tx(
        tx,
        movement.facility_id,
        movement.item_id,
        movement.location_id,
        movement.quantity_delta,
        "controlled_substance_register",
        movement.actor_user_id,
    )
    .await
}

async fn current_controlled_balance<'e, E>(
    executor: E,
    facility_id: Uuid,
    item_id: Uuid,
    location_id: Uuid,
) -> anyhow::Result<i64>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    Ok(hms_observability::observe_db_query(
        "inventory.controlled_register.current_balance",
        sqlx::query_scalar::<_, i64>(
            r#"
        SELECT balance_after
        FROM controlled_substance_register
        WHERE facility_id = $1 AND item_id = $2 AND location_id = $3
        ORDER BY created_at DESC, id DESC
        LIMIT 1
        "#,
        )
        .bind(facility_id)
        .bind(item_id)
        .bind(location_id)
        .fetch_optional(executor),
    )
    .await?
    .unwrap_or(0))
}

async fn fetch_controlled_by_id<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<ControlledSubstanceRegisterItem>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = controlled_query();
    query.push(" WHERE controlled_substance_register.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND controlled_substance_register.id = ");
    query.push_bind(id);
    hms_observability::observe_db_query(
        "inventory.controlled_register.fetch_by_id",
        query
            .build_query_as::<ControlledRow>()
            .fetch_optional(executor),
    )
    .await?
    .map(controlled_from_row)
    .transpose()
}

async fn controlled_context_by_id<'e, E>(
    executor: E,
    facility_id: Uuid,
    id: Uuid,
) -> anyhow::Result<Option<ControlledContextRow>>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    hms_observability::observe_db_query(
        "inventory.controlled_register.context_by_id",
        sqlx::query_as::<_, ControlledContextRow>(
            r#"
        SELECT register.item_id, register.location_id
        FROM controlled_substance_register AS register
        INNER JOIN inventory_items AS item
            ON item.id = register.item_id AND item.facility_id = register.facility_id
        INNER JOIN storage_locations AS location
            ON location.id = register.location_id AND location.facility_id = register.facility_id
        WHERE register.facility_id = $1 AND register.id = $2
        "#,
        )
        .bind(facility_id)
        .bind(id)
        .fetch_optional(executor),
    )
    .await
    .map_err(Into::into)
}

fn controlled_query() -> QueryBuilder<'static, Postgres> {
    QueryBuilder::new(
        r#"
        SELECT controlled_substance_register.id,
               controlled_substance_register.item_id,
               inventory_items.name AS item_name,
               controlled_substance_register.location_id,
               storage_locations.name AS location_name,
               controlled_substance_register.movement_type,
               controlled_substance_register.quantity_delta,
               controlled_substance_register.balance_after,
               (
                   SELECT latest.balance_after
                   FROM controlled_substance_register AS latest
                   WHERE latest.facility_id = controlled_substance_register.facility_id
                     AND latest.item_id = controlled_substance_register.item_id
                     AND latest.location_id = controlled_substance_register.location_id
                   ORDER BY latest.created_at DESC, latest.id DESC
                   LIMIT 1
               ) AS current_balance,
               inventory_items.unit AS unit_of_measure,
               (
                   SELECT count(*)::bigint
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
               ) AS entry_count,
               (
                   SELECT coalesce(sum(abs(stats.quantity_delta)), 0)::bigint
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
                     AND stats.movement_type = 'dispense'
               ) AS total_dispensed,
               (
                   SELECT coalesce(sum(stats.quantity_delta), 0)::bigint
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
                     AND stats.movement_type = 'receipt'
               ) AS total_received,
               (
                   SELECT coalesce(sum(abs(stats.quantity_delta)), 0)::bigint
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
                     AND stats.movement_type = 'adjustment'
                     AND stats.quantity_delta < 0
               ) AS total_wastage,
               (
                   SELECT count(*)::bigint
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
                     AND stats.movement_type = 'count'
                     AND stats.quantity_delta <> 0
               ) > 0 AS has_discrepancy,
               (
                   SELECT count(*)::bigint
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
                     AND stats.movement_type = 'count'
                     AND stats.quantity_delta <> 0
               ) AS discrepancy_count,
               (
                   SELECT max(stats.created_at)
                   FROM controlled_substance_register AS stats
                   WHERE stats.facility_id = controlled_substance_register.facility_id
                     AND stats.item_id = controlled_substance_register.item_id
                     AND stats.location_id = controlled_substance_register.location_id
                     AND stats.movement_type = 'count'
               ) AS last_counted_at,
               controlled_substance_register.witness_user_id,
               controlled_substance_register.created_at
        FROM controlled_substance_register
        INNER JOIN inventory_items
            ON inventory_items.id = controlled_substance_register.item_id
           AND inventory_items.facility_id = controlled_substance_register.facility_id
        INNER JOIN storage_locations
            ON storage_locations.id = controlled_substance_register.location_id
           AND storage_locations.facility_id = controlled_substance_register.facility_id
        "#,
    )
}

fn controlled_from_row(row: ControlledRow) -> anyhow::Result<ControlledSubstanceRegisterItem> {
    let _ = row.last_counted_at;
    Ok(ControlledSubstanceRegisterItem {
        id: row.id,
        item_id: row.item_id,
        item_name: row.item_name,
        location_id: row.location_id,
        location_name: row.location_name,
        movement_type: codec::decode(&row.movement_type)?,
        quantity_delta: row.quantity_delta,
        balance_after: row.balance_after,
        current_balance: row.current_balance,
        unit_of_measure: row.unit_of_measure,
        entry_count: row.entry_count,
        total_dispensed: row.total_dispensed,
        total_received: row.total_received,
        total_wastage: row.total_wastage,
        has_discrepancy: row.has_discrepancy,
        discrepancy_count: row.discrepancy_count,
        witness_user_id: row.witness_user_id,
        created_at: row.created_at,
    })
}

fn controlled_entry_from_row(
    row: ControlledEntryRow,
) -> anyhow::Result<ControlledSubstanceRegisterEntryItem> {
    Ok(ControlledSubstanceRegisterEntryItem {
        id: row.id,
        entry_number: row.entry_number,
        entry_type: codec::decode(&row.entry_type)?,
        quantity: row.quantity,
        balance_before: row.balance_before,
        balance_after: row.balance_after,
        witness_user_id: row.witness_user_id,
        created_at: row.created_at,
    })
}

fn like_contains_pattern(search: Option<&str>) -> Option<String> {
    let trimmed = search?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let escaped = trimmed
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    Some(format!("%{escaped}%"))
}

fn lower_like_contains_pattern(search: Option<&str>) -> Option<String> {
    like_contains_pattern(search).map(|pattern| pattern.to_lowercase())
}

fn push_controlled_discrepancy_filter(
    query: &mut QueryBuilder<'_, Postgres>,
    has_discrepancy: bool,
) {
    query.push(" AND ");
    if !has_discrepancy {
        query.push("NOT ");
    }
    query.push(
        r#"EXISTS (
            SELECT 1
            FROM controlled_substance_register discrepancy
            WHERE discrepancy.facility_id = csr.facility_id
              AND discrepancy.item_id = csr.item_id
              AND discrepancy.location_id = csr.location_id
              AND discrepancy.movement_type = 'count'
              AND discrepancy.quantity_delta <> 0
        )"#,
    );
}

fn push_controlled_audit_due_filter(query: &mut QueryBuilder<'_, Postgres>, audit_due: bool) {
    query.push(" AND ");
    if audit_due {
        query.push("NOT ");
    }
    query.push(
        r#"EXISTS (
            SELECT 1
            FROM controlled_substance_register count_entry
            WHERE count_entry.facility_id = csr.facility_id
              AND count_entry.item_id = csr.item_id
              AND count_entry.location_id = csr.location_id
              AND count_entry.movement_type = 'count'
              AND count_entry.created_at >= now() - INTERVAL '7 days'
        )"#,
    );
}

fn discrepancy_from_row(
    row: ControlledDiscrepancyRow,
) -> anyhow::Result<ControlledDiscrepancyListItem> {
    Ok(ControlledDiscrepancyListItem {
        id: row.id,
        register_entry_id: row.register_entry_id,
        category: codec::decode(&row.category)?,
        expected_balance: row.expected_balance,
        actual_count: row.actual_count,
        quantity_delta: row.quantity_delta,
        reason: row.reason,
        status: row.status,
        severity: row.severity,
        created_at: row.created_at,
    })
}
