//! Static proposal: public router controls with existing real authentication helper.
mod support;
use support::*;

async fn ok(response: axum::response::Response) -> Value {
    assert!(
        response.status() == StatusCode::OK,
        "ordinary synthetic request succeeds"
    );
    json_body(response).await["data"].clone()
}
fn id(value: &Value) -> Uuid {
    Uuid::parse_str(value.as_str().expect("opaque UUID string")).unwrap()
}
fn closed(value: &Value) {
    let fields = [
        "state",
        "catalog_version",
        "captured_at",
        "code",
        "name",
        "category",
        "specimen_type",
        "result_unit",
    ];
    assert!(value.as_object().is_some_and(
        |object| object.len() == 8 && fields.iter().all(|name| object.contains_key(*name))
    ));
    assert!(
        serde_json::from_value::<hms_domain::laboratory::LabOrderedDefinition>(value.clone())
            .is_ok()
    );
}

#[tokio::test]
async fn public_order_and_result_injected_snapshot_fields_cannot_influence_server_observation() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::ClinicalSummary,
    )
    .await;
    let actor = Actor::login(&app, "owner@hms.local").await;
    let reviewer_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    assert_ne!(
        reviewer_id,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID)
    );
    for permission in [
        PermissionCode::LaboratoryOrderManage,
        PermissionCode::LaboratoryResultVerify,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, reviewer_id, permission).await;
    }
    grant_test_feature(&app, reviewer_id, FeatureKey::Laboratory).await;
    for visibility in [
        PatientDataVisibility::Demographics,
        PatientDataVisibility::Laboratory,
    ] {
        grant_test_patient_visibility(&app, reviewer_id, visibility).await;
    }
    // Existing login performs the real current password/factor ceremonies.
    let reviewer = Actor::login(&app, "limited@hms.local").await;

    let patient =
        id(&ok(api_get(app.clone(), &actor, "/api/v2/patients?limit=1").await).await[0]["id"]);
    let test = Uuid::new_v4();
    let pool = app.db_pool().await;
    sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,category,specimen_type,result_unit) VALUES($1,$2,'S34_HTTP','Synthetic recorded HTTP',NULL,'serum',NULL)").bind(test).bind(app.state().facility_id()).execute(&pool).await.unwrap();
    let source_fixture: (i64, bool, bool) = sqlx::query_as(
        "SELECT version, category IS NULL, result_unit IS NULL FROM lab_tests WHERE id = $1 AND facility_id = $2",
    )
    .bind(test)
    .bind(app.state().facility_id())
    .fetch_one(&pool)
    .await
    .expect("trusted source fixture loads before the public request");
    assert_eq!(source_fixture, (1, true, true));
    let panel = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_panels(id,facility_id,code,name) VALUES($1,$2,'PANEL_CHART','Recorded panel')")
        .bind(panel).bind(app.state().facility_id()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO lab_panel_tests(panel_id,test_id) VALUES($1,$2)")
        .bind(panel)
        .bind(test)
        .execute(&pool)
        .await
        .unwrap();
    let forged = json!({"state":"captured","catalog_version":"9223372036854775807","captured_at":"2000-01-01T00:00:00Z","code":"forged","name":"forged","category":"forged","specimen_type":"forged","result_unit":"forged"});
    let order=ok(api_post_json(app.clone(),&actor,"/api/v2/laboratory/orders",json!({"patient_id":patient,"test_ids":[test],"panel_ids":[panel],"priority":"routine","ordered_definition":forged,"definition_catalog_version":9223372036854775807_i64})).await).await;
    let observation = order["order_tests"][0]["test"]["ordered_definition"].clone();
    closed(&observation);
    assert!(
        observation["state"] == "captured"
            && observation["catalog_version"] == "1"
            && observation["name"] == "Synthetic recorded HTTP"
            && observation["category"].is_null()
            && observation["result_unit"].is_null()
    );
    let order = id(&order["id"]);
    let specimen=ok(api_post_json(app.clone(),&actor,"/api/v2/laboratory/specimens",json!({"order_id":order,"specimen_type":"actual collected blood","ordered_definition":forged})).await).await;
    let specimen = id(&specimen["id"]);
    ok(api_post_json(
        app.clone(),
        &actor,
        format!("/api/v2/laboratory/orders/{order}/collect"),
        json!({}),
    )
    .await)
    .await;
    ok(api_post_json(
        app.clone(),
        &actor,
        format!("/api/v2/laboratory/specimens/{specimen}/receive"),
        json!({}),
    )
    .await)
    .await;
    ok(api_post_json(
        app.clone(),
        &actor,
        format!("/api/v2/laboratory/orders/{order}/start-processing"),
        json!({}),
    )
    .await)
    .await;
    let result=ok(api_post_json(app.clone(),&actor,"/api/v2/laboratory/results",json!({"specimen_id":specimen,"test_id":test,"value":"Synthetic observation","unit":"actual entered unit","ordered_definition":forged})).await).await;
    closed(&result["ordered_definition"]);
    assert!(result["ordered_definition"] == observation && result["unit"] == "actual entered unit");
    let result_id = id(&result["id"]);
    let verified = ok(api_post_json(
        app.clone(),
        &reviewer,
        format!("/api/v2/laboratory/results/{result_id}/verify"),
        json!({"ordered_definition":forged}),
    )
    .await)
    .await;
    assert!(
        verified["ordered_definition"] == observation && verified["unit"] == "actual entered unit"
    );
    // Supported filtered startup observes current DB facts and avoids cached startup.
    let startup = ok(api_get(
        app.clone(),
        &actor,
        format!("/api/v2/patients/{patient}/chronicle?entry_type=lab_result&limit=20"),
    )
    .await)
    .await;
    assert!(startup.get("lab_results").is_none());
    let summary = startup["summaries"]["labs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == result["id"])
        .unwrap();
    assert!(
        summary["ordered_definition"] == observation && summary["unit"] == "actual entered unit"
    );
    assert_eq!(
        summary["panels"],
        json!([{"id":panel,"name":"Recorded panel"}])
    );
    assert_eq!(summary["previous"], json!([]));
    for rows in [
        startup["timeline"]["data"].clone(),
        ok(api_get(
            app.clone(),
            &actor,
            format!("/api/v2/patients/{patient}/chronicle/timeline?entry_type=lab_result&limit=20"),
        )
        .await)
        .await,
    ] {
        let entry = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == result["id"])
            .unwrap();
        assert!(entry["type"] == "lab_result" && entry["occurred_at"].is_string());
        assert_eq!(entry["data"]["panels"], summary["panels"]);
        closed(&entry["data"]["ordered_definition"]);
        let actual = serde_json::from_value::<hms_domain::laboratory::LabOrderedDefinition>(
            entry["data"]["ordered_definition"].clone(),
        )
        .expect("valid closed timeline observation");
        let expected = serde_json::from_value::<hms_domain::laboratory::LabOrderedDefinition>(
            observation.clone(),
        )
        .expect("valid closed order observation");
        assert!(actual == expected);
    }
}

#[tokio::test]
async fn current_wire_has_required_closed_eight_field_observation() {
    let document = hms_api::openapi::openapi_value();
    let schema = &document["components"]["schemas"]["LabOrderedDefinition"];
    assert!(schema["additionalProperties"] == false);
    assert!(schema["properties"]
        .as_object()
        .is_some_and(|properties| properties.len() == 8));
    let required = schema["required"]
        .as_array()
        .expect("all eight keys required");
    assert!(required.len() == 8);
    for name in [
        "state",
        "catalog_version",
        "captured_at",
        "code",
        "name",
        "category",
        "specimen_type",
        "result_unit",
    ] {
        assert!(required.iter().any(|field| field == name));
    }
    for name in [
        "LabOrderTestSummary",
        "LabResultListItem",
        "PatientChronicleLabSummary",
    ] {
        let dto = &document["components"]["schemas"][name];
        assert!(dto["required"]
            .as_array()
            .unwrap()
            .iter()
            .any(|field| field == "ordered_definition"));
    }
    let property = &schema["properties"]["catalog_version"];
    assert!(
        property["type"] == json!(["string", "null"])
            || property["oneOf"]
                .as_array()
                .is_some_and(|choices| choices.iter().any(|choice| choice["type"] == "string"))
    );
}
