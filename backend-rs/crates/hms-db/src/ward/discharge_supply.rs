use chrono::{DateTime, Utc};
use hms_domain::{
    clinical::{PrescriptionListItem, PrescriptionStatus},
    deployment::FeatureKey,
    discharge_supply::{
        DischargeSupplyIssueReceipt, DischargeSupplyItem, DischargeSupplyOrderReceipt,
        DischargeSupplyOriginalIssue, IssueDischargeSupplyRequest, ReviewDischargeSupplyRequest,
    },
};
use sqlx::{FromRow, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

use crate::{
    clinical::{
        lock_prescription,
        medication_access::{self as access, MedicationActor},
        prescription_courses::detail_tx,
        stock_basis,
    },
    codec,
    pharmacy::issue::{self as stock_issue, StockLotIssue},
    PgPool,
};

use super::WardCursor;

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DischargeSupplyError {
    NotFound,
    InvalidInput,
    ContextChanged,
    SourceChanged,
    AlreadyReviewed,
    AlreadyIssued,
    RequestConflict,
}

impl DischargeSupplyError {
    pub fn message(self) -> &'static str {
        match self {
            Self::NotFound => "The take-home prescription was not found.",
            Self::InvalidInput => {
                "Review the quantity, stock unit, and prescription before continuing."
            }
            Self::ContextChanged => "The prescription or discharge is no longer eligible.",
            Self::SourceChanged => {
                "The reviewed prescription or stock unit changed. Review the current prescription."
            }
            Self::AlreadyReviewed => "This prescription already has a reviewed take-home order.",
            Self::AlreadyIssued => "This prescription already has a recorded take-home issue.",
            Self::RequestConflict => "This request reference belongs to a different action.",
        }
    }
}

impl std::fmt::Display for DischargeSupplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for DischargeSupplyError {}

#[derive(Clone, Debug, FromRow)]
struct Scope {
    admission_case_id: Uuid,
    patient_id: Uuid,
    discharge_status: String,
}

