//! Production-router contracts for laboratory catalog governance.
mod support;
use support::*;

const PASSWORD: &str = "SyntheticLab33!CurrentCredential";

async fn public_lifecycle(app: &TestApp, email: &str, initial: &str, current: &str) -> String {
    let response = raw_password_login(app, email, initial, None).await;
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "ordinary initial login succeeds"
    );
    let response = json_body(response).await;
    assert!(response["data"]["user"]["password_change_required"] == true);
    assert!(response["data"]["user"]["auth_security"]["privileged_user"] == false);
    let changed = fixture_json_post(
        app,
        response["data"]["access_token"].as_str(),
        "/api/v2/auth/password",
        json!({"current_password":initial,"new_password":current}),
    )
    .await;
    assert_eq!(
        changed.status(),
        StatusCode::OK,
        "mandatory password change succeeds"
    );
    let (token, _, _) = login_with_password(app.clone(), email, current).await;
    let before = access_claims(&token);
    let confirmed = fixture_json_post(
        app,
        Some(&token),
        "/api/v2/auth/reauthenticate",
        json!({"current_password":current}),
    )
    .await;
    assert_eq!(
        confirmed.status(),
        StatusCode::OK,
        "ordinary confirmation succeeds"
    );
    assert!(!confirmed.headers().contains_key(SET_COOKIE));
    let confirmed = json_body(confirmed).await;
    assert!(
        confirmed["data"]["ordinary_confirmation"]["purpose"] == "ordinary_password_confirmation"
    );
    assert!(confirmed["data"]["user"]["auth_security"]["privileged_user"] == false);
    assert!(confirmed["data"]["user"]["auth_security"]["passkey_required"] == false);
    assert!(confirmed["data"]["user"]["auth_security"]["passkey_enrolled"] == false);
    let token = confirmed["data"]["access_token"]
        .as_str()
        .unwrap()
        .to_owned();
    let after = access_claims(&token);
    assert!(before.sub == after.sub && before.session_id == after.session_id);
    token
}

async fn ordinary(catalog: bool) -> (TestApp, String) {
    let app = app().await;
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let pool = app.db_pool().await;
    for table in [
        "user_permissions",
        "user_features",
        "user_patient_visibility",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE user_id=$1"))
            .bind(user)
            .execute(&pool)
            .await
            .unwrap();
    }
    if catalog {
        grant_test_permission(&app, user, PermissionCode::LaboratoryCatalogManage).await;
    } else {
        grant_test_permission(&app, user, PermissionCode::LaboratoryOrderManage).await;
        grant_test_permission(&app, user, PermissionCode::PatientDemographicsView).await;
        grant_test_patient_visibility(&app, user, PatientDataVisibility::Demographics).await;
    }
    grant_test_feature(&app, user, FeatureKey::Laboratory).await;
    let token = public_lifecycle(&app, "limited@hms.local", "ChangeMe123!", PASSWORD).await;
    (app, token)
}

