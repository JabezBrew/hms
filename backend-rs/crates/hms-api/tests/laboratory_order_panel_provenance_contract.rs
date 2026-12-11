mod support;
use support::*;

const ORDERS: &str = "/api/v2/laboratory/orders";

async fn data(response: axum::response::Response) -> Value {
    let status = response.status();
    let body = json_body(response).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "error code: {}",
        body["error"]["code"].as_str().unwrap_or("none")
    );
    body["data"].clone()
}

#[tokio::test]
async fn exact_order_detail_distinguishes_retained_panels_direct_tests_and_unknown_history() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Actor::login(&app, "owner@hms.local").await;
    let reviewer_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    for p in [
        PermissionCode::PatientDemographicsView,
        PermissionCode::LaboratoryResultVerify,
    ] {
        grant_test_permission(&app, reviewer_id, p).await;
    }
    grant_test_feature(&app, reviewer_id, FeatureKey::Laboratory).await;
    for visibility in [
        PatientDataVisibility::Demographics,
        PatientDataVisibility::Laboratory,
    ] {
        grant_test_patient_visibility(&app, reviewer_id, visibility).await;
    }
    let reviewer = Actor::login(&app, "limited@hms.local").await;
    let patients = data(api_get(app.clone(), &owner, "/api/v2/patients?limit=1").await).await;
    let patient = Uuid::parse_str(patients[0]["id"].as_str().unwrap()).unwrap();

    let mut tests = [Uuid::new_v4(), Uuid::new_v4()];
    tests.sort_unstable();
    for test in tests {
        sqlx::query("INSERT INTO lab_tests(id, facility_id, code, name, specimen_type) VALUES($1,$2,$3,'Synthetic panel member','blood')")
            .bind(test).bind(facility).bind(test.simple().to_string()).execute(&pool).await.unwrap();
    }
    let panel = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_panels(id,facility_id,code,name) VALUES($1,$2,'PANEL067','Synthetic ordered panel')")
        .bind(panel).bind(facility).execute(&pool).await.unwrap();
    for test in tests {
        sqlx::query("INSERT INTO lab_panel_tests(panel_id,test_id) VALUES($1,$2)")
            .bind(panel)
            .bind(test)
            .execute(&pool)
            .await
            .unwrap();
    }
    let (version, generation): (i64, i64) =
        sqlx::query_as("SELECT version,membership_generation FROM lab_panels WHERE id=$1")
            .bind(panel)
            .fetch_one(&pool)
            .await
            .unwrap();

    let order = data(
        api_post_json(
            app.clone(),
            &owner,
            ORDERS,
            json!({"patient_id":patient,"panel_ids":[panel,panel],"test_ids":[tests[0]],
               "priority":"routine","selected_panels":{"state":"captured","panels":[]}}),
        )
        .await,
    )
    .await;
    assert!(order.get("selected_panels").is_none());
    assert_eq!(order["test_count"], 2);
    let order_id = Uuid::parse_str(order["id"].as_str().unwrap()).unwrap();
    let detail_path = format!("{ORDERS}/{order_id}");
    let retained = json!({"state":"captured","test_ids":tests,"panels":[{
        "id":panel, "code":"PANEL067", "name":"Synthetic ordered panel",
        "catalog_version":version.to_string(), "membership_generation":generation.to_string(),
        "member_bits":"11",
    }]});
    let summary = data(api_get(app.clone(), &owner, &detail_path).await).await;
    assert!(summary.get("selected_panels").is_none());
    let detail = data(api_get(app.clone(), &reviewer, &detail_path).await).await;
    assert_eq!(detail["selected_panels"], retained);
    let listed = data(api_get(app.clone(), &reviewer, format!("{ORDERS}?limit=25")).await).await;
    let listed = listed.as_array().unwrap();
    assert!(listed.iter().any(|row| row["id"] == order["id"]));
    assert!(listed
        .iter()
        .all(|row| row.get("selected_panels").is_none()));

    sqlx::query("DELETE FROM lab_panel_tests WHERE panel_id=$1 AND test_id=$2")
        .bind(panel)
        .bind(tests[1])
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        sqlx::query("UPDATE lab_orders SET selected_panels='[]'::jsonb WHERE id=$1")
            .bind(order_id)
            .execute(&pool)
            .await
            .is_err()
    );
    let detail = data(api_get(app.clone(), &reviewer, &detail_path).await).await;
    assert_eq!(detail["selected_panels"], retained);

    let missing_binding = Uuid::new_v4();
    let refused = sqlx::query(
        "INSERT INTO lab_orders(id,facility_id,patient_id,priority,status,selected_panels) \
         VALUES($1,$2,$3,'routine','ordered',$4)",
    )
    .bind(missing_binding)
    .bind(facility)
    .bind(patient)
    .bind(sqlx::types::Json([panel]))
    .execute(&pool)
    .await;
    assert!(refused.is_err());
    let present: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM lab_orders WHERE id=$1)")
        .bind(missing_binding)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(!present);

    let direct_order = data(
        api_post_json(
            app.clone(),
            &owner,
            ORDERS,
            json!({"patient_id":patient,"test_ids":[tests[0]],"priority":"routine"}),
        )
        .await,
    )
    .await;
    let direct = data(
        api_get(
            app.clone(),
            &reviewer,
            format!("{ORDERS}/{}", direct_order["id"].as_str().unwrap()),
        )
        .await,
    )
    .await;
    assert_eq!(
        direct["selected_panels"],
        json!({"state":"captured","test_ids":[],"panels":[]})
    );
    let legacy = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_orders(id,facility_id,patient_id,priority,status) VALUES($1,$2,$3,'routine','ordered')")
        .bind(legacy).bind(facility).bind(patient).execute(&pool).await.unwrap();
    let historical = data(api_get(app, &reviewer, format!("{ORDERS}/{legacy}")).await).await;
    assert_eq!(
        historical["selected_panels"],
        json!({"state":"legacy_unknown"})
    );
}