#[derive(Debug, FromRow)]
struct OrderRow {
    id: Uuid,
    prescription_id: Uuid,
    item_id: Uuid,
    client_request_id: Uuid,
    quantity: i64,
    stock_unit: String,
    expected_snapshot_token: String,
    ordered_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct IssueRow {
    id: Uuid,
    client_request_id: Uuid,
    order_id: Uuid,
    location_id: Uuid,
    quantity: i64,
    stock_unit: String,
    issued_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct OriginalIssueRow {
    #[sqlx(flatten)]
    receipt: IssueRow,
    discharge_case_id: Uuid,
    prescription_id: Uuid,
    patient_id: Uuid,
    issued_by_user_id: Uuid,
}

#[derive(FromRow)]
struct SupplyRow {
    prescription_id: Uuid,
    discharge_case_id: Uuid,
    admission_case_id: Uuid,
    patient_id: Uuid,
    patient_display_name: String,
    medication_name: String,
    dose: String,
    route: String,
    frequency: String,
    prescription_status: String,
    prescribed_at: DateTime<Utc>,
    inventory_item_id: Option<Uuid>,
    inventory_item_name: Option<String>,
    inventory_stock_unit: Option<String>,
    quantity: Option<i64>,
    reviewed_stock_unit: Option<String>,
    order_id: Option<Uuid>,
    current_order: bool,
    issue_available: bool,
    issued_at: Option<DateTime<Utc>>,
}

fn item(row: SupplyRow) -> anyhow::Result<DischargeSupplyItem> {
    Ok(DischargeSupplyItem {
        prescription_id: row.prescription_id,
        discharge_case_id: row.discharge_case_id,
        admission_case_id: row.admission_case_id,
        patient_id: row.patient_id,
        patient_display_name: row.patient_display_name,
        medication_name: row.medication_name,
        dose: row.dose,
        route: row.route,
        frequency: row.frequency,
        prescription_status: codec::decode(&row.prescription_status)?,
        prescribed_at: row.prescribed_at,
        inventory_item_id: row.inventory_item_id,
        inventory_item_name: row.inventory_item_name,
        inventory_stock_unit: row.inventory_stock_unit,
        quantity: row.quantity,
        reviewed_stock_unit: row.reviewed_stock_unit,
        order_id: row.order_id,
        current_order: row.current_order,
        issue_available: row.issue_available,
        issued_at: row.issued_at,
    })
}

async fn authorize(
    tx: &mut Tx<'_>,
    actor: &mut MedicationActor,
    pharmacy: bool,
) -> anyhow::Result<()> {
    let workflow = if pharmacy {
        FeatureKey::Pharmacy
    } else {
        FeatureKey::Encounters
    };
    access::verify(
        tx,
        actor,
        &[FeatureKey::Patients, FeatureKey::Admissions, workflow],
    )
    .await
}

async fn lock_scope(tx: &mut Tx<'_>, facility: Uuid, discharge: Uuid) -> anyhow::Result<Scope> {
    sqlx::query_as(
        "SELECT d.admission_case_id, d.patient_id, d.status AS discharge_status
         FROM discharge_cases d
         JOIN admission_cases a ON a.facility_id = d.facility_id AND a.id = d.admission_case_id
             AND a.patient_id = d.patient_id
         WHERE d.facility_id = $1 AND d.id = $2 FOR SHARE OF d",
    )
    .bind(facility)
    .bind(discharge)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| DischargeSupplyError::NotFound.into())
}

async fn check_pending(
    tx: &mut Tx<'_>,
    facility: Uuid,
    scope: &Scope,
    prescription: &PrescriptionListItem,
) -> anyhow::Result<()> {
    if scope.discharge_status != "requested" || prescription.status != PrescriptionStatus::Active {
        return Err(DischargeSupplyError::ContextChanged.into());
    }
    let status: String = sqlx::query_scalar(
        "SELECT status FROM admission_cases
         WHERE facility_id = $1 AND id = $2 AND patient_id = $3 FOR SHARE",
    )
    .bind(facility)
    .bind(scope.admission_case_id)
    .bind(scope.patient_id)
    .fetch_one(&mut **tx)
    .await?;
    if status != "discharge_pending" {
        return Err(DischargeSupplyError::ContextChanged.into());
    }
    Ok(())
}

fn validate_input(request: Uuid, quantity: i64, unit: &str) -> anyhow::Result<()> {
    if request.is_nil()
        || !(1..=9_007_199_254_740_991).contains(&quantity)
        || unit.trim().is_empty()
        || unit.chars().count() > 100
    {
        return Err(DischargeSupplyError::InvalidInput.into());
    }
    Ok(())
}

async fn reserve_request(
    tx: &mut Tx<'_>,
    actor: &MedicationActor,
    kind: &str,
    request: Uuid,
) -> anyhow::Result<()> {
    let key = format!(
        "discharge_supply:{kind}:{}:{}:{request}",
        actor.identity.facility_id, actor.identity.user_id
    );
    let acquired: bool =
        sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(key)
            .fetch_one(&mut **tx)
            .await?;
    if !acquired {
        return Err(DischargeSupplyError::RequestConflict.into());
    }
    Ok(())
}

const SUPPLY_SELECT: &str = r#"
    SELECT p.id AS prescription_id, d.id AS discharge_case_id, d.admission_case_id,
           p.patient_id, pt.first_name || ' ' || pt.last_name AS patient_display_name,
           p.medication_name, p.dose, p.route, p.frequency, p.status AS prescription_status,
           p.prescribed_at, p.inventory_item_id, ii.name AS inventory_item_name,
           ii.unit AS inventory_stock_unit, o.quantity, o.stock_unit AS reviewed_stock_unit,
           o.id AS order_id,
           COALESCE(o.item_id = p.inventory_item_id AND o.stock_unit = ii.unit
                AND o.source_signature = discharge_prescription_supply_source_signature(p), false) AS current_order,
           COALESCE(d.status = 'requested' AND a.status = 'discharge_pending'
                AND ii.is_active AND NOT ii.controlled AND ii.item_type = 'medication'
                AND p.status = 'active' AND o.id IS NOT NULL AND i.id IS NULL, false) AS issue_available,
           i.issued_at
    FROM prescriptions p
    JOIN discharge_cases d
        ON d.id = p.discharge_case_id AND d.facility_id = p.facility_id AND d.patient_id = p.patient_id
    JOIN admission_cases a
        ON a.id = d.admission_case_id AND a.facility_id = d.facility_id AND a.patient_id = d.patient_id
    JOIN patients pt ON pt.id = p.patient_id AND pt.facility_id = p.facility_id
    LEFT JOIN inventory_items ii ON ii.id = p.inventory_item_id AND ii.facility_id = p.facility_id
    LEFT JOIN discharge_prescription_supply_orders o
        ON o.prescription_id = p.id AND o.facility_id = p.facility_id AND o.patient_id = p.patient_id
        AND o.discharge_case_id = d.id AND o.admission_case_id = d.admission_case_id
    LEFT JOIN discharge_prescription_supply_issues i
        ON i.supply_order_id = o.id AND i.facility_id = o.facility_id
"#;

pub async fn list(
    pool: &PgPool,
    mut actor: MedicationActor,
    pharmacy: bool,
    discharge: Option<Uuid>,
    cursor: Option<WardCursor>,
    limit: i64,
) -> anyhow::Result<Vec<DischargeSupplyItem>> {
    let facility = actor.identity.facility_id;
    let mut tx = pool.begin().await?;
    let scope = if let Some(discharge) = discharge {
        Some(lock_scope(&mut tx, facility, discharge).await?)
    } else if !pharmacy {
        return Err(DischargeSupplyError::InvalidInput.into());
    } else {
        None
    };
    authorize(&mut tx, &mut actor, pharmacy).await?;
    if let Some(scope) = scope {
        if pharmacy {
            access::local_patient(&mut tx, &actor, scope.patient_id).await?;
        } else {
            access::patient(&mut tx, &actor, scope.patient_id).await?;
        }
    }
    let mut query = QueryBuilder::<Postgres>::new(SUPPLY_SELECT);
    query.push(" WHERE p.facility_id = ").push_bind(facility);
    if let Some(discharge) = discharge {
        query.push(" AND d.id = ").push_bind(discharge);
    }
    if pharmacy && discharge.is_none() {
        query.push(
            " AND d.status = 'requested' AND a.status = 'discharge_pending' AND p.status = 'active'
              AND o.id IS NOT NULL AND i.id IS NULL AND ii.is_active AND NOT ii.controlled
              AND ii.item_type = 'medication' AND o.item_id = p.inventory_item_id AND o.stock_unit = ii.unit
              AND o.source_signature = discharge_prescription_supply_source_signature(p)",
        );
    }
    if pharmacy {
        query.push(" AND o.id IS NOT NULL");
    }
    if let Some(cursor) = cursor {
        query
            .push(" AND (p.prescribed_at, p.id) > (")
            .push_bind(cursor.occurred_at)
            .push(", ")
            .push_bind(cursor.id)
            .push(")");
    }
    query
        .push(" ORDER BY p.prescribed_at, p.id LIMIT ")
        .push_bind(limit);
    let rows = query
        .build_query_as::<SupplyRow>()
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(item)
        .collect::<anyhow::Result<_>>()?;
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(rows)
}

async fn lock_source(
    tx: &mut Tx<'_>,
    facility: Uuid,
    discharge: Uuid,
    prescription: Uuid,
) -> anyhow::Result<(PrescriptionListItem, Scope)> {
    let source = lock_prescription(tx, facility, prescription)
        .await?
        .filter(|p| p.discharge_case_id == Some(discharge))
        .ok_or(DischargeSupplyError::NotFound)?;
    let scope = lock_scope(tx, facility, discharge).await?;
    if scope.patient_id != source.patient_id {
        return Err(DischargeSupplyError::NotFound.into());
    }
    Ok((source, scope))
}

fn order_receipt(row: OrderRow, replayed: bool) -> DischargeSupplyOrderReceipt {
    DischargeSupplyOrderReceipt {
        id: row.id,
        prescription_id: row.prescription_id,
        client_request_id: row.client_request_id,
        quantity: row.quantity,
        stock_unit: row.stock_unit,
        ordered_at: row.ordered_at,
        replayed,
    }
}

pub async fn review(
    pool: &PgPool,
    mut actor: MedicationActor,
    discharge: Uuid,
    prescription: Uuid,
    input: ReviewDischargeSupplyRequest,
) -> anyhow::Result<DischargeSupplyOrderReceipt> {
    validate_input(
        input.client_request_id,
        input.quantity,
        &input.expected_stock_unit,
    )?;
    if input.expected_snapshot_token.len() != 64
        || !input
            .expected_snapshot_token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err(DischargeSupplyError::InvalidInput.into());
    }
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    let (source, scope) = lock_source(&mut tx, facility, discharge, prescription).await?;
    authorize(&mut tx, &mut actor, false).await?;
    access::patient(&mut tx, &actor, source.patient_id).await?;
    reserve_request(&mut tx, &actor, "review", input.client_request_id).await?;

