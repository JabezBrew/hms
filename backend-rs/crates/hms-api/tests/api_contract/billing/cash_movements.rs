use super::*;

const SESSIONS: &str = "/api/v2/billing/cash-sessions";

#[tokio::test]
async fn cash_movements_require_the_opening_actor_and_preserve_the_closed_balance() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, owner_id, PatientDataVisibility::Demographics).await;
    let other_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users(id,facility_id,email,display_name,password_hash,is_active,password_change_required)
         SELECT $1,facility_id,'cash-movement-other@hms.local','Synthetic cashier',password_hash,TRUE,FALSE
         FROM users WHERE id=$2",
    )
    .bind(other_id)
    .bind(owner_id)
    .execute(&pool)
    .await
    .unwrap();
    grant_test_feature(&app, other_id, FeatureKey::Billing).await;
    grant_test_patient_visibility(&app, other_id, PatientDataVisibility::Demographics).await;
    for permission in [
        PermissionCode::BillingManage,
        PermissionCode::BillingView,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, other_id, permission).await;
    }
    let owner = Actor::login(&app, "owner@hms.local").await;
    let other = Actor::login(&app, "cash-movement-other@hms.local").await;
    let drawer = Uuid::new_v4();
    sqlx::query("INSERT INTO cash_drawers(id,facility_id,code,name) VALUES ($1,$2,'movement-fixture','Synthetic drawer')")
        .bind(drawer).bind(facility).execute(&pool).await.unwrap();
    let opened = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            SESSIONS,
            json!({"drawer_id": drawer, "opening_float_minor": 1000}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let session = opened["data"]["id"].as_str().unwrap();
    let session_path = format!("{SESSIONS}/{session}");
    let path = format!("{session_path}/movements");
    let input = |id, kind, direction, amount| {
        json!({
            "client_request_id": id, "movement_type": kind, "direction": direction,
            "amount_minor": amount, "currency": "GHS", "reference": null, "notes": "Synthetic note",
        })
    };
    let first_id = Uuid::new_v4();
    let first = input(first_id, "expense", "out", 500);
    let denied = assert_json_status(
        api_post_json(app.clone(), &other, &path, first.clone()).await,
        StatusCode::FORBIDDEN,
    )
    .await;
    assert_eq!(denied["error"]["code"], "cash_movement_not_owner");
    let invalid = input(Uuid::new_v4(), "expense", "in", 500);
    assert_json_status(
        api_post_json(app.clone(), &owner, &path, invalid).await,
        StatusCode::BAD_REQUEST,
    )
    .await;
    let exceeds = input(Uuid::new_v4(), "cash_drop", "out", 1001);
    let exceeded = assert_json_status(
        api_post_json(app.clone(), &owner, &path, exceeds).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(exceeded["error"]["code"], "cash_movement_balance_invalid");

    let saved = assert_json_status(
        api_post_json(app.clone(), &owner, &path, first.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["data"]["reviewed_input"], first);
    assert_eq!(saved["data"]["recorded_by_user_id"], owner_id.to_string());
    let changed = input(first_id, "expense", "out", 501);
    let conflict = assert_json_status(
        api_post_json(app.clone(), &owner, &path, changed).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(conflict["error"]["code"], "cash_movement_request_conflict");
    assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            &path,
            input(Uuid::new_v4(), "float_in", "in", 200),
        )
        .await,
        StatusCode::OK,
    )
    .await;

    let page = assert_json_status(
        api_get(app.clone(), &other, format!("{path}?limit=1")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(page["data"].as_array().unwrap().len(), 1);
    assert_eq!(page["data"][0]["amount_minor"], 200);
    let next = page["page"]["next_cursor"].as_str().unwrap();
    let second = assert_json_status(
        api_get(app.clone(), &other, format!("{path}?limit=1&cursor={next}")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(second["data"][0]["amount_minor"], 500);
    assert_eq!(second["page"]["has_next"], false);

    let current = assert_json_status(
        api_get(app.clone(), &owner, &session_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(current["data"]["expected_cash_minor"], 700);
    let closed = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("{session_path}/close"),
            json!({"counted_cash_minor": 700}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(closed["data"]["expected_cash_minor"], 700);
    assert_eq!(closed["data"]["variance_minor"], 0);
    let later = input(Uuid::new_v4(), "float_in", "in", 1);
    let closed_error = assert_json_status(
        api_post_json(app.clone(), &owner, &path, later).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        closed_error["error"]["code"],
        "cash_movement_session_closed"
    );
    assert_eq!(
        assert_json_status(
            api_post_json(app.clone(), &owner, &path, first).await,
            StatusCode::OK
        )
        .await,
        saved
    );
    let receipt = format!("{path}/receipts/{first_id}");
    assert_eq!(
        assert_json_status(api_get(app.clone(), &owner, &receipt).await, StatusCode::OK).await,
        saved
    );
    assert_eq!(
        api_get(app.clone(), &other, &receipt).await.status(),
        StatusCode::NOT_FOUND
    );
    let audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE facility_id = $1 AND event_type = 'billing.cash_movement.recorded' AND metadata = '{}'::jsonb",
    )
    .bind(facility).fetch_one(&pool).await.unwrap();
    assert_eq!(audit_count, 2);
}
