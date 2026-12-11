use super::*;

const ADMINISTRATION: &str = "/api/v2/billing/insurance-administration";
const CHANGES: &str = "/api/v2/billing/insurance-administration/changes";
const POLICY_SEARCH: &str = "/api/v2/billing/patient-insurances/search";

fn change(id: Option<&Value>, version: Option<i32>, active: bool, fields: Value) -> Value {
    json!({
        "client_request_id": Uuid::new_v4(),
        "id": id,
        "expected_version": version,
        "is_active": active,
        "fields": fields,
    })
}

async fn record_change(app: &TestApp, actor: &Actor, command: Value) -> Value {
    assert_json_status(
        api_post_json(app.clone(), actor, CHANGES, command).await,
        StatusCode::OK,
    )
    .await["data"]
        .clone()
}

async fn get_data(app: &TestApp, actor: &Actor, path: impl AsRef<str>) -> Value {
    assert_json_status(api_get(app.clone(), actor, path).await, StatusCode::OK).await["data"]
        .clone()
}

async fn reject_change(
    app: &TestApp,
    actor: &Actor,
    command: Value,
    status: StatusCode,
    code: &str,
) {
    let error = assert_json_status(
        api_post_json(app.clone(), actor, CHANGES, command).await,
        status,
    )
    .await;
    assert_eq!(error["error"]["code"], code);
}

#[tokio::test]
async fn insurance_policy_changes_bind_patient_and_preserve_archived_links_and_original_receipts() {
    let app = app().await;
    let db = app.db_pool().await;
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, owner_id, PatientDataVisibility::Demographics).await;
    let other_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users (id, facility_id, email, display_name, password_hash, is_active, password_change_required)
         SELECT $1, facility_id, 'insurance-other@hms.local', 'Synthetic billing user', password_hash, TRUE, FALSE
         FROM users WHERE id = $2",
    )
    .bind(other_id)
    .bind(owner_id)
    .execute(&db)
    .await
    .unwrap();
    grant_test_feature(&app, other_id, FeatureKey::Billing).await;
    grant_test_patient_visibility(&app, other_id, PatientDataVisibility::Demographics).await;
    for permission in [
        PermissionCode::BillingView,
        PermissionCode::BillingManage,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, other_id, permission).await;
    }
    let owner = Actor::login(&app, "owner@hms.local").await;
    let other = Actor::login(&app, "insurance-other@hms.local").await;
    let patients: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 ORDER BY id LIMIT 2")
            .bind(app.state().facility_id())
            .fetch_all(&db)
            .await
            .unwrap();
    let [patient, other_patient] = patients.as_slice() else {
        panic!("the synthetic billing fixture needs two local patients");
    };

    let provider = record_change(
        &app,
        &owner,
        change(
            None,
            None,
            true,
            json!({"kind":"provider", "code":"LIFE-PROVIDER", "name":"Synthetic provider", "payer_type":"commercial"}),
        ),
    )
    .await;
    let plan_name = "Synthetic policy lifecycle plan";
    let plan_fields = json!({
        "kind":"plan", "provider_id":provider["result"]["id"], "code":"LIFE-PLAN",
        "name":plan_name, "coverage_percentage":60,
    });
    let plan = record_change(&app, &owner, change(None, None, true, plan_fields.clone())).await;
    let plan_id = &plan["result"]["id"];
    let policy_number = "Q7Z4";
    let member_id = "SYNTHETIC-LIFE-MEMBER";
    let subscriber_number = "SYNTHETIC-LIFE-SUBSCRIBER";
    let policy_fields = json!({
        "kind":"patient_policy", "patient_id":patient, "plan_id":plan_id,
        "policy_number":policy_number, "member_id":member_id, "subscriber_number":subscriber_number,
        "valid_from":Utc::now().date_naive(), "valid_until":null,
    });
    let create = change(None, None, true, policy_fields.clone());
    let original = record_change(&app, &owner, create.clone()).await;
    let policy_id = &original["result"]["id"];
    let policy_path = format!(
        "{ADMINISTRATION}/patient_policy/{}",
        policy_id.as_str().unwrap()
    );
    let receipt_path = format!(
        "{CHANGES}/{}",
        create["client_request_id"].as_str().unwrap()
    );

    let broad = get_data(
        &app,
        &owner,
        "/api/v2/billing/patient-insurances?search=Synthetic%20policy%20lifecycle%20plan",
    )
    .await;
    assert_eq!(broad.as_array().unwrap().len(), 1);
    assert_eq!(&broad[0]["id"], policy_id);
    assert_eq!(broad[0]["policy_number"], "redacted");
    assert_eq!(broad[0]["member_id"], Value::Null);
    assert_eq!(broad[0]["subscriber_number"], Value::Null);
    let broad_search = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            POLICY_SEARCH,
            json!({"search":member_id}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(broad_search["data"], json!([]));
    let exact_search = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            POLICY_SEARCH,
            json!({"patient_id":patient, "search":member_id}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let exact = &exact_search["data"][0];
    assert_eq!(&exact["id"], policy_id);
    assert_eq!(exact["policy_number"], policy_number);
    assert_eq!(exact["member_id"], member_id);
    assert_eq!(exact["subscriber_number"], subscriber_number);

    let mut other_policy_fields = policy_fields.clone();
    other_policy_fields["patient_id"] = json!(other_patient);
    for version in [1, 2] {
        reject_change(
            &app,
            &other,
            change(
                Some(policy_id),
                Some(version),
                false,
                other_policy_fields.clone(),
            ),
            StatusCode::NOT_FOUND,
            "insurance_record_not_found",
        )
        .await;
    }
    assert_eq!(
        get_data(&app, &other, &policy_path).await,
        original["result"]
    );
    let denied_receipt = assert_json_status(
        api_get(app.clone(), &other, &receipt_path).await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(
        denied_receipt["error"]["code"],
        "insurance_record_not_found"
    );

    let retired_plan = record_change(
        &app,
        &owner,
        change(Some(plan_id), Some(1), false, plan_fields),
    )
    .await;
    assert_eq!(retired_plan["result"]["is_active"], false);
    assert_eq!(
        get_data(&app, &owner, &policy_path).await,
        original["result"]
    );

    other_policy_fields["policy_number"] = json!("Q7Z5");
    reject_change(
        &app,
        &owner,
        change(None, None, true, other_policy_fields),
        StatusCode::CONFLICT,
        "insurance_inactive_parent",
    )
    .await;
    let archived = record_change(
        &app,
        &owner,
        change(Some(policy_id), Some(1), false, policy_fields.clone()),
    )
    .await;
    assert_eq!(archived["result"]["version"], 2);
    assert_eq!(archived["result"]["is_active"], false);
    assert_eq!(archived["result"]["fields"], policy_fields);
    reject_change(
        &app,
        &owner,
        change(Some(policy_id), Some(1), true, policy_fields.clone()),
        StatusCode::CONFLICT,
        "insurance_version_changed",
    )
    .await;
    reject_change(
        &app,
        &owner,
        change(Some(policy_id), Some(2), true, policy_fields),
        StatusCode::CONFLICT,
        "insurance_inactive_parent",
    )
    .await;
    assert_eq!(get_data(&app, &owner, &receipt_path).await, original);
    assert_eq!(record_change(&app, &owner, create).await, original);
    assert_eq!(
        get_data(&app, &owner, &policy_path).await,
        archived["result"]
    );
}
