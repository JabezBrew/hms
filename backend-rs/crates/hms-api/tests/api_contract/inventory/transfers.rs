use super::*;
use chrono::NaiveDate;
use hms_db::PgPool;

struct TransferStock {
    item: Uuid,
    source: Uuid,
    destination: Uuid,
}

async fn stock_references(pool: &PgPool, facility: Uuid) -> TransferStock {
    let category = Uuid::new_v4();
    let item = Uuid::new_v4();
    let source = Uuid::new_v4();
    let destination = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO inventory_categories(id, facility_id, code, name)
         VALUES ($1, $2, 'TRF_CATEGORY', 'Synthetic transfer category')",
    )
    .bind(category)
    .bind(facility)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO inventory_items(id, facility_id, category_id, code, name, item_type, unit)
         VALUES ($1, $2, $3, 'TRF_ITEM', 'Synthetic transfer item', 'supply', 'box')",
    )
    .bind(item)
    .bind(facility)
    .bind(category)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO storage_locations(id, facility_id, code, name)
         VALUES ($1, $3, 'TRF_ORIGIN', 'Synthetic transfer source'),
                ($2, $3, 'TRF_DEST', 'Synthetic transfer destination')",
    )
    .bind(source)
    .bind(destination)
    .bind(facility)
    .execute(pool)
    .await
    .unwrap();
    TransferStock {
        item,
        source,
        destination,
    }
}

