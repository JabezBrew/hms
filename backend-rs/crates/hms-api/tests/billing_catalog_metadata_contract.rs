mod support;

use support::*;

const ROOT: &str = "/api/v2/billing/catalog-administration";

async fn change(app: &TestApp, actor: &Actor, input: Value, status: StatusCode) -> Value {
    assert_json_status(
        api_post_json(app.clone(), actor, format!("{ROOT}/changes"), input).await,
        status,
    )
    .await
}

#[tokio::test]
async fn billing_catalog_metadata_reviews_preserve_original_receipts_and_prices() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let other_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    for permission in [
        PermissionCode::BillingManage,
        PermissionCode::BillingView,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, other_id, permission).await;
    }
    grant_test_feature(&app, other_id, FeatureKey::Billing).await;
    grant_test_patient_visibility(&app, other_id, PatientDataVisibility::Demographics).await;
    enroll_test_passkey(&app, owner_id).await;
    enroll_test_passkey(&app, other_id).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let peer = Actor::login(&app, "limited@hms.local").await;

    let service: Uuid = sqlx::query_scalar(
        "SELECT id FROM service_catalog WHERE facility_id=$1 AND code='CONSULT'",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    let price_rows = || {
        sqlx::query_scalar::<_, Value>(
            "SELECT to_jsonb(price) FROM service_prices price WHERE facility_id=$1 AND service_id=$2 ORDER BY id",
        ).bind(facility).bind(service).fetch_all(&pool)
    };
    let prices_before = price_rows().await.unwrap();
    assert!(!prices_before.is_empty());

    let category_request = json!({"client_request_id": Uuid::new_v4(), "change": {
        "action": "create_category", "name": "Consulting", "description": null
    }});
    let category = change(&app, &owner, category_request, StatusCode::OK).await["data"]["result"]
        ["category"]
        .clone();
    let category_id = category["id"].as_str().unwrap();
    let category_version = category["version"].as_i64().unwrap();
    let original = Uuid::new_v4();
    let reviewed = json!({"client_request_id": original, "change": {
        "action": "correct_service", "id": service, "expected_version": 1,
        "name": "Consultation review", "description": "Reviewed service label",
        "category": {"action": "assign", "id": category_id, "expected_version": category_version}
    }});
    let receipt = change(&app, &owner, reviewed.clone(), StatusCode::OK).await["data"].clone();
    assert_eq!(receipt["recorded_by_user_id"], owner_id.to_string());
    assert_eq!(receipt["result"]["service"]["name"], "Consultation review");
    assert_eq!(receipt["result"]["service"]["category_id"], category_id);
    assert_eq!(receipt["result"]["service"]["version"], 2);
    assert_eq!(receipt["result"]["service"]["code"], "CONSULT");
    assert_eq!(receipt["result"]["service"]["active"], true);

    let projected: String = sqlx::query_scalar(
        "SELECT title FROM search_documents WHERE facility_id=$1 AND resource_type='billing' AND resource_id=$2",
    ).bind(facility).bind(service).fetch_one(&pool).await.unwrap();
    assert_eq!(projected, "Consultation review");
    assert_eq!(price_rows().await.unwrap(), prices_before);

    let path = format!("{ROOT}/changes/{original}");
    assert_json_status(
        api_get(app.clone(), &peer, &path).await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(
        assert_json_status(api_get(app.clone(), &owner, &path).await, StatusCode::OK).await["data"],
        receipt
    );
    assert_eq!(
        change(&app, &owner, reviewed.clone(), StatusCode::OK).await["data"],
        receipt
    );
    let mut different = reviewed.clone();
    different["change"]["name"] = json!("Different review");
    assert_eq!(
        change(&app, &owner, different, StatusCode::CONFLICT).await["error"]["code"],
        "billing_catalog_request_conflict"
    );

    let retirement = json!({"client_request_id": Uuid::new_v4(), "change": {
        "action": "set_category_availability", "id": category_id,
        "expected_version": category_version, "active": false
    }});
    assert_eq!(
        change(&app, &owner, retirement.clone(), StatusCode::CONFLICT).await["error"]["code"],
        "billing_catalog_category_in_use"
    );
    let mut clear = reviewed;
    clear["client_request_id"] = json!(Uuid::new_v4());
    clear["change"]["expected_version"] = json!(2);
    clear["change"]["category"] = json!({"action":"clear"});
    assert!(
        change(&app, &owner, clear.clone(), StatusCode::OK).await["data"]["result"]["service"]
            ["category_id"]
            .is_null()
    );
    assert_eq!(
        change(&app, &owner, retirement, StatusCode::OK).await["data"]["result"]["category"]
            ["active"],
        false
    );
    clear["client_request_id"] = json!(Uuid::new_v4());
    clear["change"]["expected_version"] = json!(3);
    let noop = change(&app, &owner, clear, StatusCode::OK).await["data"].clone();
    assert_eq!(noop["changed"], false);
    assert_eq!(noop["result"]["service"]["version"], 3);

    assert_eq!(
        assert_json_status(api_get(app.clone(), &owner, &path).await, StatusCode::OK).await["data"],
        receipt
    );
    assert_eq!(price_rows().await.unwrap(), prices_before);
}
