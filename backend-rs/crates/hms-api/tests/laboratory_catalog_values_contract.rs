//! Catalogue annotations cross the mounted routes and keep exact original evidence.
mod support;
use support::*;

const PASSWORD: &str = "Synthetic!CatalogueValues063";

async fn manager() -> (TestApp, String, Uuid) {
    let app = app().await;
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_permission(&app, user, PermissionCode::LaboratoryCatalogManage).await;
    grant_test_feature(&app, user, FeatureKey::Laboratory).await;
    let initial = raw_password_login(&app, "limited@hms.local", "ChangeMe123!", None).await;
    assert_eq!(initial.status(), StatusCode::OK);
    let initial = json_body(initial).await;
    let changed = fixture_json_post(
        &app,
        initial["data"]["access_token"].as_str(),
        "/api/v2/auth/password",
        json!({"current_password":"ChangeMe123!","new_password":PASSWORD}),
    )
    .await;
    assert_eq!(changed.status(), StatusCode::OK);
    let (login, _, _) = login_with_password(app.clone(), "limited@hms.local", PASSWORD).await;
    let fresh = fixture_json_post(
        &app,
        Some(&login),
        "/api/v2/auth/reauthenticate",
        json!({"current_password":PASSWORD}),
    )
    .await;
    assert_eq!(fresh.status(), StatusCode::OK);
    let token = json_body(fresh).await["data"]["access_token"]
        .as_str()
        .unwrap()
        .to_owned();
    (app, token, user)
}

async fn get(app: &TestApp, token: &str, path: &str) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn ok(response: axum::response::Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    json_body(response).await["data"].clone()
}

async fn billing_prices(pool: &sqlx::PgPool, facility: Uuid) -> Value {
    sqlx::query_scalar(
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(id,service_id,amount_minor,currency,active)
                    ORDER BY id),'[]'::jsonb) FROM service_prices WHERE facility_id=$1",
    )
    .bind(facility)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn catalog_values_validate_explicit_bounds_keep_exact_original_and_leave_billing_prices_intact(
) {
    let (app, token, actor) = manager().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let test: Uuid =
        sqlx::query_scalar("SELECT id FROM lab_tests WHERE facility_id=$1 ORDER BY id LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .unwrap();
    let panel: Uuid =
        sqlx::query_scalar("SELECT id FROM lab_panels WHERE facility_id=$1 ORDER BY id LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .unwrap();
    let path = format!("/api/v2/laboratory/catalog-values/test/{test}");
    let panel_path = format!("/api/v2/laboratory/catalog-values/panel/{panel}");
    let empty = json!({"list_price":null,"reference_ranges":[]});
    let initial = ok(get(&app, &token, &path).await).await;
    let initial_panel = ok(get(&app, &token, &panel_path).await).await;
    assert_eq!(initial["values"], empty);
    assert_eq!(initial_panel["values"], empty);
    assert_eq!(
        get(
            &app,
            &token,
            &format!("/api/v2/laboratory/catalog-values/panel/{test}")
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let billing_before = billing_prices(&pool, facility).await;
    let ranges = json!([
        {"label":"Synthetic method","lower":"-1.2500","upper":"0","unit":"U/L","source_citation":"Synthetic IFU revision 3, page 2"},
        {"label":"Synthetic check","lower":null,"upper":"0.0001","unit":"U/L","source_citation":"Synthetic SOP section 6"}
    ]);
    let key = Uuid::new_v4();
    let original_input = json!({"client_request_id":key,"expected_version":initial["version"],
        "values":{"list_price":{"currency":"GHS","amount_minor":0},"reference_ranges":ranges},
        "reason":"  Synthetic facility review  "});

    let mut reversed = original_input.clone();
    reversed["values"]["reference_ranges"][0]["lower"] = json!("0.0001");
    let mut uncited = original_input.clone();
    uncited["values"]["reference_ranges"][0]["source_citation"] = json!(" ");
    let mut missing = original_input.clone();
    missing["values"]["reference_ranges"][1]
        .as_object_mut()
        .unwrap()
        .remove("lower");
    let mut unsupported_currency = original_input.clone();
    unsupported_currency["values"]["list_price"]["currency"] = json!("USD");
    for body in [reversed, uncited, missing, unsupported_currency] {
        assert_eq!(
            fixture_json_post(&app, Some(&token), &path, body)
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    let mut invalid_panel = original_input.clone();
    invalid_panel["expected_version"] = initial_panel["version"].clone();
    assert_eq!(
        fixture_json_post(&app, Some(&token), &panel_path, invalid_panel)
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(ok(get(&app, &token, &path).await).await, initial);

    let accepted =
        ok(fixture_json_post(&app, Some(&token), &path, original_input.clone()).await).await;
    assert_eq!(accepted["before"], initial);
    assert_eq!(accepted["after"]["values"], original_input["values"]);
    assert_eq!(
        accepted["reviewed_input"]["reason"],
        "Synthetic facility review"
    );
    assert_eq!(accepted["recorded_by_user_id"], actor.to_string());
    assert_eq!(accepted["changed"], true);
    let next_version = initial["version"].as_str().unwrap().parse::<u64>().unwrap() + 1;
    assert_eq!(accepted["after"]["version"], next_version.to_string());
    assert_eq!(ok(get(&app, &token, &path).await).await, accepted["after"]);
    assert_eq!(
        ok(fixture_json_post(&app, Some(&token), &path, original_input.clone()).await).await,
        accepted
    );

    let shared_path = format!("/api/v2/laboratory/test-catalog/{test}/turnaround-corrections");
    let cross_family = fixture_json_post(
        &app,
        Some(&token),
        &shared_path,
        json!({"client_request_id":key,"expected_version":accepted["after"]["version"],
        "turnaround_hours":1,"reason":"Synthetic collision"}),
    )
    .await;
    assert_eq!(cross_family.status(), StatusCode::CONFLICT);

    let stale = fixture_json_post(&app, Some(&token), &path,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":initial["version"],"values":empty,"reason":"Stale"})).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let noop = ok(fixture_json_post(&app, Some(&token), &path,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":accepted["after"]["version"],"values":accepted["after"]["values"],"reason":"Reviewed unchanged"})).await).await;
    assert_eq!(noop["changed"], false);
    assert_eq!(noop["before"], noop["after"]);
    let cleared = ok(fixture_json_post(&app, Some(&token), &path,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":accepted["after"]["version"],"values":empty,"reason":"Clear configured values"})).await).await;
    assert_eq!(cleared["after"]["values"], empty);
    assert_eq!(cleared["changed"], true);

    let original_route = format!("/api/v2/laboratory/catalog-value-commands/{key}");
    assert_eq!(ok(get(&app, &token, &original_route).await).await, accepted);
    assert_eq!(billing_prices(&pool, facility).await, billing_before);
    let audit: Value = sqlx::query_scalar(
        "SELECT metadata FROM audit_events WHERE facility_id=$1 AND resource_id=$2
         AND event_type='laboratory.catalog.values' AND metadata->>'command_id'=$3",
    )
    .bind(facility)
    .bind(test)
    .bind(accepted["id"].as_str().unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audit, json!({"command_id":accepted["id"],"changed":true}));
}