async fn create_transfer(app: &TestApp, owner: &Actor, stock: &TransferStock) -> Uuid {
    let result = assert_json_status(
        api_post_json(
            app.clone(),
            owner,
            "/api/v2/inventory/transfers",
            json!({
                "item_id": stock.item,
                "from_location_id": stock.source,
                "to_location_id": stock.destination,
                "quantity": 6,
                "expected_unit": "box"
            }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(result["data"]["status"], "requested");
    Uuid::parse_str(result["data"]["id"].as_str().unwrap()).unwrap()
}

async fn command(
    app: &TestApp,
    actor: &Actor,
    transfer_id: Uuid,
    request_id: Uuid,
    action: &str,
    expected_status: &str,
    status: StatusCode,
) -> Value {
    assert_json_status(
        api_post_json(
            app.clone(),
            actor,
            format!("/api/v2/inventory/transfers/{transfer_id}/commands"),
            json!({ "client_request_id": request_id, "action": action, "expected_status": expected_status }),
        )
        .await,
        status,
    )
    .await
}

async fn lots(pool: &PgPool, item: Uuid, location: Uuid) -> Vec<(String, NaiveDate, i64)> {
    sqlx::query_as(
        "SELECT batch_number, expires_on, quantity_on_hand FROM stock_batches
         WHERE item_id = $1 AND location_id = $2 ORDER BY expires_on",
    )
    .bind(item)
    .bind(location)
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn movements(pool: &PgPool, item: Uuid) -> Vec<(String, i64, i64)> {
    sqlx::query_as(
        "SELECT movement_type, COUNT(*), SUM(quantity)::bigint FROM stock_movements
         WHERE item_id = $1 GROUP BY movement_type ORDER BY movement_type",
    )
    .bind(item)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn transfer_commands_conserve_stock_and_recover_the_exact_original_receipt() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let stock = stock_references(&pool, facility).await;
    let today = Utc::now().date_naive();
    let expired = today - Duration::days(5);
    let early = today + Duration::days(30);
    let late = today + Duration::days(60);
    for (number, expiry, quantity) in [
        ("old", expired, 11_i64),
        ("early", early, 3),
        ("late", late, 5),
    ] {
        sqlx::query(
            "INSERT INTO stock_batches(id, facility_id, item_id, location_id, batch_number, expires_on, quantity_on_hand)
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(Uuid::new_v4())
        .bind(facility)
        .bind(stock.item)
        .bind(stock.source)
        .bind(number)
        .bind(expiry)
        .bind(quantity)
        .execute(&pool)
        .await
        .unwrap();
    }

    let transfer = create_transfer(&app, &owner, &stock).await;
    let approval = command(
        &app,
        &owner,
        transfer,
        Uuid::new_v4(),
        "approve",
        "requested",
        StatusCode::OK,
    )
    .await;
    assert_eq!(approval["data"]["status"], "approved");
    assert!(movements(&pool, stock.item).await.is_empty());
    let dispatch_request = Uuid::new_v4();
    let dispatch = command(
        &app,
        &owner,
        transfer,
        dispatch_request,
        "dispatch",
        "approved",
        StatusCode::OK,
    )
    .await;
    assert_eq!(dispatch["data"]["status"], "in_transit");
    assert_eq!(dispatch["data"]["expected_status"], "approved");
    assert_eq!(dispatch["data"]["transfer_id"], json!(transfer));
    assert_eq!(
        lots(&pool, stock.item, stock.source).await,
        vec![
            ("old".to_owned(), expired, 11),
            ("early".to_owned(), early, 0),
            ("late".to_owned(), late, 2),
        ],
    );
    assert!(lots(&pool, stock.item, stock.destination).await.is_empty());
    assert_eq!(
        movements(&pool, stock.item).await,
        vec![("transfer_out".to_owned(), 2, -6)],
    );

    let receive_request = Uuid::new_v4();
    let receive = command(
        &app,
        &owner,
        transfer,
        receive_request,
        "receive",
        "in_transit",
        StatusCode::OK,
    )
    .await;
    assert_eq!(receive["data"]["status"], "completed");
    assert_eq!(
        command(
            &app,
            &owner,
            transfer,
            receive_request,
            "receive",
            "in_transit",
            StatusCode::OK,
        )
        .await["data"],
        receive["data"],
    );
    assert_eq!(
        command(
            &app,
            &owner,
            transfer,
            dispatch_request,
            "dispatch",
            "approved",
            StatusCode::OK,
        )
        .await["data"],
        dispatch["data"],
    );
    let dispatch_readback = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/inventory/transfer-commands/{dispatch_request}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(dispatch_readback["data"], dispatch["data"]);
    let repeated = command(
        &app,
        &owner,
        transfer,
        Uuid::new_v4(),
        "receive",
        "in_transit",
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(repeated["error"]["code"], "stock_transfer_status_conflict");
    assert_eq!(
        lots(&pool, stock.item, stock.destination).await,
        vec![("early".to_owned(), early, 3), ("late".to_owned(), late, 3)],
    );
    assert_eq!(
        movements(&pool, stock.item).await,
        vec![
            ("transfer_in".to_owned(), 2, 6),
            ("transfer_out".to_owned(), 2, -6)
        ],
    );

    let detail = assert_json_status(
        api_get(
            app,
            &owner,
            format!("/api/v2/inventory/transfers/{transfer}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(detail["data"]["status"], "completed");
}

#[tokio::test]
async fn transfer_commands_refuse_stale_foreign_and_unauthorized_targets() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let pool = app.db_pool().await;
    let stock = stock_references(&pool, app.state().facility_id()).await;
    let transfer = create_transfer(&app, &owner, &stock).await;
    command(
        &app,
        &limited,
        transfer,
        Uuid::new_v4(),
        "approve",
        "requested",
        StatusCode::FORBIDDEN,
    )
    .await;
    let arbitrary_quantity = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("/api/v2/inventory/transfers/{transfer}/commands"),
            json!({
                "client_request_id": Uuid::new_v4(),
                "expected_status": "requested",
                "action": "approve",
                "quantity": 1
            }),
        )
        .await,
        StatusCode::BAD_REQUEST,
    )
    .await;
    assert_eq!(
        arbitrary_quantity["error"]["code"],
        "invalid_stock_transfer_command"
    );
    let stale = command(
        &app,
        &owner,
        transfer,
        Uuid::new_v4(),
        "dispatch",
        "approved",
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(stale["error"]["code"], "stock_transfer_status_conflict");
    let foreign = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO facilities(id, code, name, deployment_profile)
         VALUES ($1, 'TRANSFER_OTHER', 'Synthetic other facility', 'hospital')",
    )
    .bind(foreign)
    .execute(&pool)
    .await
    .unwrap();
    let foreign_stock = stock_references(&pool, foreign).await;
    let foreign_transfer = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO stock_transfers(id, facility_id, item_id, from_location_id, to_location_id, quantity, requested_unit, status)
         VALUES ($1, $2, $3, $4, $5, 6, 'box', 'requested')",
    )
    .bind(foreign_transfer)
    .bind(foreign)
    .bind(foreign_stock.item)
    .bind(foreign_stock.source)
    .bind(foreign_stock.destination)
    .execute(&pool)
    .await
    .unwrap();
    let hidden = command(
        &app,
        &owner,
        foreign_transfer,
        Uuid::new_v4(),
        "approve",
        "requested",
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(hidden["error"]["code"], "stock_transfer_not_found");
    let foreign_status: String =
        sqlx::query_scalar("SELECT status FROM stock_transfers WHERE id = $1")
            .bind(foreign_transfer)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(foreign_status, "requested");

    let cancellation = Uuid::new_v4();
    let cancelled = command(
        &app,
        &owner,
        transfer,
        cancellation,
        "cancel",
        "requested",
        StatusCode::OK,
    )
    .await;
    assert_eq!(cancelled["data"]["status"], "cancelled");
    let reused_key = command(
        &app,
        &owner,
        transfer,
        cancellation,
        "approve",
        "requested",
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        reused_key["error"]["code"],
        "stock_transfer_request_conflict"
    );
    assert_json_status(
        api_get(
            app.clone(),
            &limited,
            format!("/api/v2/inventory/transfer-commands/{cancellation}"),
        )
        .await,
        StatusCode::FORBIDDEN,
    )
    .await;
    assert!(movements(&pool, stock.item).await.is_empty());
    assert!(movements(&pool, foreign_stock.item).await.is_empty());
}