async fn request(
    app: &TestApp,
    token: &str,
    method: Method,
    path: &str,
    input: Option<Value>,
) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .extension(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                    [127, 0, 0, 1],
                    46333,
                ))))
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    input.map(|value| value.to_string()).unwrap_or_default(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1_048_576).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn create_input() -> Value {
    json!({"client_request_id":Uuid::new_v4(),"code":"API35","name":"Synthetic test","category":null,"specimen_type":"serum","result_unit":null,"is_active":false,"reason":"Synthetic review"})
}
async fn create(app: &TestApp, token: &str) -> Value {
    let (status, body) = request(
        app,
        token,
        Method::POST,
        "/api/v2/laboratory/test-catalog",
        Some(create_input()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    body["data"].clone()
}
#[tokio::test]
async fn all_six_generated_operations_are_actual_router_workflows() {
    let (app, token) = ordinary(true).await;
    let receipt = create(&app, &token).await;
    let id = receipt["revision"]["subject_id"].as_str().unwrap();
    assert_eq!(receipt["revision"]["after"]["version"], "1");
    assert_eq!(receipt["revision"]["after"]["is_active"], false);
    let (status, current) = request(
        &app,
        &token,
        Method::GET,
        &format!("/api/v2/laboratory/test-catalog/{id}/definition"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(current["data"], receipt["revision"]["after"]);
    let key = Uuid::new_v4();
    let input = json!({"client_request_id":key,"expected_version":"1","changes":{"name":"Corrected synthetic","result_unit":"mg/L"},"reason":"Synthetic correction"});
    let path = format!("/api/v2/laboratory/test-catalog/{id}/definition-corrections");
    let (status, saved) = request(&app, &token, Method::POST, &path, Some(input.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["data"]["revision"]["after"]["version"], "2");
    let (status, replayed) = request(&app, &token, Method::POST, &path, Some(input)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved, replayed);
    let revision = saved["data"]["revision"]["id"].as_str().unwrap();
    let (status, exact) = request(
        &app,
        &token,
        Method::GET,
        &format!("/api/v2/laboratory/test-catalog/{id}/definition-revisions/{revision}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(exact["data"], saved["data"]["revision"]);
    let (status, history) = request(
        &app,
        &token,
        Method::GET,
        &format!("/api/v2/laboratory/test-catalog/{id}/definition-history?limit=1"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history["data"].as_array().unwrap().len(), 1);
    assert!(history["data"][0].get("reason").is_none());
    assert!(history["data"][0].get("after").is_none());
    let (status, own) = request(
        &app,
        &token,
        Method::GET,
        &format!("/api/v2/laboratory/test-definition-commands/{key}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(own, saved);
}
#[tokio::test]
async fn actual_json_preserves_clear_and_rejects_null_required_empty_unknown_and_unsafe_versions() {
    let (app, token) = ordinary(true).await;
    let created = create(&app, &token).await;
    let id = created["revision"]["subject_id"].as_str().unwrap();
    let path = format!("/api/v2/laboratory/test-catalog/{id}/definition-corrections");
    for (version, changes) in [
        (json!(1), json!({"name":"A"})),
        (json!("01"), json!({"name":"A"})),
        (json!("9223372036854775808"), json!({"name":"A"})),
        (json!("1"), json!({})),
        (json!("1"), json!({"name":null})),
        (json!("1"), json!({"is_active":true})),
    ] {
        let (status,_)=request(&app,&token,Method::POST,&path,Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":version,"changes":changes,"reason":"Review"}))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    let (status,cleared)=request(&app,&token,Method::POST,&path,Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":"1","changes":{"result_unit":null},"reason":"Clear absent unit"}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cleared["data"]["revision"]["changed"], false);
}
#[tokio::test]
async fn ordering_permission_does_not_grant_definition_management() {
    let (app, token) = ordinary(false).await;
    let (status, _) = request(
        &app,
        &token,
        Method::POST,
        "/api/v2/laboratory/test-catalog",
        Some(create_input()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    for path in [
        format!(
            "/api/v2/laboratory/test-catalog/{}/definition",
            Uuid::new_v4()
        ),
        format!(
            "/api/v2/laboratory/test-definition-commands/{}",
            Uuid::new_v4()
        ),
    ] {
        let (status, _) = request(&app, &token, Method::GET, &path, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
}
#[tokio::test]
async fn duplicate_code_and_stale_review_have_definite_typed_conflicts() {
    let (app, token) = ordinary(true).await;
    let original = create(&app, &token).await;
    let (status, duplicate) = request(
        &app,
        &token,
        Method::POST,
        "/api/v2/laboratory/test-catalog",
        Some(create_input()),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(duplicate["error"]["code"], "laboratory_test_code_conflict");
    let id = original["revision"]["subject_id"].as_str().unwrap();
    let path = format!("/api/v2/laboratory/test-catalog/{id}/definition-corrections");
    let input = json!({"client_request_id":Uuid::new_v4(),"expected_version":"2","changes":{"name":"Stale"},"reason":"Review"});
    let (status, stale) = request(&app, &token, Method::POST, &path, Some(input)).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        stale["error"]["code"],
        "laboratory_catalog_version_conflict"
    );
}
#[tokio::test]
async fn exact_revision_and_original_recovery_never_fall_back_to_current_or_other_family() {
    let (app, token) = ordinary(true).await;
    let original = create(&app, &token).await;
    let wrong = Uuid::new_v4();
    let revision = original["revision"]["id"].as_str().unwrap();
    let key = original["client_request_id"].as_str().unwrap();
    for path in [
        format!("/api/v2/laboratory/test-catalog/{wrong}/definition-revisions/{revision}"),
        format!("/api/v2/laboratory/catalog-commands/{key}"),
        format!("/api/v2/laboratory/test-definition-commands/{wrong}"),
    ] {
        let (status, _) = request(&app, &token, Method::GET, &path, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
}
#[tokio::test]
async fn openapi_registers_exact_six_operations_without_legacy_write_shape() {
    let value = hms_api::openapi::openapi_value();
    for (path, method, id) in [
        (
            "/api/v2/laboratory/test-catalog",
            "post",
            "createLaboratoryTestDefinition",
        ),
        (
            "/api/v2/laboratory/test-catalog/{id}/definition",
            "get",
            "getLaboratoryTestDefinition",
        ),
        (
            "/api/v2/laboratory/test-catalog/{id}/definition-corrections",
            "post",
            "correctLaboratoryTestDefinition",
        ),
        (
            "/api/v2/laboratory/test-catalog/{id}/definition-history",
            "get",
            "listLaboratoryTestDefinitionHistory",
        ),
        (
            "/api/v2/laboratory/test-catalog/{id}/definition-revisions/{revision_id}",
            "get",
            "getLaboratoryTestDefinitionRevision",
        ),
        (
            "/api/v2/laboratory/test-definition-commands/{client_request_id}",
            "get",
            "getOwnLaboratoryTestDefinitionCommand",
        ),
    ] {
        assert_eq!(value["paths"][path][method]["operationId"], id);
    }
}

#[path = "laboratory_test_definitions/adversarial.rs"]
mod adversarial;
