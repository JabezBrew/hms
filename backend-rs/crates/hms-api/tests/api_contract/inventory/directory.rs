use super::*;

async fn search_items(app: &TestApp, actor: &Actor, query: &str) -> Value {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v2/inventory/items?{query}"))
                .header(AUTHORIZATION, actor.bearer())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = json_body(response).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

#[tokio::test]
async fn inventory_item_directory_search_matches_only_local_related_names() {
    let (app, (mut matching_ids, supplier_id, imported_id)) =
        app_with_inventory_import(&[], |pool, facility_id| async move {
            let foreign_facility_id = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO facilities(id, code, name, deployment_profile)
                 VALUES ($1, 'DIRECTORY_OTHER', 'Synthetic other facility', 'hospital')",
            )
            .bind(foreign_facility_id)
            .execute(&pool)
            .await
            .unwrap();

            let category_id = Uuid::new_v4();
            let foreign_category_id = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO inventory_categories(id, facility_id, code, name)
                 VALUES ($1, $2, 'DIRECTORY_CAT', 'Synthetic Fitting%_ Category'),
                        ($3, $4, 'DIRECTORY_CAT', 'ForeignCategoryDirectory')",
            )
            .bind(category_id)
            .bind(facility_id)
            .bind(foreign_category_id)
            .bind(foreign_facility_id)
            .execute(&pool)
            .await
            .unwrap();

            let supplier_id = Uuid::new_v4();
            let foreign_supplier_id = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO inventory_suppliers(id, facility_id, code, name, contact_name)
                 VALUES ($1, $2, 'DIRECTORY_SUP', 'Synthetic Fitting%_ Supplier', 'ContactOnlyDirectory'),
                        ($3, $4, 'DIRECTORY_SUP', 'ForeignSupplierDirectory', NULL)",
            )
            .bind(supplier_id)
            .bind(facility_id)
            .bind(foreign_supplier_id)
            .bind(foreign_facility_id)
            .execute(&pool)
            .await
            .unwrap();

            let default_category =
                Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_CATEGORY_MED_ID);
            let category_match = Uuid::new_v4();
            let supplier_match = Uuid::new_v4();
            let both_match = Uuid::new_v4();
            let imported_id = Uuid::new_v4();
            for (id, code, name, facility, category, supplier, active) in [
                (category_match, "DIRECTORY_CATEGORY", "Synthetic category match", facility_id, category_id, None, true),
                (supplier_match, "DIRECTORY_SUPPLIER", "Synthetic supplier match", facility_id, default_category, Some(supplier_id), true),
                (both_match, "DIRECTORY_BOTH", "Synthetic both match", facility_id, category_id, Some(supplier_id), true),
                (imported_id, "DIRECTORY_IMPORTED", "Synthetic malformed legacy item", facility_id, foreign_category_id, Some(foreign_supplier_id), true),
                (Uuid::new_v4(), "DIRECTORY_RETIRED", "Synthetic retired item", facility_id, category_id, None, false),
                (Uuid::new_v4(), "DIRECTORY_WILDCARD", "Synthetic FittingXY item", facility_id, default_category, None, true),
                (Uuid::new_v4(), "DIRECTORY_FOREIGN", "Synthetic Fitting%_ item", foreign_facility_id, foreign_category_id, Some(foreign_supplier_id), true),
            ] {
                // The imported fixture is written before the same-facility source guards.
                sqlx::query(
                    "INSERT INTO inventory_items(id, facility_id, category_id, primary_supplier_id,
                                                 code, name, item_type, unit, is_active, updated_at)
                     VALUES ($1, $2, $3, $4, $5, $6, 'supply', 'box', $7,
                             TIMESTAMPTZ '2026-01-01 00:00:00+00')",
                )
                .bind(id)
                .bind(facility)
                .bind(category)
                .bind(supplier)
                .bind(code)
                .bind(name)
                .bind(active)
                .execute(&pool)
                .await
                .unwrap();
            }
            ([category_match, supplier_match, both_match], supplier_id, imported_id)
        })
        .await;
    enroll_owner_test_passkey(&app).await;
    let actor = Actor::login(&app, "owner@hms.local").await;

    matching_ids.sort_unstable_by(|left, right| right.cmp(left));
    let search = "search=fItTiNg%25_&limit=1";
    let mut query = search.to_owned();
    for (index, expected_id) in matching_ids.iter().enumerate() {
        let page = search_items(&app, &actor, &query).await;
        let rows = page["data"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], expected_id.to_string());
        assert_eq!(page["page"]["limit"], 1);
        let has_next = index + 1 < matching_ids.len();
        assert_eq!(page["page"]["has_next"], has_next);
        if has_next {
            let cursor = page["page"]["next_cursor"].as_str().unwrap();
            query = format!("{search}&cursor={cursor}");
        } else {
            assert!(page["page"]["next_cursor"].is_null());
        }
    }

    let filtered = search_items(
        &app,
        &actor,
        &format!("search=fitting%25_&supplier={supplier_id}"),
    )
    .await;
    assert_eq!(filtered["data"].as_array().unwrap().len(), 2);

    for term in [
        "ForeignCategoryDirectory",
        "ForeignSupplierDirectory",
        "ContactOnlyDirectory",
    ] {
        let page = search_items(&app, &actor, &format!("search={term}")).await;
        assert!(page["data"].as_array().unwrap().is_empty(), "{term}");
    }
    let page = search_items(&app, &actor, "search=directory_imported").await;
    let rows = page["data"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], imported_id.to_string());
    assert!(rows[0]["category_name"].is_null());
}