    let replay: Option<OrderRow> = sqlx::query_as(
        "SELECT id, prescription_id, item_id, client_request_id, quantity, stock_unit,
                expected_snapshot_token, ordered_at
         FROM discharge_prescription_supply_orders
         WHERE facility_id = $1 AND ordered_by_user_id = $2 AND client_request_id = $3",
    )
    .bind(facility)
    .bind(user)
    .bind(input.client_request_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(replay) = replay {
        if replay.prescription_id != prescription
            || replay.quantity != input.quantity
            || replay.stock_unit != input.expected_stock_unit
            || replay.expected_snapshot_token != input.expected_snapshot_token
        {
            return Err(DischargeSupplyError::RequestConflict.into());
        }
        access::deadline(&mut tx, &actor).await?;
        tx.commit().await?;
        return Ok(order_receipt(replay, true));
    }

    check_pending(&mut tx, facility, &scope, &source).await?;
    let item = source
        .inventory_item_id
        .ok_or(DischargeSupplyError::SourceChanged)?;
    let unit = stock_basis::lock_item_unit(&mut tx, facility, item).await?;
    let detail = detail_tx(&mut tx, facility, prescription).await?;
    if unit != input.expected_stock_unit || detail.snapshot_token != input.expected_snapshot_token {
        return Err(DischargeSupplyError::SourceChanged.into());
    }

    let order: OrderRow = sqlx::query_as(
        "INSERT INTO discharge_prescription_supply_orders
         (id, facility_id, patient_id, admission_case_id, discharge_case_id, prescription_id,
          item_id, quantity, stock_unit, source_signature, expected_snapshot_token,
          ordered_by_user_id, client_request_id)
         SELECT $1, p.facility_id, p.patient_id, $2, p.discharge_case_id, p.id,
            p.inventory_item_id, $3, $4, discharge_prescription_supply_source_signature(p), $5, $6, $7
         FROM prescriptions p WHERE p.facility_id = $8 AND p.id = $9
         ON CONFLICT (prescription_id) DO NOTHING
         RETURNING id, prescription_id, item_id, client_request_id, quantity, stock_unit,
                   expected_snapshot_token, ordered_at",
    )
    .bind(Uuid::new_v4())
    .bind(scope.admission_case_id)
    .bind(input.quantity)
    .bind(&unit)
    .bind(&input.expected_snapshot_token)
    .bind(user)
    .bind(input.client_request_id)
    .bind(facility)
    .bind(prescription)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DischargeSupplyError::AlreadyReviewed)?;
    audit(
        &mut tx,
        &actor,
        "admission.discharge_supply.reviewed",
        order.id,
    )
    .await?;
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(order_receipt(order, false))
}

