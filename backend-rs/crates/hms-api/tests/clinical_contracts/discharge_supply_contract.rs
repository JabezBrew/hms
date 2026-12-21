use crate::support::*;

async fn command(
    app: &TestApp,
    token: &str,
    method: Method,
    uri: String,
    input: Option<Value>,
    expected: StatusCode,
) -> Value {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(input.map_or_else(Body::empty, |value| Body::from(value.to_string())))
                .expect("request builds"),
        )
        .await
        .expect("request finishes");
    assert_json_status(response, expected).await
}

#[tokio::test]
async fn take_home_clearance_requires_every_exact_reviewed_and_issued_prescription() {
    let app = app().await;
    let actor = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    grant_test_patient_visibility(&app, actor, PatientDataVisibility::FullClinical).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let other_actor: Uuid = sqlx::query_scalar(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'limited@hms.local'",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .expect("second synthetic actor exists");
    grant_test_feature(&app, other_actor, FeatureKey::Pharmacy).await;
    grant_test_permission(&app, other_actor, PermissionCode::PharmacyDispense).await;
    grant_test_permission(&app, other_actor, PermissionCode::PatientDemographicsView).await;
    grant_test_patient_visibility(&app, other_actor, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(&app, other_actor, PatientDataVisibility::Prescription).await;
    let (mut other_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let patient: Uuid =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .expect("synthetic patient exists");
    sqlx::query(
        "INSERT INTO patient_contexts(id, facility_id, user_id, patient_id, context_kind)
         VALUES (gen_random_uuid(), $1, $2, $3, 'inpatient') ON CONFLICT DO NOTHING",
    )
    .bind(facility)
    .bind(actor)
    .bind(patient)
    .execute(&pool)
    .await
    .expect("ordinary clinical relationship exists");
    let admission: Uuid = sqlx::query_scalar(
        "INSERT INTO admission_cases(id, facility_id, patient_id, ward_id, status)
         SELECT gen_random_uuid(), $1, $2, id, 'admitted' FROM wards WHERE facility_id = $1 LIMIT 1
         RETURNING id",
    )
    .bind(facility)
    .bind(patient)
    .fetch_one(&pool)
    .await
    .expect("synthetic admission exists");
    let item: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory_items(id, facility_id, category_id, code, name, item_type, unit)
         SELECT gen_random_uuid(), $1, id, 'SYNTH-TAKE-HOME', 'Synthetic take-home item',
                'medication', 'tablet'
         FROM inventory_categories WHERE facility_id = $1 LIMIT 1 RETURNING id",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .expect("synthetic inventory item exists");
    let location: Uuid = sqlx::query_scalar(
        "SELECT id FROM storage_locations WHERE facility_id = $1 AND is_active LIMIT 1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .expect("synthetic stock location exists");
    for (name, expires_in, quantity) in [("Earlier", 10, 2_i64), ("Later", 20, 9_i64)] {
        sqlx::query(
            "INSERT INTO stock_batches
             (id, facility_id, item_id, location_id, batch_number, expires_on, quantity_on_hand)
             VALUES (gen_random_uuid(), $1, $2, $3, $4, current_date + $5, $6)",
        )
        .bind(facility)
        .bind(item)
        .bind(location)
        .bind(name)
        .bind(expires_in)
        .bind(quantity)
        .execute(&pool)
        .await
        .expect("inventory lot exists");
    }
    let case = command(
        &app,
        &token,
        Method::POST,
        "/api/v2/discharges".into(),
        Some(json!({"admission_case_id": admission})),
        StatusCode::OK,
    )
    .await;
    let discharge = case["data"]["id"].as_str().expect("discharge exists");
    let root = format!("/api/v2/discharges/{discharge}");
    let queue = format!("/api/v2/pharmacy/discharge-supply?discharge_case_id={discharge}");
    let clearance = |case: &Value| {
        case["data"]["blockers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["blocker_type"] == "pharmacy_clearance")
            .and_then(|item| item["status"].as_str())
            .unwrap_or("absent")
            .to_owned()
    };
    assert_eq!(clearance(&case), "absent");
    let mut prescriptions = Vec::new();
    for name in ["Synthetic take-home one", "Synthetic take-home two"] {
        let created = command(
            &app, &token, Method::POST,
            format!("/api/v2/patients/{patient}/clinical/prescriptions"),
            Some(json!({
                "discharge_case_id": discharge, "medication_name": name, "dose": "One tablet",
                "route": "oral", "frequency": "daily", "inventory_item_id": item,
                "scheduled_stock_policy": {"expected_stock_unit": "tablet", "stock_units_per_dose": 1}
            })), StatusCode::OK,
        ).await;
        prescriptions.push(created["data"]["id"].as_str().unwrap().to_owned());
    }
    assert_eq!(
        clearance(
            &command(
                &app,
                &token,
                Method::GET,
                root.clone(),
                None,
                StatusCode::OK
            )
            .await
        ),
        "pending"
    );
    let empty_queue = command(
        &app,
        &token,
        Method::GET,
        queue.clone(),
        None,
        StatusCode::OK,
    )
    .await;
    assert_eq!(empty_queue["data"], json!([]));

    for (position, prescription) in prescriptions.iter().enumerate() {
        let safety = format!(
            "/api/v2/patients/{patient}/clinical/pharmacy-context?prescription_id={prescription}"
        );
        command(
            &app,
            &other_token,
            Method::GET,
            safety.clone(),
            None,
            StatusCode::NOT_FOUND,
        )
        .await;
        let detail = command(
            &app,
            &token,
            Method::GET,
            format!("/api/v2/clinical/prescriptions/{prescription}"),
            None,
            StatusCode::OK,
        )
        .await;
        let reviewed = command(
            &app, &token, Method::POST, format!("{root}/take-home/{prescription}/review"),
            Some(json!({"client_request_id": Uuid::new_v4(), "quantity": 3,
                "expected_stock_unit": "tablet", "expected_snapshot_token": detail["data"]["snapshot_token"]})),
            StatusCode::OK,
        ).await;
        if position == 0 {
            command(
                &app,
                &other_token,
                Method::GET,
                safety.clone(),
                None,
                StatusCode::NOT_FOUND,
            )
            .await;
            command(
                &app,
                &other_token,
                Method::GET,
                queue.clone(),
                None,
                StatusCode::FORBIDDEN,
            )
            .await;
            grant_test_feature(&app, other_actor, FeatureKey::Admissions).await;
            other_token = login(app.clone(), "limited@hms.local").await.0;
        }
        let context = command(
            &app,
            &other_token,
            Method::GET,
            safety,
            None,
            StatusCode::OK,
        )
        .await;
        assert_eq!(context["data"]["prescription_id"], prescription.as_str());
        assert!(context["data"]["ward_name"].is_string());
        assert!(context["data"]["prescriber_name"].is_string());
        let order = &reviewed["data"]["id"];
        let queued = command(
            &app,
            &token,
            Method::GET,
            queue.clone(),
            None,
            StatusCode::OK,
        )
        .await;
        assert!(queued["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["order_id"] == *order));
        let uri = format!("/api/v2/pharmacy/discharge-supply/{discharge}/{prescription}/issue");
        let input = json!({"client_request_id": Uuid::new_v4(), "order_id": order,
            "quantity": 3, "expected_stock_unit": "tablet", "location_id": location});
        let request_id = input["client_request_id"].as_str().unwrap();
        let receipt_uri = format!("/api/v2/pharmacy/discharge-supply/issue-requests/{request_id}");
        command(
            &app,
            &token,
            Method::GET,
            receipt_uri.clone(),
            None,
            StatusCode::NOT_FOUND,
        )
        .await;
        let mut wrong_quantity = input.clone();
        wrong_quantity["quantity"] = json!(2);
        assert_eq!(
            command(
                &app,
                &token,
                Method::POST,
                uri.clone(),
                Some(wrong_quantity),
                StatusCode::CONFLICT
            )
            .await["error"]["code"],
            "discharge_supply_source_changed",
        );
        let issued = command(
            &app,
            &token,
            Method::POST,
            uri.clone(),
            Some(input.clone()),
            StatusCode::OK,
        )
        .await;
        let original = command(
            &app,
            &token,
            Method::GET,
            receipt_uri.clone(),
            None,
            StatusCode::OK,
        )
        .await;
        assert_eq!(original["data"]["id"], issued["data"]["id"]);
        assert_eq!(original["data"]["discharge_case_id"], discharge);
        assert_eq!(original["data"]["prescription_id"], prescription.as_str());
        assert_eq!(original["data"]["issued_by_user_id"], json!(actor));
        assert_eq!(original["data"]["location_id"], json!(location));
        assert_eq!(original["data"]["quantity"], 3);
        assert_eq!(original["data"]["stock_unit"], "tablet");
        assert!(original["data"].get("patient_id").is_none());
        command(
            &app,
            &other_token,
            Method::GET,
            receipt_uri,
            None,
            StatusCode::NOT_FOUND,
        )
        .await;
        let replayed = command(&app, &token, Method::POST, uri, Some(input), StatusCode::OK).await;
        assert_eq!(issued["data"]["id"], replayed["data"]["id"]);
        assert_eq!(replayed["data"]["replayed"], true);
        assert_eq!(
            clearance(
                &command(
                    &app,
                    &token,
                    Method::GET,
                    root.clone(),
                    None,
                    StatusCode::OK
                )
                .await
            ),
            if position == 0 {
                "pending"
            } else {
                "completed"
            }
        );
    }
    let stock_remaining: i64 = sqlx::query_scalar(
        "SELECT sum(quantity_on_hand)::bigint FROM stock_batches WHERE item_id = $1",
    )
    .bind(item)
    .fetch_one(&pool)
    .await
    .expect("quantity loads");
    assert_eq!(stock_remaining, 5);
    let evidence: (i64, i64) = sqlx::query_as(
        "SELECT count(*), (SELECT count(*) FROM medication_administrations WHERE admission_case_id = $2)
         FROM stock_movements WHERE item_id = $1 AND reason = 'discharge_prescription_supply'",
    ).bind(item).bind(admission).fetch_one(&pool).await.expect("exact issue evidence loads");
    assert_eq!(evidence, (3, 0));
}
