use super::*;

async fn submit(
    app: &TestApp,
    actor: &Actor,
    key: Uuid,
    input: Value,
    status: StatusCode,
) -> Value {
    assert_json_status(
        api_post_json(
            app.clone(),
            actor,
            "/api/v2/inventory/procurement-commands",
            json!({ "client_request_id": key, "command": input }),
        )
        .await,
        status,
    )
    .await
}

#[tokio::test]
async fn procurement_conversion_receipt_revisions_and_posting_conserve_the_reviewed_quantity() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let location = Uuid::from_u128(hms_db::provision::DEFAULT_PHARMACY_STORE_ID);
    let item = Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID);
    let supplier: Uuid = sqlx::query_scalar(
        "SELECT id FROM inventory_suppliers WHERE facility_id=$1 AND is_active ORDER BY id LIMIT 1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    let unit: String = sqlx::query_scalar("SELECT unit FROM inventory_items WHERE id=$1")
        .bind(item)
        .fetch_one(&pool)
        .await
        .unwrap();
    let supply = Uuid::from_u128(0xf0000000000040008000000000000001);
    sqlx::query(
        "INSERT INTO inventory_items (id,facility_id,category_id,code,name,item_type,unit)
         SELECT $1,facility_id,category_id,'PARTIAL-FIXTURE','Synthetic supply','supply','pack'
         FROM inventory_items WHERE facility_id=$2 AND id=$3",
    )
    .bind(supply)
    .bind(facility)
    .bind(item)
    .execute(&pool)
    .await
    .unwrap();
    let create = json!({
        "action":"create", "requesting_location_id":location,
        "lines":[{"item_id":item,"expected_unit":unit,"quantity":4},
                 {"item_id":supply,"expected_unit":"pack","quantity":2}],
    });
    submit(
        &app,
        &limited,
        Uuid::new_v4(),
        create.clone(),
        StatusCode::FORBIDDEN,
    )
    .await;
    let created = submit(&app, &owner, Uuid::new_v4(), create, StatusCode::OK).await;
    let state = &created["data"]["result"]["requisition"];
    let id = state["id"].as_str().unwrap();
    let posted_path = format!("/api/v2/inventory/procurement/{id}/posted-deliveries");
    assert_eq!(
        api_get(app.clone(), &limited, &posted_path).await.status(),
        StatusCode::FORBIDDEN
    );
    let viewer_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_feature(&app, viewer_id, FeatureKey::Inventory).await;
    grant_test_patient_visibility(&app, viewer_id, PatientDataVisibility::Demographics).await;
    for permission in [
        PermissionCode::InventoryView,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, viewer_id, permission).await;
    }
    let limited = Actor::login(&app, "limited@hms.local").await;
    assert_eq!(state["version"], 1);
    let convert = |version| {
        json!({
            "action":"convert", "requisition_id":id, "expected_version":version,
            "supplier_id":supplier,"delivery_location_id":location,
        })
    };
    let premature = submit(
        &app,
        &owner,
        Uuid::new_v4(),
        convert(1),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(premature["error"]["code"], "procurement_version_conflict");
    submit(
        &app,
        &owner,
        Uuid::new_v4(),
        json!({
            "action":"approve_requisition","requisition_id":id,"expected_version":1,
        }),
        StatusCode::OK,
    )
    .await;
    let converted = submit(&app, &owner, Uuid::new_v4(), convert(2), StatusCode::OK).await;
    assert_eq!(
        converted["data"]["result"]["order"]["supplier_id"],
        json!(supplier)
    );
    for (action, version) in [("approve_order", 3), ("mark_order_sent", 4)] {
        submit(
            &app,
            &owner,
            Uuid::new_v4(),
            json!({
                "action":action,"requisition_id":id,"expected_version":version,
            }),
            StatusCode::OK,
        )
        .await;
    }

    let expires_on = Utc::now().date_naive() + Duration::days(31);
    let lot_command = |action, version, batch, quantity| {
        json!({
            "action":action,"requisition_id":id,"expected_version":version,
            "lots":[{"item_id":item,"batch_number":batch,"expires_on":expires_on,"quantity_received":quantity}],
        })
    };
    let over_ordered = submit(
        &app,
        &owner,
        Uuid::new_v4(),
        lot_command("record_receipt", 5, "OVER-DELIVERY", 5),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        over_ordered["error"]["code"],
        "procurement_receipt_mismatch"
    );
    let received = submit(
        &app,
        &owner,
        Uuid::new_v4(),
        lot_command("record_receipt", 5, "REJECT-LOT", 4),
        StatusCode::OK,
    )
    .await;
    let rejected = submit(&app, &owner, Uuid::new_v4(), json!({
        "action":"reject_receipt","requisition_id":id,"expected_version":6,"reason":"Synthetic packaging damage",
    }), StatusCode::OK).await;
    assert_eq!(
        rejected["data"]["result"]["requisition"]["status"],
        "order_sent"
    );
    let replacement = submit(
        &app,
        &owner,
        Uuid::new_v4(),
        lot_command("record_receipt", 7, "WRONG-LOT", 4),
        StatusCode::OK,
    )
    .await;
    assert_ne!(
        received["data"]["result"]["receipt"]["id"],
        replacement["data"]["result"]["receipt"]["id"]
    );
    let corrected = submit(
        &app,
        &owner,
        Uuid::new_v4(),
        lot_command("correct_receipt", 8, "FINAL-LOT", 3),
        StatusCode::OK,
    )
    .await;
    assert_eq!(corrected["data"]["result"]["receipt"]["version"], 2);
    let before_post: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_batches WHERE facility_id=$1 AND batch_number IN ('REJECT-LOT','WRONG-LOT','FINAL-LOT')")
        .bind(facility).fetch_one(&pool).await.unwrap();
    assert_eq!(before_post, 0);
    let empty = posted_history(&app, &limited, &format!("{posted_path}?limit=1")).await;
    assert_eq!(empty["data"], json!([]));
    assert_eq!(
        empty["page"],
        json!({"has_next":false,"next_cursor":null,"limit":1})
    );

    let post = json!({"action":"post_receipt","requisition_id":id,"expected_version":9});
    let key = Uuid::new_v4();
    let posted = submit(&app, &owner, key, post.clone(), StatusCode::OK).await;
    assert_eq!(
        posted["data"]["result"]["requisition"]["status"],
        "order_sent"
    );
    assert_eq!(
        posted["data"]["result"]["delivery_progress"],
        json!([
            {"item_id":item,"posted_quantity":3,"remaining_quantity":1},
            {"item_id":supply,"posted_quantity":0,"remaining_quantity":2}
        ])
    );
    let replay = submit(&app, &owner, key, post.clone(), StatusCode::OK).await;
    assert_eq!(replay["data"], posted["data"]);
    let stale = submit(&app, &owner, Uuid::new_v4(), post, StatusCode::CONFLICT).await;
    assert_eq!(stale["error"]["code"], "procurement_version_conflict");
    let original = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/inventory/procurement-commands/{key}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(original["data"], posted["data"]);
    let over = submit(
        &app,
        &owner,
        Uuid::new_v4(),
        lot_command("record_receipt", 10, "OVER-REMAINDER", 2),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(over["error"]["code"], "procurement_receipt_mismatch");
    let mut remainder = lot_command("record_receipt", 10, "BALANCE-LOT", 1);
    remainder["lots"].as_array_mut().unwrap().push(json!({
        "item_id":supply, "batch_number":"SUPPLY-LOT", "expires_on":null, "quantity_received":2,
    }));
    let last_receipt = submit(&app, &owner, Uuid::new_v4(), remainder, StatusCode::OK).await;
    let under_review = posted_history(&app, &limited, &posted_path).await;
    assert_eq!(under_review["data"].as_array().unwrap().len(), 1);
    let reviewed_item = created["data"]["result"]["lines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|line| line["item_id"] == json!(item))
        .unwrap();
    let earlier_lot = json!({
        "receipt_id":posted["data"]["result"]["receipt"]["id"],
        "receipt_version":2, "posted_version":10, "item_id":item,
        "item_name":reviewed_item["item_name"],
        "batch_number":"FINAL-LOT", "expires_on":expires_on, "quantity_received":3,
        "stock_unit":unit, "posting_recorded_at":posted["data"]["recorded_at"],
    });
    assert_eq!(under_review["data"][0], earlier_lot);
    let balance_post = json!({"action":"post_receipt","requisition_id":id,"expected_version":11});
    let submit_balance = || {
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/inventory/procurement-commands",
            json!({"client_request_id":Uuid::new_v4(),"command":balance_post}),
        )
    };
    let (left, right) = tokio::join!(submit_balance(), submit_balance());
    let (accepted, refused) = if left.status() == StatusCode::OK {
        (left, right)
    } else {
        (right, left)
    };
    let last_post = assert_json_status(accepted, StatusCode::OK).await;
    let refused = assert_json_status(refused, StatusCode::CONFLICT).await;
    assert!(matches!(
        refused["error"]["code"].as_str(),
        Some("procurement_busy" | "procurement_version_conflict")
    ));
    assert_eq!(
        last_post["data"]["result"]["requisition"]["status"],
        "completed"
    );
    assert_eq!(
        last_post["data"]["result"]["delivery_progress"],
        json!([
            {"item_id":item,"posted_quantity":4,"remaining_quantity":0},
            {"item_id":supply,"posted_quantity":2,"remaining_quantity":0}
        ])
    );
    assert_eq!(
        last_post["data"]["result"]["receipt"]["id"],
        last_receipt["data"]["result"]["receipt"]["id"],
    );
    assert_ne!(
        last_post["data"]["result"]["receipt"]["id"],
        posted["data"]["result"]["receipt"]["id"],
    );
    let older = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/inventory/procurement-commands/{key}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(older["data"], posted["data"]);
    assert_eq!(
        api_get(
            app.clone(),
            &limited,
            format!("/api/v2/inventory/procurement-commands/{key}")
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );

    let mut all_lots = Vec::new();
    let mut path = format!("{posted_path}?limit=1");
    for index in 0..3 {
        let page = posted_history(&app, &limited, &path).await;
        let lots = page["data"].as_array().unwrap();
        assert_eq!(lots.len(), 1);
        all_lots.push(lots[0].clone());
        assert_eq!(page["page"]["has_next"], index < 2);
        if index < 2 {
            let cursor = page["page"]["next_cursor"].as_str().unwrap();
            path = format!("{posted_path}?limit=1&cursor={cursor}");
        } else {
            assert!(page["page"]["next_cursor"].is_null());
        }
    }
    let mut latest_lots = [
        (item, "BALANCE-LOT", 1, unit.as_str()),
        (supply, "SUPPLY-LOT", 2, "pack"),
    ];
    latest_lots.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    for (row, (item_id, number, quantity, unit)) in all_lots.iter().zip(latest_lots) {
        assert_eq!(
            row["receipt_id"],
            last_post["data"]["result"]["receipt"]["id"]
        );
        assert_eq!(row["receipt_version"], 1);
        assert_eq!(row["posted_version"], 12);
        assert_eq!(row["item_id"], json!(item_id));
        assert_eq!(row["batch_number"], number);
        assert_eq!(row["quantity_received"], quantity);
        assert_eq!(row["stock_unit"], unit);
        assert_eq!(row["posting_recorded_at"], last_post["data"]["recorded_at"]);
    }
    assert_eq!(all_lots[2], earlier_lot);
    let exhausted = posted_history(
        &app,
        &limited,
        &format!("{posted_path}?cursor=posted-lot:10:{item}"),
    )
    .await;
    assert_eq!(exhausted["data"], json!([]));
    assert_eq!(exhausted["page"]["has_next"], false);
    assert_eq!(
        api_get(
            app.clone(),
            &limited,
            format!("{posted_path}?cursor=invalid")
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    let foreign = foreign_requisition(&pool, facility).await;
    let denied = assert_json_status(
        api_get(
            app.clone(),
            &limited,
            format!("/api/v2/inventory/procurement/{foreign}/posted-deliveries"),
        )
        .await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(denied["error"]["code"], "procurement_not_found");

    let evidence: Vec<(String, i64, i64, i32, String, String)> = sqlx::query_as(
        "SELECT batch.batch_number,batch.quantity_on_hand,movement.quantity,posting.version,
                batch.received_unit,movement.stock_unit
         FROM inventory_procurement_posted_stock posting
         JOIN stock_batches batch ON batch.id=posting.stock_batch_id
         JOIN stock_movements movement ON movement.id=posting.stock_movement_id
         WHERE posting.facility_id=$1 AND batch.location_id=$2 AND batch.item_id=$3
         ORDER BY batch.batch_number",
    )
    .bind(facility)
    .bind(location)
    .bind(item)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        evidence,
        vec![
            ("BALANCE-LOT".into(), 1, 1, 1, unit.clone(), unit.clone()),
            ("FINAL-LOT".into(), 3, 3, 2, unit.clone(), unit),
        ]
    );

    // Consumption changes current stock, while the original posted quantity is retained.
    let changed = sqlx::query(
        "UPDATE stock_batches SET quantity_on_hand=1
         WHERE facility_id=$1 AND item_id=$2 AND location_id=$3 AND batch_number='FINAL-LOT'",
    )
    .bind(facility)
    .bind(item)
    .bind(location)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(changed.rows_affected(), 1);
    let after_consumption = posted_history(&app, &limited, &posted_path).await;
    assert_eq!(after_consumption["data"], json!(all_lots));

    let rejected_change = sqlx::query(
        "UPDATE inventory_procurement_delivery_progress SET posted_quantity=1
         WHERE facility_id=$1 AND requisition_id=$2 AND item_id=$3",
    )
    .bind(facility)
    .bind(id.parse::<Uuid>().unwrap())
    .bind(item)
    .execute(&pool)
    .await
    .unwrap_err();
    assert_eq!(
        rejected_change
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("23514"),
    );
}

async fn posted_history(app: &TestApp, actor: &Actor, path: &str) -> Value {
    assert_json_status(api_get(app.clone(), actor, path).await, StatusCode::OK).await
}

async fn foreign_requisition(pool: &hms_db::PgPool, source_facility: Uuid) -> Uuid {
    let [facility, actor, location, category, item, requisition] =
        std::array::from_fn(|_| Uuid::new_v4());
    let mut tx = pool.begin().await.unwrap();
    // Only locally generated UUIDs are interpolated into this isolated fixture.
    sqlx::raw_sql(&format!(
        "INSERT INTO facilities(id,code,name,deployment_profile)
             SELECT '{facility}','OTHER-PROCUREMENT','Synthetic foreign facility',deployment_profile
             FROM facilities WHERE id='{source_facility}';
         INSERT INTO users(id,facility_id,email,display_name,password_hash)
             VALUES('{actor}','{facility}','synthetic-foreign@hms.local','Synthetic purchaser','fixture');
         INSERT INTO storage_locations(id,facility_id,code,name)
             VALUES('{location}','{facility}','OTHER-STORE','Synthetic foreign store');
         INSERT INTO inventory_categories(id,facility_id,code,name)
             VALUES('{category}','{facility}','OTHER-CATEGORY','Synthetic foreign category');
         INSERT INTO inventory_items(id,facility_id,category_id,code,name,item_type,unit)
             VALUES('{item}','{facility}','{category}','OTHER-ITEM','Synthetic foreign item','supply','pack');
         INSERT INTO inventory_purchase_requisitions
             (facility_id,id,requesting_location_id,status,created_by_user_id,created_at)
             VALUES('{facility}','{requisition}','{location}','requested','{actor}',clock_timestamp());
         INSERT INTO inventory_purchase_requisition_lines
             (facility_id,requisition_id,item_id,item_name,unit,quantity)
             VALUES('{facility}','{requisition}','{item}','Synthetic foreign item','pack',1);"
    )).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    requisition
}
