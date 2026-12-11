//! Actual catalogue-only actor and finite panel/turnaround producer controls.
mod support;
use support::*;

const PASSWORD: &str = "SyntheticPanel!Configuration052";

async fn manager() -> (TestApp, String) {
    let app = app().await;
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    sqlx::query("DELETE FROM user_patient_visibility WHERE user_id=$1")
        .bind(user)
        .execute(&app.db_pool().await)
        .await
        .unwrap();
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
    (app, token)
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

#[tokio::test]
async fn panel_creation_and_name_correction_keep_identity_and_exact_original() {
    let (app, token) = manager().await;
    let key = Uuid::new_v4();
    let create = json!({"client_request_id":key,"code":" panel052 ","name":" New panel ","is_active":false,"reason":"Synthetic review"});
    let original = ok(fixture_json_post(
        &app,
        Some(&token),
        "/api/v2/laboratory/panels",
        create.clone(),
    )
    .await)
    .await;
    let after = &original["revision"]["after"]["definition"];
    let id = after["id"].as_str().unwrap();
    assert_eq!(after["code"], "PANEL052");
    assert_eq!(after["version"], "1");
    assert_eq!(after["membership_generation"], "0");
    assert_eq!(after["is_active"], false);
    assert!(original["revision"]["before"].is_null());

    let duplicate = fixture_json_post(&app, Some(&token), "/api/v2/laboratory/panels",
        json!({"client_request_id":Uuid::new_v4(),"code":"panel052","name":"Duplicate","is_active":true,"reason":"Review"})).await;
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);
    let route = format!("/api/v2/laboratory/panels/{id}/definition-corrections");
    let changed = ok(fixture_json_post(&app, Some(&token), &route,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":"1","name":"Corrected name","reason":"Synthetic review"})).await).await;
    assert_eq!(changed["revision"]["before"]["definition"], *after);
    let corrected = &changed["revision"]["after"]["definition"];
    assert_eq!(corrected["id"], id);
    assert_eq!(corrected["code"], "PANEL052");
    assert_eq!(corrected["is_active"], false);
    assert_eq!(corrected["membership_generation"], "0");
    assert_eq!(corrected["version"], "2");
    assert_eq!(
        ok(get(
            &app,
            &token,
            &format!("/api/v2/laboratory/panels/{id}/definition")
        )
        .await)
        .await,
        *corrected
    );
    assert_eq!(
        ok(get(
            &app,
            &token,
            &format!("/api/v2/laboratory/catalog-configuration-commands/{key}")
        )
        .await)
        .await,
        original
    );
    assert_eq!(
        ok(fixture_json_post(&app, Some(&token), "/api/v2/laboratory/panels", create).await).await,
        original
    );
    let stale = fixture_json_post(&app, Some(&token), &route,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":"1","name":"Earlier name","reason":"Synthetic review"})).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_turnaround_is_explicit_positive_hours_or_unknown_and_never_rewrites_old_receipts() {
    let (app, token) = manager().await;
    let pool = app.db_pool().await;
    let id: Uuid =
        sqlx::query_scalar("SELECT id FROM lab_tests WHERE facility_id=$1 ORDER BY id LIMIT 1")
            .bind(app.state().facility_id())
            .fetch_one(&pool)
            .await
            .unwrap();
    let path = format!("/api/v2/laboratory/test-catalog/{id}/turnaround");
    let correction = format!("{path}-corrections");
    let initial = ok(get(&app, &token, &path).await).await;
    assert!(initial.get("turnaround_hours").unwrap().is_null());
    for rejected in [json!(0), json!(-1), json!(1.5)] {
        let response = fixture_json_post(&app, Some(&token), &correction,
            json!({"client_request_id":Uuid::new_v4(),"expected_version":initial["version"],"turnaround_hours":rejected,"reason":"Review"})).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    let omitted = fixture_json_post(&app, Some(&token), &correction,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":initial["version"],"reason":"Review"})).await;
    assert_eq!(omitted.status(), StatusCode::BAD_REQUEST);

    let key = Uuid::new_v4();
    let original = ok(fixture_json_post(&app, Some(&token), &correction,
        json!({"client_request_id":key,"expected_version":initial["version"],"turnaround_hours":4,"reason":"Set expected turnaround"})).await).await;
    assert_eq!(original["revision"]["before"]["definition"], initial);
    assert_eq!(
        original["revision"]["after"]["definition"]["turnaround_hours"],
        4
    );
    let now = &original["revision"]["after"]["definition"];
    let no_change = ok(fixture_json_post(&app, Some(&token), &correction,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":now["version"],"turnaround_hours":4,"reason":"Reviewed unchanged"})).await).await;
    assert_eq!(no_change["revision"]["changed"], false);
    assert_eq!(no_change["revision"]["after"]["definition"], *now);
    let cleared = ok(fixture_json_post(&app, Some(&token), &correction,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":now["version"],"turnaround_hours":null,"reason":"Withdraw estimate"})).await).await;
    assert!(cleared["revision"]["after"]["definition"]["turnaround_hours"].is_null());
    assert_eq!(
        ok(get(
            &app,
            &token,
            &format!("/api/v2/laboratory/catalog-configuration-commands/{key}")
        )
        .await)
        .await,
        original
    );
}

#[tokio::test]
async fn configured_catalog_range_does_not_interpret_entered_result() {
    let (app, token) = manager().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let test = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,result_unit) \
         VALUES($1,$2,'RANGE063','Synthetic range test','blood','U/L')",
    )
    .bind(test)
    .bind(facility)
    .execute(&pool)
    .await
    .unwrap();

    let values_path = format!("/api/v2/laboratory/catalog-values/test/{test}");
    let initial = ok(get(&app, &token, &values_path).await).await;
    let values = json!({
        "list_price": null,
        "reference_ranges": [{
            "label": "Synthetic range",
            "lower": "1.0",
            "upper": "2.0",
            "unit": "U/L",
            "source_citation": "Synthetic catalogue source"
        }]
    });
    let receipt = ok(fixture_json_post(
        &app,
        Some(&token),
        &values_path,
        json!({
            "client_request_id": Uuid::new_v4(),
            "expected_version": initial["version"],
            "values": values,
            "reason": "Synthetic range review"
        }),
    )
    .await)
    .await;
    assert_eq!(receipt["changed"], true);
    assert_eq!(receipt["after"]["values"], values);

    let owner = Actor::login(&app, "owner@hms.local").await;
    let patients = ok(api_get(app.clone(), &owner, "/api/v2/patients?limit=1").await).await;
    let order = ok(api_post_json(
        app.clone(),
        &owner,
        "/api/v2/laboratory/orders",
        json!({"patient_id": patients[0]["id"], "test_ids": [test], "priority": "routine"}),
    )
    .await)
    .await;
    let specimen = ok(api_post_json(
        app.clone(),
        &owner,
        "/api/v2/laboratory/specimens",
        json!({"order_id": order["id"], "specimen_type": "blood"}),
    )
    .await)
    .await;
    let result = ok(api_post_json(
        app.clone(),
        &owner,
        "/api/v2/laboratory/results",
        json!({"specimen_id": specimen["id"], "test_id": test, "value": "99.5", "unit": "U/L"}),
    )
    .await)
    .await;
    assert_eq!(result["value"], "99.5");
    assert_eq!(result["unit"], "U/L");
    assert_eq!(result["status"], "entered");
    assert_eq!(result["is_critical"], false);
    assert!(result.get("reference_ranges").is_none());

    let result_id = Uuid::parse_str(result["id"].as_str().unwrap()).unwrap();
    let stored: (String, Option<String>, String, bool) = sqlx::query_as(
        "SELECT value,unit,status,is_critical FROM lab_results WHERE facility_id=$1 AND id=$2",
    )
    .bind(facility)
    .bind(result_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        stored,
        ("99.5".into(), Some("U/L".into()), "entered".into(), false)
    );
}
