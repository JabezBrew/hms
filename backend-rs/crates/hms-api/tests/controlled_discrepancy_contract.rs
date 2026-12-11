mod support;

use support::*;

const DISCREPANCIES: &str = "/api/v2/pharmacy/controlled-substances/discrepancies";

#[tokio::test]
async fn controlled_discrepancy_pages_scope_by_register_item_and_location_before_pagination() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_feature(&app, owner, FeatureKey::Inventory).await;
    let limited_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_feature(&app, limited_id, FeatureKey::Inventory).await;
    grant_test_permission(&app, limited_id, PermissionCode::InventoryView).await;
    grant_test_patient_visibility(&app, limited_id, PatientDataVisibility::Demographics).await;
    grant_test_permission(&app, owner, PermissionCode::ControlledSubstanceManage).await;
    grant_test_patient_visibility(&app, owner, PatientDataVisibility::Demographics).await;

    let category = Uuid::new_v4();
    let item = Uuid::new_v4();
    let other_item = Uuid::new_v4();
    let location = Uuid::new_v4();
    let other_location = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO inventory_categories (id,facility_id,code,name)
         VALUES ($1,$2,'SYN-DISCREPANCY','Synthetic controlled discrepancy')",
    )
    .bind(category)
    .bind(facility)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO inventory_items (id,facility_id,category_id,code,name,item_type,unit,controlled)
         VALUES ($1,$3,$4,'SYN-COUNT-ITEM','Synthetic count item','controlled_substance','unit',true),
                ($2,$3,$4,'SYN-OTHER-ITEM','Synthetic other item','controlled_substance','unit',true)",
    )
    .bind(item)
    .bind(other_item)
    .bind(facility)
    .bind(category)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO storage_locations (id,facility_id,code,name)
         VALUES ($1,$3,'SYN-COUNT-LOCATION','Synthetic count location'),
                ($2,$3,'SYN-OTHER-LOCATION','Synthetic other location')",
    )
    .bind(location)
    .bind(other_location)
    .bind(facility)
    .execute(&pool)
    .await
    .unwrap();
    let anchor = insert_register_entry(&pool, facility, item, location, 0).await;
    let later = insert_register_entry(&pool, facility, item, location, 2).await;
    let earlier = insert_register_entry(&pool, facility, item, location, 1).await;
    let wrong_location = insert_register_entry(&pool, facility, item, other_location, 3).await;
    let wrong_item = insert_register_entry(&pool, facility, other_item, location, 4).await;
    let later_id = insert_discrepancy(&pool, facility, later).await;
    let earlier_id = insert_discrepancy(&pool, facility, earlier).await;
    insert_discrepancy(&pool, facility, wrong_location).await;
    let wrong_item_id = insert_discrepancy(&pool, facility, wrong_item).await;

    let manager = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let scoped = format!("{DISCREPANCIES}?register_id={anchor}&limit=1");
    let denied = api_get(app.clone(), &limited, &scoped).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    let first = assert_json_status(
        api_get(app.clone(), &manager, &scoped).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        first["data"],
        json!([{
            "id": later_id,
            "register_entry_id": later,
            "category": "missing",
            "expected_balance": 9,
            "actual_count": 8,
            "quantity_delta": -1,
            "reason": "Synthetic recorded count reason",
            "status": "logged",
            "severity": "high",
            "created_at": "2030-04-30T09:02:00Z",
        }])
    );
    assert_eq!(first["page"]["has_next"], true);
    let cursor = first["page"]["next_cursor"].as_str().unwrap();
    let second = assert_json_status(
        api_get(app.clone(), &manager, format!("{scoped}&cursor={cursor}")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(second["data"].as_array().unwrap().len(), 1);
    assert_eq!(second["data"][0]["id"], earlier_id.to_string());
    assert_eq!(second["page"]["has_next"], false);

    let global = assert_json_status(
        api_get(app.clone(), &manager, format!("{DISCREPANCIES}?limit=1")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(global["data"][0]["id"], wrong_item_id.to_string());

    let missing = api_get(
        app,
        &manager,
        format!("{DISCREPANCIES}?register_id={}", Uuid::new_v4()),
    )
    .await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
}

async fn insert_register_entry(
    pool: &hms_db::PgPool,
    facility: Uuid,
    item: Uuid,
    location: Uuid,
    minute: i32,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO controlled_substance_register
           (id,facility_id,item_id,location_id,movement_type,quantity_delta,balance_after,created_at)
         VALUES (gen_random_uuid(),$1,$2,$3,'count',CASE WHEN $4=0 THEN 0 ELSE -1 END,8,
                 TIMESTAMPTZ '2030-04-30 09:00:00Z' + make_interval(mins => $4))
         RETURNING id",
    )
    .bind(facility)
    .bind(item)
    .bind(location)
    .bind(minute)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn insert_discrepancy(pool: &hms_db::PgPool, facility: Uuid, entry: Uuid) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO controlled_substance_discrepancies
           (id,facility_id,register_entry_id,category,expected_balance,actual_count,quantity_delta,reason,created_at)
         SELECT gen_random_uuid(),facility_id,id,'missing',9,8,-1,'Synthetic recorded count reason',created_at
         FROM controlled_substance_register WHERE facility_id=$1 AND id=$2 RETURNING id",
    )
    .bind(facility)
    .bind(entry)
    .fetch_one(pool)
    .await
    .unwrap()
}
