use crate::governed;
use chrono::{Days, NaiveDate};
use hms_db::{
    inventory::{
        create_batch, create_transfer, get_transfer,
        items::InventoryItemActor,
        transfers::{apply_transfer_command, get_transfer_command, TransferCommandError},
        NewStockBatch, NewStockTransfer,
    },
    provision::{
        DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID, DEFAULT_MAIN_STORE_ID, DEFAULT_PHARMACY_STORE_ID,
    },
    test_support::TestDb,
};
use hms_domain::inventory::{
    StockTransferAction as Action, StockTransferCommandRequest as Command, TransferStatus as Status,
};
use uuid::Uuid;

struct Fixture {
    db: TestDb,
    actor: InventoryItemActor,
    item: Uuid,
    source: Uuid,
    destination: Uuid,
    unit: String,
    today: NaiveDate,
}

impl Fixture {
    async fn new() -> Self {
        let db = TestDb::hospital().await.unwrap();
        let mut actor = governed::actor(db.pool(), db.facility_id()).await;
        actor.authorization.ordinary_reauth_required = false;
        let item = Uuid::from_u128(DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID);
        let unit = sqlx::query_scalar("SELECT unit FROM inventory_items WHERE id=$1")
            .bind(item)
            .fetch_one(db.pool())
            .await
            .unwrap();
        let today = sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date")
            .fetch_one(db.pool())
            .await
            .unwrap();
        Self {
            db,
            actor,
            item,
            unit,
            today,
            source: Uuid::from_u128(DEFAULT_MAIN_STORE_ID),
            destination: Uuid::from_u128(DEFAULT_PHARMACY_STORE_ID),
        }
    }

    async fn request(&self, quantity: i64) -> Uuid {
        create_transfer(
            self.db.pool(),
            NewStockTransfer {
                expected_unit: self.unit.clone(),
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                item_id: self.item,
                from_location_id: self.source,
                to_location_id: self.destination,
                quantity,
                actor_user_id: self.db.owner_user_id(),
            },
        )
        .await
        .unwrap()
        .id
    }

    async fn lot(&self, name: &str, expiry: Option<NaiveDate>, quantity: i64) -> Uuid {
        create_batch(
            self.db.pool(),
            NewStockBatch {
                expected_unit: self.unit.clone(),
                authorization: None,
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                item_id: self.item,
                location_id: self.source,
                batch_number: name.into(),
                expires_on: expiry,
                quantity_received: quantity,
                actor_user_id: self.db.owner_user_id(),
            },
        )
        .await
        .unwrap()
        .id
    }

    async fn balance(&self, id: Uuid) -> i64 {
        sqlx::query_scalar("SELECT quantity_on_hand FROM stock_batches WHERE id=$1")
            .bind(id)
            .fetch_one(self.db.pool())
            .await
            .unwrap()
    }

