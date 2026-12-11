use super::*;

#[tokio::test]
async fn cash_review_retains_exact_close_evidence_and_does_not_rewrite_the_ledger() {
    let app = app().await;
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, owner_id, PatientDataVisibility::Demographics).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let db = app.db_pool().await;
    let facility = app.state().facility_id();
    let drawer = Uuid::new_v4();
    sqlx::query("INSERT INTO cash_drawers (id, facility_id, code, name) VALUES ($1,$2,'cash-review-synthetic','Synthetic drawer')")
        .bind(drawer).bind(facility).execute(&db).await.unwrap();
    let opened = api_post_json(
        app.clone(),
        &owner,
        "/api/v2/billing/cash-sessions",
        json!({"drawer_id": drawer, "opening_float_minor": 1200}),
    )
    .await;
    let opened = assert_json_status(opened, StatusCode::OK).await;
    let session = opened["data"]["id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let path = format!("/api/v2/billing/cash-sessions/{session}");
    let review_path = format!("{path}/review");
    assert_eq!(
        api_get(app.clone(), &limited, &review_path).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        api_get(app.clone(), &owner, &review_path).await.status(),
        StatusCode::CONFLICT
    );

    let closed_path = format!("{path}/close");
    let close = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            &closed_path,
            json!({ "counted_cash_minor": 1150 }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let observed = assert_json_status(
        api_get(app.clone(), &owner, &review_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(observed["data"]["close"]["expected_cash_minor"], 1200);
    assert!(observed["data"]["review"].is_null());
    let request_id = Uuid::new_v4();
    let mut input = json!({
        "client_request_id": request_id,
        "expected_closed_at": "2000-01-01T00:00:00Z",
        "notes": "Synthetic variance review"
    });
    assert_eq!(
        api_post_json(app.clone(), &owner, &review_path, input.clone())
            .await
            .status(),
        StatusCode::CONFLICT
    );
    input["expected_closed_at"] = observed["data"]["close"]["closed_at"].clone();
    let saved = assert_json_status(
        api_post_json(app.clone(), &owner, &review_path, input.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        saved["data"]["review"]["notes"],
        "Synthetic variance review"
    );
    assert_eq!(saved["data"]["review"]["close"], observed["data"]["close"]);
    let replay = assert_json_status(
        api_post_json(app.clone(), &owner, &review_path, input.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["data"], replay["data"]);

    let receipt_path = format!("{review_path}?request_id={request_id}");
    let receipt = assert_json_status(
        api_get(app.clone(), &owner, &receipt_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["data"], receipt["data"]);
    assert_eq!(
        api_get(
            app.clone(),
            &owner,
            format!("{review_path}?request_id={}", Uuid::new_v4())
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    input["notes"] = json!("Changed attempt");
    assert_eq!(
        api_post_json(app.clone(), &owner, &review_path, input)
            .await
            .status(),
        StatusCode::CONFLICT
    );

    let current =
        assert_json_status(api_get(app.clone(), &owner, &path).await, StatusCode::OK).await;
    assert_eq!(current["data"], close["data"]);
    let events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE facility_id=$1
        AND resource_id=$2 AND event_type='billing.cash_session.reviewed' AND metadata='{}'::jsonb",
    )
    .bind(facility)
    .bind(session)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(events, 1);
    assert!(sqlx::query(
        "UPDATE cash_session_reviews SET notes='rewritten' WHERE cash_session_id=$1"
    )
    .bind(session)
    .execute(&db)
    .await
    .is_err());
}