fn issue_receipt(row: IssueRow, replayed: bool) -> DischargeSupplyIssueReceipt {
    DischargeSupplyIssueReceipt {
        id: row.id,
        client_request_id: row.client_request_id,
        order_id: row.order_id,
        location_id: row.location_id,
        quantity: row.quantity,
        stock_unit: row.stock_unit,
        issued_at: row.issued_at,
        replayed,
    }
}

pub async fn original_issue(
    pool: &PgPool,
    mut actor: MedicationActor,
    request: Uuid,
) -> anyhow::Result<Option<DischargeSupplyOriginalIssue>> {
    if request.is_nil() {
        return Err(DischargeSupplyError::InvalidInput.into());
    }
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, true).await?;
    let row: Option<OriginalIssueRow> = sqlx::query_as(
        "SELECT i.id, i.client_request_id, i.supply_order_id AS order_id, i.location_id,
                o.quantity, o.stock_unit, i.issued_at, o.discharge_case_id, o.prescription_id,
                o.patient_id, i.issued_by_user_id
         FROM discharge_prescription_supply_issues i
         JOIN discharge_prescription_supply_orders o
           ON o.facility_id = i.facility_id AND o.id = i.supply_order_id
         JOIN discharge_cases d
           ON d.facility_id = o.facility_id AND d.id = o.discharge_case_id
           AND d.patient_id = o.patient_id AND d.admission_case_id = o.admission_case_id
         JOIN admission_cases a
           ON a.facility_id = o.facility_id AND a.id = o.admission_case_id AND a.patient_id = o.patient_id
         JOIN prescriptions p
           ON p.facility_id = o.facility_id AND p.id = o.prescription_id
           AND p.patient_id = o.patient_id AND p.discharge_case_id = o.discharge_case_id
         WHERE i.facility_id = $1 AND i.issued_by_user_id = $2 AND i.client_request_id = $3",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(request)
    .fetch_optional(&mut *tx)
    .await?;
    let result = if let Some(row) = row {
        access::local_patient(&mut tx, &actor, row.patient_id).await?;
        Some(DischargeSupplyOriginalIssue {
            discharge_case_id: row.discharge_case_id,
            prescription_id: row.prescription_id,
            issued_by_user_id: row.issued_by_user_id,
            receipt: issue_receipt(row.receipt, true),
        })
    } else {
        None
    };
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn issue(
    pool: &PgPool,
    mut actor: MedicationActor,
    discharge: Uuid,
    prescription: Uuid,
    input: IssueDischargeSupplyRequest,
) -> anyhow::Result<DischargeSupplyIssueReceipt> {
    validate_input(
        input.client_request_id,
        input.quantity,
        &input.expected_stock_unit,
    )?;
    if input.order_id.is_nil() || input.location_id.is_nil() {
        return Err(DischargeSupplyError::InvalidInput.into());
    }
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let mut tx = pool.begin().await?;
    let (source, scope) = lock_source(&mut tx, facility, discharge, prescription).await?;
    authorize(&mut tx, &mut actor, true).await?;
    access::local_patient(&mut tx, &actor, source.patient_id).await?;
    reserve_request(&mut tx, &actor, "issue", input.client_request_id).await?;

    let replay: Option<IssueRow> = sqlx::query_as(
        "SELECT i.id, i.client_request_id, i.supply_order_id AS order_id, i.location_id,
                o.quantity, o.stock_unit, i.issued_at
         FROM discharge_prescription_supply_issues i
         JOIN discharge_prescription_supply_orders o
             ON o.facility_id = i.facility_id AND o.id = i.supply_order_id
         WHERE i.facility_id = $1 AND i.issued_by_user_id = $2 AND i.client_request_id = $3
           AND o.prescription_id = $4 AND o.discharge_case_id = $5",
    )
    .bind(facility)
    .bind(user)
    .bind(input.client_request_id)
    .bind(prescription)
    .bind(discharge)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(replay) = replay {
        if replay.order_id != input.order_id
            || replay.location_id != input.location_id
            || replay.quantity != input.quantity
            || replay.stock_unit != input.expected_stock_unit
        {
            return Err(DischargeSupplyError::RequestConflict.into());
        }
        access::deadline(&mut tx, &actor).await?;
        tx.commit().await?;
        return Ok(issue_receipt(replay, true));
    }
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM discharge_prescription_supply_issues
         WHERE facility_id = $1 AND issued_by_user_id = $2 AND client_request_id = $3)",
    )
    .bind(facility)
    .bind(user)
    .bind(input.client_request_id)
    .fetch_one(&mut *tx)
    .await?;
    if used {
        return Err(DischargeSupplyError::RequestConflict.into());
    }

    check_pending(&mut tx, facility, &scope, &source).await?;
    let order: OrderRow = sqlx::query_as(
        "SELECT o.id, o.prescription_id, o.item_id, o.client_request_id, o.quantity, o.stock_unit,
                o.expected_snapshot_token, o.ordered_at
         FROM discharge_prescription_supply_orders o
         JOIN prescriptions p
             ON p.id = o.prescription_id AND p.facility_id = o.facility_id
             AND p.patient_id = o.patient_id AND p.discharge_case_id = o.discharge_case_id
             AND p.inventory_item_id = o.item_id
         WHERE o.id = $1 AND o.facility_id = $2 AND o.prescription_id = $3
           AND o.admission_case_id = $4 AND o.discharge_case_id = $5
           AND o.source_signature = discharge_prescription_supply_source_signature(p)",
    )
    .bind(input.order_id)
    .bind(facility)
    .bind(prescription)
    .bind(scope.admission_case_id)
    .bind(discharge)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DischargeSupplyError::SourceChanged)?;
    if order.quantity != input.quantity || order.stock_unit != input.expected_stock_unit {
        return Err(DischargeSupplyError::SourceChanged.into());
    }
    let issued: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM discharge_prescription_supply_issues
         WHERE facility_id = $1 AND supply_order_id = $2)",
    )
    .bind(facility)
    .bind(order.id)
    .fetch_one(&mut *tx)
    .await?;
    if issued {
        return Err(DischargeSupplyError::AlreadyIssued.into());
    }
    let unit = stock_basis::lock_item_unit(&mut tx, facility, order.item_id).await?;
    if unit != order.stock_unit {
        return Err(DischargeSupplyError::SourceChanged.into());
    }
    let lots = stock_issue::allocate_lots(
        &mut tx,
        facility,
        order.item_id,
        input.location_id,
        order.quantity,
        true,
    )
    .await?;
    access::deadline(&mut tx, &actor).await?;
    let issue = Uuid::new_v4();
    let dispense = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO pharmacy_dispenses
         (id, facility_id, patient_id, item_id, location_id, quantity, status, dispensed_by_user_id, stock_unit)
         VALUES ($1, $2, $3, $4, $5, $6, 'dispensed', $7, $8)",
    )
    .bind(dispense).bind(facility).bind(scope.patient_id).bind(order.item_id).bind(input.location_id)
    .bind(order.quantity).bind(user).bind(&order.stock_unit).execute(&mut *tx).await?;
    let issued_at: DateTime<Utc> = sqlx::query_scalar(
        "INSERT INTO discharge_prescription_supply_issues
         (id, facility_id, supply_order_id, location_id, dispense_id, issued_by_user_id, client_request_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING issued_at",
    )
    .bind(issue).bind(facility).bind(order.id).bind(input.location_id).bind(dispense).bind(user)
    .bind(input.client_request_id).fetch_one(&mut *tx).await?;
    stock_issue::apply_stock_lot_movements(
        &mut tx,
        StockLotIssue {
            facility_id: facility,
            item_id: order.item_id,
            location_id: input.location_id,
            actor_user_id: user,
            unit: &order.stock_unit,
            reason: "discharge_prescription_supply",
        },
        &lots,
    )
    .await?;
    let movements: Vec<_> = lots.iter().map(|lot| lot.stock_movement_id).collect();
    sqlx::query(
        "INSERT INTO discharge_prescription_supply_issue_lots (issue_id, position, stock_movement_id)
         SELECT $1, lot.position::integer, lot.movement_id
         FROM unnest($2::uuid[]) WITH ORDINALITY AS lot(movement_id, position)",
    )
    .bind(issue)
    .bind(movements)
    .execute(&mut *tx)
    .await?;
    audit(&mut tx, &actor, "admission.discharge_supply.issued", issue).await?;
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(issue_receipt(
        IssueRow {
            id: issue,
            client_request_id: input.client_request_id,
            order_id: order.id,
            location_id: input.location_id,
            quantity: order.quantity,
            stock_unit: order.stock_unit,
            issued_at,
        },
        false,
    ))
}

async fn audit(
    tx: &mut Tx<'_>,
    actor: &MedicationActor,
    event: &str,
    resource: Uuid,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO audit_events(id, facility_id, actor_user_id, request_id,
         event_type, resource_type, resource_id, metadata)
         VALUES ($1, $2, $3, $4, $5, 'discharge_supply', $6, '{}'::jsonb)",
    )
    .bind(Uuid::new_v4())
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(&actor.identity.request_id)
    .bind(event)
    .bind(resource)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