    async fn destination_stock(&self) -> Vec<(String, Option<NaiveDate>, i64)> {
        sqlx::query_as("SELECT batch_number,expires_on,quantity_on_hand FROM stock_batches
                        WHERE facility_id=$1 AND location_id=$2 AND item_id=$3 ORDER BY batch_number")
            .bind(self.db.facility_id()).bind(self.destination).bind(self.item)
            .fetch_all(self.db.pool()).await.unwrap()
    }

    async fn command(
        &self,
        transfer: Uuid,
        action: Action,
        status: Status,
    ) -> anyhow::Result<Option<hms_domain::inventory::StockTransferCommandReceipt>> {
        apply_transfer_command(
            self.db.pool(),
            self.actor.clone(),
            transfer,
            command(action, status),
        )
        .await
    }

    async fn status(&self, transfer: Uuid) -> Status {
        get_transfer(self.db.pool(), self.db.facility_id(), transfer)
            .await
            .unwrap()
            .unwrap()
            .status
    }
}

fn command(action: Action, expected_status: Status) -> Command {
    Command {
        client_request_id: Uuid::new_v4(),
        action,
        expected_status,
    }
}

#[tokio::test]
async fn transfer_custody_conserves_fefo_lots_and_exact_replay_after_receipt() {
    let f = Fixture::new().await;
    let pool = f.db.pool();
    let soon = f.today.checked_add_days(Days::new(3)).unwrap();
    let later = f.today.checked_add_days(Days::new(10)).unwrap();
    let late_batch = f.lot("SYN-TRANSFER-B", Some(later), 8).await;
    let soon_batch = f.lot("SYN-TRANSFER-A", Some(soon), 3).await;
    let dateless = f.lot("SYN-TRANSFER-C", None, 30).await;
    let elapsed = f
        .lot(
            "SYN-TRANSFER-EXPIRED",
            f.today.checked_sub_days(Days::new(1)),
            40,
        )
        .await;
    let transfer = f.request(7).await;
    assert!(f.destination_stock().await.is_empty());
    assert_eq!(
        f.command(transfer, Action::Approve, Status::Requested)
            .await
            .unwrap()
            .unwrap()
            .status,
        Status::Approved
    );
    assert_eq!(f.balance(soon_batch).await, 3);

    let dispatch = command(Action::Dispatch, Status::Approved);
    let outbound = apply_transfer_command(pool, f.actor.clone(), transfer, dispatch.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(outbound.status, Status::InTransit);
    assert_eq!(f.balance(soon_batch).await, 0);
    assert_eq!(f.balance(late_batch).await, 4);
    assert_eq!(f.balance(dateless).await, 30);
    assert_eq!(f.balance(elapsed).await, 40);
    assert!(f.destination_stock().await.is_empty());
    assert_eq!(
        f.command(transfer, Action::Cancel, Status::InTransit)
            .await
            .unwrap_err()
            .downcast_ref::<TransferCommandError>(),
        Some(&TransferCommandError::StatusConflict)
    );
    let inbound = f
        .command(transfer, Action::Receive, Status::InTransit)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(inbound.status, Status::Completed);
    assert_eq!(
        f.destination_stock().await,
        vec![
            ("SYN-TRANSFER-A".to_owned(), Some(soon), 3),
            ("SYN-TRANSFER-B".to_owned(), Some(later), 4),
        ]
    );
    assert_eq!(
        apply_transfer_command(pool, f.actor.clone(), transfer, dispatch.clone())
            .await
            .unwrap(),
        Some(outbound.clone())
    );
    assert_eq!(
        get_transfer_command(pool, f.actor.clone(), dispatch.client_request_id)
            .await
            .unwrap(),
        Some(outbound)
    );
    let mut changed_intent = dispatch;
    changed_intent.action = Action::Cancel;
    assert_eq!(
        apply_transfer_command(pool, f.actor.clone(), transfer, changed_intent)
            .await
            .unwrap_err()
            .downcast_ref::<TransferCommandError>(),
        Some(&TransferCommandError::RequestConflict)
    );
    let moves: Vec<(i64, i64, String, String, String)> = sqlx::query_as(
        "SELECT outgoing.quantity,incoming.quantity,outgoing.stock_unit,incoming.stock_unit,destination.received_unit
         FROM stock_transfer_dispatch_allocations d
         JOIN stock_transfer_receipt_allocations r USING(transfer_id,allocation_no)
         JOIN stock_movements outgoing ON outgoing.id=d.out_movement_id
         JOIN stock_movements incoming ON incoming.id=r.in_movement_id
         JOIN stock_batches destination ON destination.id=r.destination_batch_id
         WHERE d.transfer_id=$1 ORDER BY d.allocation_no",
    )
    .bind(transfer)
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(
        moves,
        vec![
            (-3, 3, f.unit.clone(), f.unit.clone(), f.unit.clone()),
            (-4, 4, f.unit.clone(), f.unit.clone(), f.unit.clone()),
        ]
    );
    assert!(sqlx::query("UPDATE stock_movements SET quantity=0 WHERE id=(
        SELECT out_movement_id FROM stock_transfer_dispatch_allocations WHERE transfer_id=$1 AND allocation_no=1)")
        .bind(transfer).execute(pool).await.is_err());
    assert!(
        sqlx::query("DELETE FROM stock_transfer_receipt_allocations WHERE transfer_id=$1")
            .bind(transfer)
            .execute(pool)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn transfer_custody_rolls_back_stock_and_command_when_audit_refuses() {
    let f = Fixture::new().await;
    let pool = f.db.pool();
    let batch = f.lot("SYN-TRANSFER-AUDIT", None, 4).await;
    let transfer = f.request(4).await;
    f.command(transfer, Action::Approve, Status::Requested)
        .await
        .unwrap();
    sqlx::raw_sql(
        "CREATE FUNCTION synthetic_fail_transfer_audit() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN IF NEW.event_type='inventory.stock_transfer.dispatch' THEN RAISE EXCEPTION 'synthetic refusal'; END IF;
         RETURN NEW; END; $$;
         CREATE TRIGGER synthetic_fail_transfer_audit BEFORE INSERT ON audit_events
         FOR EACH ROW EXECUTE FUNCTION synthetic_fail_transfer_audit();",
    ).execute(pool).await.unwrap();

    let dispatch = command(Action::Dispatch, Status::Approved);
    assert!(
        apply_transfer_command(pool, f.actor.clone(), transfer, dispatch.clone())
            .await
            .is_err()
    );
    assert_eq!(f.balance(batch).await, 4);
    assert_eq!(f.status(transfer).await, Status::Approved);
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM stock_transfer_dispatch_allocations WHERE transfer_id=$1",
    )
    .bind(transfer)
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
    assert_eq!(
        get_transfer_command(pool, f.actor.clone(), dispatch.client_request_id)
            .await
            .unwrap(),
        None
    );
    assert!(f.destination_stock().await.is_empty());
}

#[tokio::test]
async fn transfer_custody_serializes_competing_requests_for_one_source_lot() {
    let f = Fixture::new().await;
    let batch = f.lot("SYN-TRANSFER-RACE", None, 4).await;
    let first = f.request(4).await;
    let second = f.request(4).await;
    for request in [first, second] {
        f.command(request, Action::Approve, Status::Requested)
            .await
            .unwrap();
    }
    let (one, two) = tokio::join!(
        f.command(first, Action::Dispatch, Status::Approved),
        f.command(second, Action::Dispatch, Status::Approved)
    );
    let (loser, error) = match (one, two) {
        (Ok(Some(_)), Err(error)) => (second, error),
        (Err(error), Ok(Some(_))) => (first, error),
        outcomes => panic!("exactly one dispatch must succeed, got {outcomes:?}"),
    };
    assert!(matches!(
        error.downcast_ref::<TransferCommandError>(),
        Some(TransferCommandError::Busy | TransferCommandError::InsufficientStock)
    ));
    assert_eq!(f.balance(batch).await, 0);
    assert_eq!(f.status(loser).await, Status::Approved);
    assert_eq!(
        f.command(loser, Action::Dispatch, Status::Approved)
            .await
            .unwrap_err()
            .downcast_ref::<TransferCommandError>(),
        Some(&TransferCommandError::InsufficientStock)
    );
    assert!(f.destination_stock().await.is_empty());
}

#[tokio::test]
async fn transfer_custody_schema_probe_rejects_disabled_movement_protection() {
    let f = Fixture::new().await;
    let pool = f.db.pool();
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(pool)
            .await
            .unwrap(),
        hms_db::schema_compatibility::REQUIRED_RUNTIME_SCHEMA_EPOCH
    );
    sqlx::query(
        "ALTER TABLE stock_movements DISABLE TRIGGER stock_transfer_linked_movement_immutable",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(hms_db::schema_compatibility::require_runtime_schema(pool)
        .await
        .is_err());
}

async fn independent_return_actor(f: &Fixture) -> InventoryItemActor {
    let pool = f.db.pool();
    let user = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash,password_change_required)
      SELECT $1,facility_id,'synthetic-return-reviewer@hms.local','Synthetic Return Reviewer',password_hash,false
      FROM users WHERE id=$2")
        .bind(user).bind(f.actor.user_id).execute(pool).await.unwrap();
    sqlx::query(
        "INSERT INTO user_permissions(user_id,permission_code) VALUES
         ($1,'inventory.manage'),($1,'patient.demographics.view')",
    )
    .bind(user)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO user_features(user_id,feature_key) VALUES ($1,'inventory')")
        .bind(user)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO user_patient_visibility(user_id,visibility) VALUES ($1,'demographics')",
    )
    .bind(user)
    .execute(pool)
    .await
    .unwrap();
    let (sv, pv): (i64, i64) =
        sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
    let now: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(pool)
        .await
        .unwrap();
    let session = Uuid::new_v4();
    hms_db::auth::insert_refresh_session(
        pool,
        &hms_db::auth::NewRefreshSession {
            token_hash: session.to_string(),
            session_id: session,
            session_family_id: session,
            rotated_from_session_id: None,
            user_id: user,
            facility_id: f.db.facility_id(),
            session_version: sv,
            permission_version_at_issue: pv,
            csrf_token_hash: "synthetic-return-session".into(),
            expires_at: now + chrono::Duration::hours(1),
            session_started_at: now,
            idle_expires_at: now + chrono::Duration::hours(1),
            absolute_expires_at: now + chrono::Duration::hours(1),
            device_label: None,
        },
    )
    .await
    .unwrap();
    let verified =
        sqlx::query_scalar("SELECT password_verified_at FROM refresh_sessions WHERE session_id=$1")
            .bind(session)
            .fetch_one(pool)
            .await
            .unwrap();
    let mut actor = f.actor.clone();
    actor.user_id = user;
    actor.authorization.original_password_verified_at = Some(verified);
    actor.authorization.session_id = session;
    actor.authorization.session_version = sv;
    actor.authorization.permission_version = pv;
    actor.authorization.valid_until = now + chrono::Duration::minutes(15);
    actor
}

#[tokio::test]
async fn transfer_exception_keeps_exact_dispositions_and_requires_independent_source_return() {
    use hms_db::inventory::transfers::exceptions::{self, Command};
    use hms_domain::inventory::{
        StockTransferExceptionLine, StockTransferExceptionReason, StockTransferExceptionRequest,
        StockTransferReturnLine, StockTransferReturnRequest,
    };
    let f = Fixture::new().await;
    let pool = f.db.pool();
    let source = f
        .lot(
            "SYN-CUSTODY-RETURN",
            f.today.checked_add_days(Days::new(5)),
            9,
        )
        .await;
    let transfer = f.request(9).await;
    f.command(transfer, Action::Approve, Status::Requested)
        .await
        .unwrap();
    f.command(transfer, Action::Dispatch, Status::Approved)
        .await
        .unwrap();
    let mut isolation = StockTransferExceptionRequest {
        client_request_id: Uuid::new_v4(),
        expected_unit: f.unit.clone(),
        reason: StockTransferExceptionReason::QuantityDiscrepancy,
        lines: vec![StockTransferExceptionLine {
            allocation_no: 1,
            source_batch_id: source,
            isolated_at_source: 4,
            isolated_at_destination: 2,
            unlocated: 2,
        }],
    };
    assert!(exceptions::apply(
        pool,
        f.actor.clone(),
        transfer,
        Command::Isolate(isolation.clone())
    )
    .await
    .is_err());
    isolation.lines[0].unlocated = 3;
    let receipt = exceptions::apply(
        pool,
        f.actor.clone(),
        transfer,
        Command::Isolate(isolation.clone()),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        exceptions::original_receipt(pool, f.actor.clone(), isolation.client_request_id)
            .await
            .unwrap(),
        Some(receipt)
    );
    assert_eq!(f.status(transfer).await, Status::ExceptionClosed);
    let bypass = sqlx::query("UPDATE stock_transfers SET status='completed' WHERE id=$1")
        .bind(transfer)
        .execute(pool)
        .await
        .unwrap_err();
    assert_eq!(
        bypass.as_database_error().map(|error| error.message()),
        Some("stock_transfer_exception_closed"),
    );
    assert_eq!(f.balance(source).await, 0);
    assert!(f.destination_stock().await.is_empty());
    assert!(f
        .command(transfer, Action::Receive, Status::InTransit)
        .await
        .is_err());

    let release = StockTransferReturnRequest {
        client_request_id: Uuid::new_v4(),
        expected_unit: f.unit.clone(),
        lines: vec![StockTransferReturnLine {
            allocation_no: 1,
            source_batch_id: source,
            verified_physical_quantity: 4,
        }],
    };
    assert!(exceptions::apply(
        pool,
        f.actor.clone(),
        transfer,
        Command::Release(release.clone())
    )
    .await
    .is_err());
    let second = independent_return_actor(&f).await;
    let recorded = exceptions::apply(
        pool,
        second.clone(),
        transfer,
        Command::Release(release.clone()),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        exceptions::apply(pool, second, transfer, Command::Release(release.clone()))
            .await
            .unwrap(),
        Some(recorded)
    );
    assert!(
        exceptions::original_receipt(pool, f.actor.clone(), release.client_request_id)
            .await
            .unwrap()
            .is_none()
    );
    let stock: i64 = sqlx::query_scalar(
        "SELECT sum(b.quantity_on_hand)::bigint FROM stock_batches b
       JOIN stock_transfer_return_lots r ON r.batch_id=b.id WHERE r.transfer_id=$1",
    )
    .bind(transfer)
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(stock, 4);
    let view = exceptions::review(pool, f.actor.clone(), transfer)
        .await
        .unwrap()
        .unwrap();
    assert!(view.lots[0].source_return_released);
    assert_eq!(view.lots[0].unlocated, Some(3));
    assert_eq!(view.lots[0].isolated_at_destination, Some(2));
    assert!(f.destination_stock().await.is_empty());
}

#[tokio::test]
async fn transfer_exception_reads_refuse_a_busy_authority_row_within_budget() {
    use hms_db::inventory::transfers::exceptions;
    use std::time::Duration;
    use tokio::time::timeout;

    let f = Fixture::new().await;
    let pool = f.db.pool();
    f.lot("SYN-TRANSFER-READ-DEADLINE", None, 1).await;
    let transfer = f.request(1).await;
    f.command(transfer, Action::Approve, Status::Requested)
        .await
        .unwrap();
    f.command(transfer, Action::Dispatch, Status::Approved)
        .await
        .unwrap();
    let request = Uuid::new_v4();

    let mut authority_writer = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM facilities WHERE id=$1 FOR UPDATE")
        .bind(f.db.facility_id())
        .fetch_one(&mut *authority_writer)
        .await
        .unwrap();

    let review_error = timeout(
        Duration::from_secs(3),
        exceptions::review(pool, f.actor.clone(), transfer),
    )
    .await
    .expect("review must return while the competing authority transaction is still open")
    .unwrap_err();
    assert_eq!(
        review_error.downcast_ref(),
        Some(&TransferCommandError::Busy)
    );

    let receipt_error = timeout(
        Duration::from_secs(3),
        exceptions::original_receipt(pool, f.actor.clone(), request),
    )
    .await
    .expect("receipt must return while the competing authority transaction is still open")
    .unwrap_err();
    assert_eq!(
        receipt_error.downcast_ref(),
        Some(&TransferCommandError::Busy)
    );
    authority_writer.rollback().await.unwrap();

    assert!(exceptions::review(pool, f.actor.clone(), transfer)
        .await
        .unwrap()
        .is_some());
    assert!(exceptions::original_receipt(pool, f.actor, request)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn transfer_exception_probe_refuses_changed_custody_guards() {
    let f = Fixture::new().await;
    let pool = f.db.pool();
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(pool)
            .await
            .unwrap(),
        hms_db::schema_compatibility::REQUIRED_RUNTIME_SCHEMA_EPOCH,
    );
    sqlx::query(
        "ALTER TABLE stock_transfers DISABLE TRIGGER stock_transfer_exception_block_normal_receipt",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(hms_db::schema_compatibility::committed_breaking_epoch(pool)
        .await
        .is_err());
    sqlx::query(
        "ALTER TABLE stock_transfers ENABLE TRIGGER stock_transfer_exception_block_normal_receipt",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(hms_db::schema_compatibility::require_runtime_schema(pool)
        .await
        .is_ok());
    sqlx::query(
        "CREATE OR REPLACE FUNCTION stock_transfer_exception_quantity_valid(quantity bigint)
         RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT true $$",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(hms_db::schema_compatibility::committed_breaking_epoch(pool)
        .await
        .is_err());
}

#[tokio::test]
async fn transfer_exception_probe_refuses_partial_layout_on_exact_predecessor() {
    let before_exceptions = sqlx::migrate::Migrator {
        migrations: std::borrow::Cow::Owned(
            hms_db::migrate::MIGRATOR
                .iter()
                .filter(|m| {
                    m.version
                        < hms_db::schema_compatibility::STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH
                })
                .cloned()
                .collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    };
    let db = TestDb::with_profile_and_migrator(
        hms_domain::deployment::DeploymentProfile::Hospital,
        &before_exceptions,
    )
    .await
    .unwrap();
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(db.pool())
            .await
            .unwrap(),
        202612100054
    );
    sqlx::query("CREATE TABLE stock_transfer_return_releases (misleading_id uuid PRIMARY KEY)")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(
        hms_db::schema_compatibility::committed_breaking_epoch(db.pool())
            .await
            .is_err()
    );
}
