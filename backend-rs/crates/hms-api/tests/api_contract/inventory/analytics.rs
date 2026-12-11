use super::*;

const REPORT: &str = "/api/v2/inventory/analytics/consumption";

#[tokio::test]
async fn posted_dispensing_is_scoped_exact_and_paged_before_projection() {
    let highest = Uuid::from_u128(29);
    let lowest = Uuid::from_u128(28);
    let (app, ()) = app_with_inventory_batches_before_location_guard(|pool, facility| async move {
        let item = Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID);
        let location = Uuid::from_u128(hms_db::provision::DEFAULT_PHARMACY_STORE_ID);
        let foreign = Uuid::new_v4();
        let malformed_batch = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO facilities (id,code,name,deployment_profile)
             VALUES ($1,'DISPENSING_OTHER','Synthetic other facility','hospital')",
        )
        .bind(foreign)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO stock_batches (id,facility_id,item_id,location_id,batch_number,quantity_on_hand)
             VALUES ($1,$2,$3,$4,'SYNTHETIC-DISPENSING-LOT',0)",
        )
        .bind(malformed_batch)
        .bind(foreign)
        .bind(item)
        .bind(location)
        .execute(&pool)
        .await
        .unwrap();

        let same_time = "2020-01-01T00:00:00Z";
        for (id, owner, batch, kind, quantity, unit, time) in [
            (highest, facility, None, "dispense", i64::MIN, Some("tablet"), same_time),
            (lowest, facility, None, "dispense", -2, None, same_time),
            (Uuid::new_v4(), facility, None, "dispense", -3, Some("tablet"), "2020-01-08T00:00:00Z"),
            (Uuid::new_v4(), facility, None, "dispense", -4, None, "2019-12-31T23:59:59Z"),
            (Uuid::new_v4(), facility, None, "dispense", 5, Some("tablet"), same_time),
            (Uuid::new_v4(), facility, None, "transfer_out", -6, None, same_time),
            (Uuid::new_v4(), facility, None, "adjustment", -7, None, same_time),
            (Uuid::new_v4(), foreign, None, "dispense", -8, None, "2020-01-02T00:00:00Z"),
            (Uuid::new_v4(), facility, Some(malformed_batch), "dispense", -9, None, "2020-01-02T00:00:00Z"),
        ] {
            sqlx::query(
                "INSERT INTO stock_movements (id,facility_id,item_id,location_id,batch_id,movement_type,
                                              quantity,balance_after,reason,stock_unit,created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,0,'synthetic report posting',$8,$9::text::timestamptz)",
            )
            .bind(id)
            .bind(owner)
            .bind(item)
            .bind(location)
            .bind(batch)
            .bind(kind)
            .bind(quantity)
            .bind(unit)
            .bind(time)
            .execute(&pool)
            .await
            .unwrap();
        }
    })
    .await;

    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let path =
        format!("{REPORT}?start_at=2020-01-01T00:00:00Z&end_at=2020-01-08T00:00:00Z&limit=1");
    assert_json_status(
        api_get(app.clone(), &limited, &path).await,
        StatusCode::FORBIDDEN,
    )
    .await;
    let first = assert_json_status(api_get(app.clone(), &owner, &path).await, StatusCode::OK).await;
    let first_row = &first["data"][0];
    assert_eq!(first_row["id"], json!(highest));
    assert_eq!(first_row["quantity_issued"], "9223372036854775808");
    assert_eq!(first_row["stock_unit"], "tablet");
    assert_eq!(first_row["posted_at"], "2020-01-01T00:00:00Z");
    assert_eq!(first_row.as_object().unwrap().len(), 6);
    assert!(first_row["item_name"].is_string());
    assert!(first_row["location_name"].is_string());
    assert_eq!(first["page"]["has_next"], true);

    let cursor = first["page"]["next_cursor"].as_str().unwrap();
    let second = assert_json_status(
        api_get(app.clone(), &owner, format!("{path}&cursor={cursor}")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(second["data"][0]["id"], json!(lowest));
    assert_eq!(second["data"][0]["quantity_issued"], "2");
    assert!(second["data"][0]["stock_unit"].is_null());
    assert_eq!(second["page"]["has_next"], false);
    assert_json_status(
        api_get(app.clone(), &owner, format!("{path}&cursor=invalid")).await,
        StatusCode::BAD_REQUEST,
    )
    .await;
    let changed_window = format!(
        "{REPORT}?start_at=2020-01-02T00:00:00Z&end_at=2020-01-08T00:00:00Z&cursor={cursor}"
    );
    assert_json_status(
        api_get(app.clone(), &owner, changed_window).await,
        StatusCode::BAD_REQUEST,
    )
    .await;
    let oversized = format!("{REPORT}?start_at=2020-01-01T00:00:00Z&end_at=2021-01-01T00:00:00Z");
    assert_json_status(
        api_get(app, &owner, oversized).await,
        StatusCode::BAD_REQUEST,
    )
    .await;
}