#[tokio::test]
async fn inventory_item_expiring_filter_limits_results_to_the_positive_stock_window() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let category_id = Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_CATEGORY_MED_ID);
    let location_id = Uuid::from_u128(hms_db::provision::DEFAULT_PHARMACY_STORE_ID);

    for (code, days_until_expiry, quantity_on_hand) in [
        ("DIRECTORYEXPIRY-EXPIRED", -1_i32, 5_i64),
        ("DIRECTORYEXPIRY-TODAY", 0, 5),
        ("DIRECTORYEXPIRY-LASTDAY", 30, 5),
        ("DIRECTORYEXPIRY-LATER", 31, 5),
        ("DIRECTORYEXPIRY-DEPLETED", 7, 0),
    ] {
        let item_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO inventory_items (id, facility_id, category_id, code, name, item_type, unit)
             VALUES ($1, $2, $3, $4, 'Synthetic expiry item', 'supply', 'box')",
        )
        .bind(item_id)
        .bind(facility_id)
        .bind(category_id)
        .bind(code)
        .execute(&pool)
        .await
        .expect("expiry fixture item inserts");

        sqlx::query(
            "INSERT INTO stock_batches (id, facility_id, item_id, location_id, batch_number, expires_on, quantity_on_hand)
             VALUES ($1, $2, $3, $4, $5, CURRENT_DATE + $6::int, $7)",
        )
        .bind(Uuid::new_v4())
        .bind(facility_id)
        .bind(item_id)
        .bind(location_id)
        .bind(code)
        .bind(days_until_expiry)
        .bind(quantity_on_hand)
        .execute(&pool)
        .await
        .expect("expiry fixture batch inserts");
    }

    let result = search_items(
        &app,
        &owner,
        &format!("search=directoryexpiry&status=expiring&location={location_id}"),
    )
    .await;
    let mut codes: Vec<_> = result["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["code"].as_str().unwrap())
        .collect();
    codes.sort_unstable();
    assert_eq!(codes, ["DIRECTORYEXPIRY-LASTDAY", "DIRECTORYEXPIRY-TODAY"]);
}

