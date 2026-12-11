use super::*;

#[tokio::test]
async fn effective_service_price_versions_reject_overlap_and_preserve_issued_financial_evidence() {
    let app = app().await;
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, owner_id, PatientDataVisibility::Demographics).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let db = app.db_pool().await;
    let facility = app.state().facility_id();
    let service = Uuid::from_u128(hms_db::provision::DEFAULT_SERVICE_CONSULTATION_ID);
    let base_path = format!("/api/v2/billing/service-catalog/{service}/price-baseline");
    let versions_path = format!("/api/v2/billing/service-catalog/{service}/price-versions");
    let baseline = assert_json_status(
        api_get(app.clone(), &owner, base_path).await,
        StatusCode::OK,
    )
    .await;
    let price_id = baseline["data"]["id"].as_str().unwrap();
    let today = baseline["data"]["utc_day"]
        .as_str()
        .unwrap()
        .parse::<chrono::NaiveDate>()
        .unwrap();
    let patient: Uuid =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 LIMIT 1")
            .bind(facility)
            .fetch_one(&db)
            .await
            .unwrap();
    let invoice_path = "/api/v2/billing/invoices";
    let invoice_input = json!({"patient_id": patient,"service_price_id": price_id,"quantity": 1});
    let prior = assert_json_status(
        api_post_json(app.clone(), &owner, invoice_path, invoice_input.clone()).await,
        StatusCode::OK,
    )
    .await;
    let prior_invoice = prior["data"]["id"].as_str().unwrap();
    let prior_invoice_id = prior_invoice.parse::<Uuid>().unwrap();
    let claim = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/nhis/claims",
            json!({"invoice_id": prior_invoice}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let claim_id = claim["data"]["id"].as_str().unwrap();
    let receivable_path = format!("/api/v2/nhis/claims/{claim_id}/ar-state");
    let receivable = assert_json_status(
        api_get(app.clone(), &owner, &receivable_path).await,
        StatusCode::OK,
    )
    .await;

    let request_id = Uuid::new_v4();
    let amount = baseline["data"]["amount_minor"].as_i64().unwrap() + 175;
    let tomorrow = today.checked_add_days(chrono::Days::new(1)).unwrap();
    let day_after = tomorrow.checked_add_days(chrono::Days::new(1)).unwrap();
    let request = json!({"client_request_id":request_id,"baseline_price_id":price_id,"amount_minor":amount,
        "effective_from":today,"effective_until":tomorrow,"reason":"Synthetic governed rate adjustment"});
    assert_eq!(
        api_post_json(app.clone(), &limited, &versions_path, request.clone())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let result = assert_json_status(
        api_post_json(app.clone(), &owner, &versions_path, request.clone()).await,
        StatusCode::OK,
    )
    .await;
    let new_price = result["data"]["version"]["id"].as_str().unwrap();
    let replay = assert_json_status(
        api_post_json(app.clone(), &owner, &versions_path, request.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(replay["data"], result["data"]);
    let receipt = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("{versions_path}/receipts/{request_id}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(receipt["data"], result["data"]);
    let mut overlap = request.clone();
    overlap["client_request_id"] = json!(Uuid::new_v4());
    let denied = assert_json_status(
        api_post_json(app.clone(), &owner, &versions_path, overlap.clone()).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(denied["error"]["code"], "service_price_period_overlap");
    overlap["effective_from"] = json!(tomorrow);
    overlap["effective_until"] = json!(day_after);
    let next = assert_json_status(
        api_post_json(app.clone(), &owner, &versions_path, overlap).await,
        StatusCode::OK,
    )
    .await;
    let future = next["data"]["version"]["id"].as_str().unwrap();

    for stale in [price_id, future] {
        let denied = assert_json_status(
            api_post_json(
                app.clone(),
                &owner,
                invoice_path,
                json!({"patient_id":patient,"service_price_id":stale,"quantity":1}),
            )
            .await,
            StatusCode::CONFLICT,
        )
        .await;
        assert_eq!(denied["error"]["code"], "invoice_service_price_changed");
    }
    let current_catalog = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/billing/service-catalog?limit=1&service_id={service}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(current_catalog["data"][0]["active_price_id"], new_price);
    let new_invoice = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            invoice_path,
            json!({"patient_id":patient,"service_price_id":new_price,"quantity":1}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(new_invoice["data"]["gross_amount_minor"], amount);

    let line: (Uuid, i64) = sqlx::query_as("SELECT service_price_id,unit_amount_minor FROM invoice_lines WHERE facility_id=$1 AND invoice_id=$2")
        .bind(facility).bind(prior_invoice_id).fetch_one(&db).await.unwrap();
    assert_eq!(line.0.to_string(), price_id);
    assert_eq!(Some(line.1), prior["data"]["gross_amount_minor"].as_i64());
    let current_claim = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/nhis/claims/{claim_id}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(current_claim["data"], claim["data"]);
    let current_receivable =
        assert_json_status(api_get(app, &owner, receivable_path).await, StatusCode::OK).await;
    assert_eq!(current_receivable["data"], receivable["data"]);
}
