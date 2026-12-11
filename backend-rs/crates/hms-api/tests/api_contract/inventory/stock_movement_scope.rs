use super::*;

struct Movements {
    active_item: Uuid,
    foreign_item: Uuid,
    retired_item: Uuid,
    local_history: Uuid,
    local_batch_movement: Uuid,
    retired_item_movement: Uuid,
    retired_location: Uuid,
    malformed: Vec<Uuid>,
}

#[tokio::test]
async fn stock_movement_reads_keep_local_history_and_hide_mixed_ownership_before_pagination() {
    let (app, fixture) =
        app_with_inventory_batches_before_location_guard(|pool, facility| async move {
            let foreign = Uuid::new_v4();
            let foreign_category = Uuid::new_v4();
            let active_item = Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID);
            let local_category = Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_CATEGORY_MED_ID);
            let active_location = Uuid::from_u128(hms_db::provision::DEFAULT_PHARMACY_STORE_ID);
            let other_local_location = Uuid::from_u128(hms_db::provision::DEFAULT_MAIN_STORE_ID);
            let foreign_item = Uuid::new_v4();
            let retired_item = Uuid::new_v4();
            let foreign_location = Uuid::new_v4();
            let retired_location = Uuid::new_v4();
            sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile)
                VALUES($1,'MOVEMENT_OTHER','Synthetic other movement facility','hospital')")
                .bind(foreign).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO inventory_categories(id,facility_id,code,name)
                VALUES($1,$2,'MOVE_CATEGORY','Synthetic foreign movement category')")
                .bind(foreign_category).bind(foreign).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO inventory_items(id,facility_id,category_id,code,name,item_type,unit,is_active)
                VALUES($1,$2,$3,'MOVE_ITEM','Synthetic foreign movement item','supply','box',true),
                      ($4,$5,$6,'MOVE_RETIRED','Synthetic retired movement item','supply','box',false)")
                .bind(foreign_item).bind(foreign).bind(foreign_category)
                .bind(retired_item).bind(facility).bind(local_category).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO storage_locations(id,facility_id,code,name,is_active)
                VALUES($1,$2,'MOVE_LOCATION','Synthetic foreign movement location',true),
                      ($3,$4,'MOVE_RETIRED','Synthetic retired movement location',false)")
                .bind(foreign_location).bind(foreign).bind(retired_location).bind(facility)
                .execute(&pool).await.unwrap();

            let local_batch = Uuid::new_v4();
            let foreign_batch = Uuid::new_v4();
            let other_item_batch = Uuid::new_v4();
            let other_location_batch = Uuid::new_v4();
            for (id, owner, item, location) in [
                (local_batch, facility, active_item, active_location),
                (foreign_batch, foreign, active_item, active_location),
                (other_item_batch, facility, retired_item, active_location),
                (other_location_batch, facility, active_item, other_local_location),
            ] {
                sqlx::query("INSERT INTO stock_batches(id,facility_id,item_id,location_id,batch_number,quantity_on_hand)
                    VALUES($1,$2,$3,$4,'SYNTHETIC-MOVEMENT-LOT',0)")
                    .bind(id).bind(owner).bind(item).bind(location).execute(&pool).await.unwrap();
            }

            let local_history = Uuid::new_v4();
            let local_batch_movement = Uuid::new_v4();
            let retired_item_movement = Uuid::new_v4();
            let malformed: Vec<_> = (0..6).map(|_| Uuid::new_v4()).collect();
            // The mixed-owner foreign keys were valid under the real historical
            // schema. New location and item guards are installed after import.
            for (order, (id, owner, item, location, batch)) in [
                (retired_item_movement, facility, retired_item, retired_location, None),
                (local_batch_movement, facility, active_item, active_location, Some(local_batch)),
                (local_history, facility, active_item, retired_location, None),
                (malformed[0], facility, foreign_item, active_location, None),
                (malformed[1], facility, active_item, foreign_location, None),
                (malformed[2], foreign, active_item, active_location, None),
                (malformed[3], facility, active_item, active_location, Some(foreign_batch)),
                (malformed[4], facility, active_item, active_location, Some(other_item_batch)),
                (malformed[5], facility, active_item, active_location, Some(other_location_batch)),
            ].into_iter().enumerate() {
                sqlx::query("INSERT INTO stock_movements(id,facility_id,item_id,location_id,batch_id,movement_type,
                       quantity,balance_after,reason,created_at)
                    VALUES($1,$2,$3,$4,$5,'adjustment',-2,4,'synthetic movement history',
                           now()+interval '1 year'+$6::int*interval '1 second')")
                    .bind(id).bind(owner).bind(item).bind(location).bind(batch).bind(order as i32)
                    .execute(&pool).await.unwrap();
            }
            Movements {
                active_item, foreign_item, retired_item, local_history, local_batch_movement,
                retired_item_movement, retired_location, malformed,
            }
        })
        .await;
    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let global = "/api/v2/inventory/stock-movements".to_owned();
    let item = format!(
        "/api/v2/inventory/items/{}/stock-movements",
        fixture.active_item
    );
    for path in [global.clone(), item] {
        let first = assert_json_status(
            api_get(app.clone(), &owner, format!("{path}?limit=1")).await,
            StatusCode::OK,
        )
        .await;
        let rows = first["data"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], fixture.local_history.to_string());
        assert_eq!(rows[0]["location_id"], fixture.retired_location.to_string());
        assert_eq!(rows[0]["movement_type"], "adjustment");
        assert_eq!(rows[0]["quantity"], -2);
        assert_eq!(rows[0]["balance_after"], 4);
        assert_eq!(rows[0]["reason"], "synthetic movement history");
        assert!(rows[0].get("batch_id").is_none());
        assert!(rows[0].get("created_by_user_id").is_none());
        assert_eq!(first["page"]["has_next"], true);
        let cursor = first["page"]["next_cursor"].as_str().unwrap();
        let next = assert_json_status(
            api_get(
                app.clone(),
                &owner,
                format!("{path}?limit=1&cursor={cursor}"),
            )
            .await,
            StatusCode::OK,
        )
        .await;
        assert_eq!(
            next["data"][0]["id"],
            fixture.local_batch_movement.to_string()
        );
    }
    let local_history = assert_json_status(
        api_get(app.clone(), &owner, format!("{global}?limit=3")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        local_history["data"][2]["id"],
        fixture.retired_item_movement.to_string()
    );

    for id in [fixture.foreign_item, fixture.retired_item] {
        let body = assert_json_status(
            api_get(
                app.clone(),
                &owner,
                format!("/api/v2/inventory/items/{id}/stock-movements"),
            )
            .await,
            StatusCode::NOT_FOUND,
        )
        .await;
        assert_eq!(body["error"]["code"], "inventory_item_not_found");
    }

    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let moves = hms_db::inventory::list_movements(&pool, facility, None, 3)
        .await
        .unwrap();
    assert_eq!(
        moves.iter().map(|movement| movement.id).collect::<Vec<_>>(),
        [
            fixture.local_history,
            fixture.local_batch_movement,
            fixture.retired_item_movement
        ]
    );
    let moves =
        hms_db::inventory::list_item_movements(&pool, facility, fixture.active_item, None, 2)
            .await
            .unwrap();
    assert_eq!(
        moves.iter().map(|movement| movement.id).collect::<Vec<_>>(),
        [fixture.local_history, fixture.local_batch_movement]
    );
    assert!(
        hms_db::inventory::list_item_movements(&pool, facility, fixture.foreign_item, None, 1)
            .await
            .unwrap()
            .is_empty()
    );
    let retained: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements WHERE id=ANY($1)")
        .bind(&fixture.malformed)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(retained, fixture.malformed.len() as i64);
}