#[tokio::test]
async fn stock_batch_lists_keep_local_history_and_hide_foreign_references() {
    let local_item = Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID);
    let local_location = Uuid::from_u128(hms_db::provision::DEFAULT_PHARMACY_STORE_ID);
    let (app, malformed_batch_ids) =
        app_with_inventory_batches_before_location_guard(|pool, facility_id| async move {
            let foreign_facility = Uuid::new_v4();
            let foreign_category = Uuid::new_v4();
            let foreign_item = Uuid::new_v4();
            let foreign_location = Uuid::new_v4();
            let historical_local_location = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO facilities (id, code, name, deployment_profile)
                 VALUES ($1, 'BATCH_REFERENCE_OTHER', 'Synthetic other facility', 'hospital')",
            )
            .bind(foreign_facility)
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO inventory_categories (id, facility_id, code, name)
                 VALUES ($1, $2, 'BATCH_CATEGORY', 'Synthetic other category')",
            )
            .bind(foreign_category)
            .bind(foreign_facility)
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO inventory_items (id, facility_id, category_id, code, name, item_type, unit)
                 VALUES ($1, $2, $3, 'BATCH_ITEM', 'Synthetic other item', 'supply', 'box')",
            )
            .bind(foreign_item)
            .bind(foreign_facility)
            .bind(foreign_category)
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO storage_locations (id, facility_id, code, name, is_active)
                 VALUES ($1, $2, 'BATCH_LOCATION', 'Synthetic other location', TRUE),
                        ($3, $4, 'BATCH_LOCATION', 'Synthetic local historical location', FALSE)",
            )
            .bind(foreign_location)
            .bind(foreign_facility)
            .bind(historical_local_location)
            .bind(facility_id)
            .execute(&pool)
            .await
            .unwrap();

            let foreign_item_batch = Uuid::new_v4();
            let foreign_location_batch = Uuid::new_v4();
            for (id, item, location, number, order) in [
                (Uuid::new_v4(), local_item, historical_local_location, "LOCAL-HISTORICAL", 0_i32),
                (Uuid::new_v4(), local_item, local_location, "LOCAL-CURRENT", 1),
                (foreign_item_batch, foreign_item, local_location, "FOREIGN-ITEM", 2),
                (foreign_location_batch, local_item, foreign_location, "FOREIGN-LOCATION", 3),
            ] {
                sqlx::query(
                    "INSERT INTO stock_batches (id, facility_id, item_id, location_id, batch_number,
                                                 quantity_on_hand, received_at)
                     VALUES ($1, $2, $3, $4, $5, 7, now() + INTERVAL '1 year' + $6::int * INTERVAL '1 second')",
                )
                .bind(id)
                .bind(facility_id)
                .bind(item)
                .bind(location)
                .bind(number)
                .bind(order)
                .execute(&pool)
                .await
                .expect("historical batch inserts before reference guards");
            }
            vec![foreign_item_batch, foreign_location_batch]
        })
        .await;
    let owner = Actor::login(&app, "owner@hms.local").await;

    for path in [
        "/api/v2/inventory/stock-batches?limit=2".to_owned(),
        format!("/api/v2/inventory/items/{local_item}/stock-batches?limit=2"),
    ] {
        let page =
            assert_json_status(api_get(app.clone(), &owner, path).await, StatusCode::OK).await;
        assert_eq!(page["data"].as_array().unwrap().len(), 2);
        assert_eq!(page["data"][0]["batch_number"], "LOCAL-CURRENT");
        assert_eq!(page["data"][1]["batch_number"], "LOCAL-HISTORICAL");
        assert_eq!(
            page["data"][1]["location_name"],
            "Synthetic local historical location"
        );
    }

    let pool = app.db_pool().await;
    let retained_quantities: Vec<i64> = sqlx::query_scalar(
        "SELECT quantity_on_hand FROM stock_batches WHERE facility_id=$1 AND id=ANY($2)",
    )
    .bind(app.state().facility_id())
    .bind(malformed_batch_ids)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(retained_quantities, [7, 7]);
}
