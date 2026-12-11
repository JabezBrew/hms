use super::*;

#[tokio::test]
async fn laboratory_orders_specimens_results_and_verification_are_patient_scoped() {
    let app = app().await;
    let reviewer = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash) SELECT $1,facility_id,'lab-reviewer@hms.local','Synthetic laboratory reviewer',password_hash FROM users WHERE id=$2")
        .bind(reviewer).bind(Uuid::from_u128(hms_db::provision::OWNER_USER_ID))
        .execute(&app.db_pool().await).await.unwrap();
    for permission in [
        PermissionCode::LaboratoryResultVerify,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, reviewer, permission).await;
    }
    grant_test_feature(&app, reviewer, FeatureKey::Laboratory).await;
    grant_test_patient_visibility(&app, reviewer, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(&app, reviewer, PatientDataVisibility::Laboratory).await;
    let reviewer = Actor::login(&app, "lab-reviewer@hms.local").await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(patient_response.status(), StatusCode::OK);
    let patient_body = json_body(patient_response).await;
    let patient_id = patient_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists");

    let catalog = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/test-catalog")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("catalog list succeeds");
    assert_eq!(catalog.status(), StatusCode::OK);
    let catalog_body = json_body(catalog).await;
    let test_id = catalog_body["data"][0]["id"]
        .as_str()
        .expect("test id exists");

    let test_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/test-catalog/{test_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("catalog detail succeeds");
    assert_eq!(test_detail.status(), StatusCode::OK);
    let test_detail_body = json_body(test_detail).await;
    assert_eq!(test_detail_body["data"]["id"], test_id);

    let panels = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/panels")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("panel list succeeds");
    assert_eq!(panels.status(), StatusCode::OK);
    let panels_body = json_body(panels).await;
    let panel_id = panels_body["data"][0]["id"]
        .as_str()
        .expect("panel id exists");

    let panel_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/panels/{panel_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("panel detail succeeds");
    assert_eq!(panel_detail.status(), StatusCode::OK);
    let panel_detail_body = json_body(panel_detail).await;
    assert_eq!(panel_detail_body["data"]["id"], panel_id);

    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    seed_writer_billing_http(app.clone(), &auth_header, patient_id).await;
    let billing_before = writer_billing_fingerprint(&pool, facility_id).await;
    let panel_test_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT membership.test_id FROM lab_panel_tests membership JOIN lab_panels panel ON panel.id = membership.panel_id WHERE panel.facility_id = $1 AND panel.id = $2 ORDER BY membership.test_id",
    ).bind(facility_id).bind(Uuid::parse_str(panel_id).expect("panel id is a UUID"))
        .fetch_all(&pool).await.expect("actual pre-publication panel membership loads");
    assert!(!panel_test_ids.is_empty());
    let mut source_definitions = Vec::new();
    for id in panel_test_ids {
        source_definitions.push((id, writer_source_definition(&pool, facility_id, id).await));
    }
    let capture_before: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&pool)
        .await
        .expect("pre-publication database time loads");
    let order_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/orders")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "test_ids": [],
                        "panel_ids": [panel_id],
                        "priority": "urgent"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("lab order create succeeds");
    assert_eq!(order_response.status(), StatusCode::OK);
    let capture_after: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&pool)
        .await
        .expect("post-publication database time loads");
    let order_body = json_body(order_response).await;
    let order_id = order_body["data"]["id"].as_str().expect("order id exists");
    assert_eq!(order_body["data"]["status"], "ordered");
    assert!(order_body["data"]["test_count"].as_i64().unwrap() >= 1);

    let submit_order = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/laboratory/orders/{order_id}/submit"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("order submit succeeds");
    assert_eq!(submit_order.status(), StatusCode::OK);
    let submit_order_body = json_body(submit_order).await;
    assert_eq!(submit_order_body["data"]["id"], order_id);
    assert_eq!(submit_order_body["data"]["status"], "ordered");

    let order_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/orders/{order_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("lab order detail succeeds");
    assert_eq!(order_detail.status(), StatusCode::OK);
    let order_detail_body = json_body(order_detail).await;
    assert_eq!(order_detail_body["data"]["id"], order_id);
    assert_eq!(order_detail_body["data"]["patient_id"], patient_id);
    let order_tests = order_detail_body["data"]["order_tests"]
        .as_array()
        .expect("order tests are included for result entry");
    assert!(!order_tests.is_empty());
    assert!(order_tests[0]["test"]["name"].is_string());
    let panel_order_test_id = order_tests[0]["test"]["id"]
        .as_str()
        .expect("panel order test id exists");

    let order_uuid = Uuid::parse_str(order_id).expect("order id is a UUID");
    let mut historical_definitions = Vec::new();
    assert_eq!(order_tests.len(), source_definitions.len());
    for (id, source) in &source_definitions {
        let id_string = id.to_string();
        let test = order_tests
            .iter()
            .find(|test| test["test"]["id"].as_str() == Some(id_string.as_str()))
            .expect("public writer includes every actual panel member");
        let wire = &test["test"]["ordered_definition"];
        assert_eq!(
            wire.as_object()
                .expect("ordered definition is an object")
                .len(),
            8
        );
        let actual: hms_domain::laboratory::LabOrderedDefinition =
            serde_json::from_value(wire.clone())
                .expect("actual HTTP ordered definition has the exact valid eight-field contract");
        let persisted = writer_persisted_definition(&pool, facility_id, order_uuid, *id).await;
        let definition =
            assert_writer_definition(&actual, source, &persisted, capture_before, capture_after);
        historical_definitions.push((*id, persisted, definition));
    }
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    let corrected_test_id = Uuid::parse_str(panel_order_test_id).expect("panel test id is a UUID");
    let source = &source_definitions
        .iter()
        .find(|(id, _)| *id == corrected_test_id)
        .expect("selected result test has an actual pre-publication source")
        .1;
    writer_correct_current_source(&pool, facility_id, corrected_test_id, source).await;
    for (id, persisted, _) in &historical_definitions {
        assert!(
            writer_persisted_definition(&pool, facility_id, order_uuid, *id).await == *persisted,
            "trusted current correction retains every public-writer historical tuple"
        );
    }
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    for (id, persisted, _) in &historical_definitions {
        writer_reject_snapshot_rewrite(&pool, facility_id, order_uuid, *id).await;
        assert!(
            writer_persisted_definition(&pool, facility_id, order_uuid, *id).await == *persisted,
            "refused direct rewrite retains all eight public-writer historical fields"
        );
    }
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    let original_ordered_definition = serde_json::to_value(
        &historical_definitions
            .iter()
            .find(|(id, _, _)| *id == corrected_test_id)
            .expect("selected result test has recorded history")
            .2,
    )
    .expect("historical ordered definition serializes");

    let orders = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/orders?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("lab order list succeeds");
    assert_eq!(orders.status(), StatusCode::OK);
    let orders_body = json_body(orders).await;
    assert_eq!(orders_body["data"].as_array().unwrap().len(), 1);
    assert_eq!(orders_body["page"]["limit"], 1);

    let ordered_orders = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/orders?status=ordered&limit=10")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("status-filtered order list succeeds");
    assert_eq!(ordered_orders.status(), StatusCode::OK);
    let ordered_orders_body = json_body(ordered_orders).await;
    assert!(ordered_orders_body["data"]
        .as_array()
        .expect("orders are an array")
        .iter()
        .all(|order| order["status"] == "ordered"));

    let specimen_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/specimens")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "order_id": order_id,
                        "specimen_type": "blood"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("specimen create succeeds");
    assert_eq!(specimen_response.status(), StatusCode::OK);
    let specimen_body = json_body(specimen_response).await;
    let specimen_id = specimen_body["data"]["id"]
        .as_str()
        .expect("specimen id exists");
    assert_eq!(specimen_body["data"]["status"], "collected");

    let collect_order = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/laboratory/orders/{order_id}/collect"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("order collect succeeds");
    assert_eq!(collect_order.status(), StatusCode::OK);
    let collect_order_body = json_body(collect_order).await;
    assert_eq!(collect_order_body["data"]["id"], order_id);
    assert_eq!(collect_order_body["data"]["status"], "specimen_collected");

    let receive_specimen = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/laboratory/specimens/{specimen_id}/receive"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("specimen receive succeeds");
    assert_eq!(receive_specimen.status(), StatusCode::OK);
    let receive_specimen_body = json_body(receive_specimen).await;
    assert_eq!(receive_specimen_body["data"]["id"], specimen_id);
    assert_eq!(receive_specimen_body["data"]["status"], "received");

    let start_processing_order = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/laboratory/orders/{order_id}/start-processing"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("order processing start succeeds");
    assert_eq!(start_processing_order.status(), StatusCode::OK);
    let start_processing_order_body = json_body(start_processing_order).await;
    assert_eq!(start_processing_order_body["data"]["id"], order_id);
    assert_eq!(
        start_processing_order_body["data"]["status"],
        "result_entered"
    );
    assert_eq!(
        start_processing_order_body["data"]["specimens"][0]["id"],
        specimen_id
    );
    assert_eq!(
        start_processing_order_body["data"]["specimens"][0]["order_id"],
        order_id
    );

    let specimen_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/specimens/{specimen_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("specimen detail succeeds");
    assert_eq!(specimen_detail.status(), StatusCode::OK);
    let specimen_detail_body = json_body(specimen_detail).await;
    assert_eq!(specimen_detail_body["data"]["id"], specimen_id);
    assert_eq!(specimen_detail_body["data"]["order_id"], order_id);

    let specimens = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/specimens?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("specimen list succeeds");
    assert_eq!(specimens.status(), StatusCode::OK);

    let result_entered_orders = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/orders?status=result_entered&limit=10")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("result-entered order list succeeds");
    assert_eq!(result_entered_orders.status(), StatusCode::OK);
    let result_entered_orders_body = json_body(result_entered_orders).await;
    let result_entered_order = result_entered_orders_body["data"]
        .as_array()
        .expect("orders are an array")
        .iter()
        .find(|order| order["id"] == order_id)
        .expect("result-entered order appears in worklist");
    assert_eq!(result_entered_order["specimens"][0]["id"], specimen_id);
    assert_eq!(result_entered_order["specimens"][0]["order_id"], order_id);

    let result_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/results")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "specimen_id": specimen_id,
                        "test_id": panel_order_test_id,
                        "value": "negative",
                        "unit": null
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("result create succeeds");
    assert_eq!(result_response.status(), StatusCode::OK);
    let result_body = json_body(result_response).await;
    let result_id = result_body["data"]["id"]
        .as_str()
        .expect("result id exists");
    assert_eq!(result_body["data"]["status"], "entered");
    assert_eq!(
        result_body["data"]["ordered_definition"],
        original_ordered_definition
    );
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );

    let result_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/results/{result_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("result detail succeeds");
    assert_eq!(result_detail.status(), StatusCode::OK);
    let result_detail_body = json_body(result_detail).await;
    assert_eq!(result_detail_body["data"]["id"], result_id);
    assert_eq!(result_detail_body["data"]["specimen_id"], specimen_id);
    assert_eq!(
        result_detail_body["data"]["ordered_definition"],
        original_ordered_definition
    );

    let results = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/results?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("result list succeeds");
    assert_eq!(results.status(), StatusCode::OK);

    let unverified_results = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/results?is_verified=false&limit=10")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("unverified result list succeeds");
    assert_eq!(unverified_results.status(), StatusCode::OK);
    let unverified_results_body = json_body(unverified_results).await;
    assert!(unverified_results_body["data"]
        .as_array()
        .expect("results are an array")
        .iter()
        .all(|result| result["verified_at"].is_null()));

    let bulk_verify = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/results/bulk-verify")
                .header(AUTHORIZATION, reviewer.bearer())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "order_id": order_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("bulk result verification succeeds");
    assert_eq!(bulk_verify.status(), StatusCode::OK);
    let bulk_verify_body = json_body(bulk_verify).await;
    assert_eq!(bulk_verify_body["data"]["verified_count"], 1);

    let verify = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/laboratory/results/{result_id}/verify"))
                .header(AUTHORIZATION, reviewer.bearer())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("result verification succeeds");
    assert_eq!(verify.status(), StatusCode::OK);
    let verify_body = json_body(verify).await;
    assert_eq!(verify_body["data"]["status"], "verified");
    assert!(verify_body["data"]["verified_at"].is_string());
    assert_eq!(
        verify_body["data"]["ordered_definition"],
        original_ordered_definition
    );
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );

    let bulk_order_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/orders")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "test_ids": [test_id],
                        "panel_ids": [],
                        "priority": "routine"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("bulk result lab order create succeeds");
    assert_eq!(bulk_order_response.status(), StatusCode::OK);
    let bulk_order_body = json_body(bulk_order_response).await;
    let bulk_order_id = bulk_order_body["data"]["id"]
        .as_str()
        .expect("bulk order id exists");

    let bulk_specimen_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/specimens")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "order_id": bulk_order_id,
                        "specimen_type": "blood"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("bulk result specimen create succeeds");
    assert_eq!(bulk_specimen_response.status(), StatusCode::OK);
    let bulk_specimen_body = json_body(bulk_specimen_response).await;
    let bulk_specimen_id = bulk_specimen_body["data"]["id"]
        .as_str()
        .expect("bulk specimen id exists");

    let bulk_result_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/results/bulk")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "order_id": bulk_order_id,
                        "specimen_id": bulk_specimen_id,
                        "results": [{
                            "order_test_id": test_id,
                            "value": "positive",
                            "unit": null
                        }]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("bulk result create succeeds");
    assert_eq!(bulk_result_create.status(), StatusCode::OK);
    let bulk_result_create_body = json_body(bulk_result_create).await;
    assert_eq!(bulk_result_create_body["data"]["created_count"], 1);
    assert_eq!(
        bulk_result_create_body["data"]["results"][0]["status"],
        "entered"
    );

    let cancel_order_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/orders")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "test_ids": [test_id],
                        "panel_ids": [],
                        "priority": "routine"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancellable lab order create succeeds");
    assert_eq!(cancel_order_response.status(), StatusCode::OK);
    let cancel_order_body = json_body(cancel_order_response).await;
    let cancel_order_id = cancel_order_body["data"]["id"]
        .as_str()
        .expect("cancel order id exists");

    let cancel_order = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/laboratory/orders/{cancel_order_id}/cancel"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "cancellation_reason": "Duplicate order"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("order cancel succeeds");
    assert_eq!(cancel_order.status(), StatusCode::OK);
    let cancel_order_body = json_body(cancel_order).await;
    assert_eq!(cancel_order_body["data"]["id"], cancel_order_id);
    assert_eq!(cancel_order_body["data"]["status"], "cancelled");

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/orders?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("laboratory denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    let denied_order_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/orders/{order_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("laboratory order detail denial succeeds");
    assert_eq!(denied_order_detail.status(), StatusCode::FORBIDDEN);

    let denied_order_action = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/laboratory/orders/{order_id}/start-processing"
                ))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("laboratory order action denial succeeds");
    assert_eq!(denied_order_action.status(), StatusCode::FORBIDDEN);

    let denied_specimen_action = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/laboratory/specimens/{specimen_id}/receive"
                ))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("laboratory specimen action denial succeeds");
    assert_eq!(denied_specimen_action.status(), StatusCode::FORBIDDEN);

    let denied_bulk_verify = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/results/bulk-verify")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "order_id": order_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("laboratory bulk verification denial succeeds");
    assert_eq!(denied_bulk_verify.status(), StatusCode::FORBIDDEN);

    let denied_bulk_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/laboratory/results/bulk")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "order_id": bulk_order_id,
                        "specimen_id": bulk_specimen_id,
                        "results": [{
                            "order_test_id": test_id,
                            "value": "positive"
                        }]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("laboratory bulk result create denial succeeds");
    assert_eq!(denied_bulk_create.status(), StatusCode::FORBIDDEN);

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/orders/{order_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("later real public order read succeeds");
    assert_eq!(response.status(), StatusCode::OK);
    let read_order = json_body(response).await;
    for (id, persisted, definition) in &historical_definitions {
        let id_string = id.to_string();
        let test = read_order["data"]["order_tests"]
            .as_array()
            .expect("order tests are an array")
            .iter()
            .find(|test| test["test"]["id"].as_str() == Some(id_string.as_str()))
            .expect("later read retains the exact public-writer member");
        assert_eq!(
            test["test"]["ordered_definition"],
            serde_json::to_value(definition).unwrap()
        );
        assert!(
            writer_persisted_definition(&pool, facility_id, order_uuid, *id).await == *persisted,
            "later HTTP lifecycle and reads retain every full historical tuple"
        );
    }
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/laboratory/results/{result_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("later real public result read succeeds");
    assert_eq!(response.status(), StatusCode::OK);
    let read_result = json_body(response).await;
    assert_eq!(
        read_result["data"]["ordered_definition"],
        original_ordered_definition
    );
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
}

type WriterSourceDefinition = (i64, String, String, Option<String>, String, Option<String>);
type WriterPersistedDefinition = (
    String,
    Option<i64>,
    Option<chrono::DateTime<chrono::Utc>>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn writer_source_definition(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    test_id: uuid::Uuid,
) -> WriterSourceDefinition {
    sqlx::query_as(
        "SELECT version, code, name, category, specimen_type, result_unit FROM lab_tests WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility_id)
    .bind(test_id)
    .fetch_one(pool)
    .await
    .expect("actual current laboratory definition loads")
}

async fn writer_persisted_definition(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    order_id: uuid::Uuid,
    test_id: uuid::Uuid,
) -> WriterPersistedDefinition {
    sqlx::query_as(
        r#"
        SELECT binding.definition_snapshot_state, binding.definition_catalog_version,
               binding.definition_captured_at, binding.definition_code,
               binding.definition_name, binding.definition_category,
               binding.definition_specimen_type, binding.definition_result_unit
        FROM lab_order_tests binding
        JOIN lab_orders orders ON orders.id = binding.order_id
        WHERE orders.facility_id = $1 AND binding.order_id = $2 AND binding.test_id = $3
        "#,
    )
    .bind(facility_id)
    .bind(order_id)
    .bind(test_id)
    .fetch_one(pool)
    .await
    .expect("actual persisted eight-field ordered definition loads")
}

fn assert_writer_definition(
    actual: &hms_domain::laboratory::LabOrderedDefinition,
    source: &WriterSourceDefinition,
    persisted: &WriterPersistedDefinition,
    before: chrono::DateTime<chrono::Utc>,
    after: chrono::DateTime<chrono::Utc>,
) -> hms_domain::laboratory::LabOrderedDefinition {
    assert!(source.0 > 0);
    let captured_at = persisted.2.expect("writer records an actual capture time");
    assert!(captured_at >= before && captured_at <= after);
    let expected = hms_domain::laboratory::LabOrderedDefinition {
        state: hms_domain::laboratory::LabOrderedDefinitionState::Captured,
        catalog_version: Some(source.0.to_string()),
        captured_at: Some(captured_at),
        code: Some(source.1.clone()),
        name: Some(source.2.clone()),
        category: source.3.clone(),
        specimen_type: Some(source.4.clone()),
        result_unit: source.5.clone(),
    };
    let expected_persisted = (
        "captured".to_owned(),
        Some(source.0),
        Some(captured_at),
        Some(source.1.clone()),
        Some(source.2.clone()),
        source.3.clone(),
        Some(source.4.clone()),
        source.5.clone(),
    );
    assert!(
        persisted == &expected_persisted,
        "writer persists all eight source facts exactly"
    );
    assert!(
        actual == &expected,
        "production read exposes the persisted ordered definition"
    );
    assert_eq!(
        serde_json::to_value(actual)
            .expect("ordered definition serializes")
            .as_object()
            .expect("ordered definition is an object")
            .len(),
        8
    );
    expected
}

async fn writer_correct_current_source(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    test_id: uuid::Uuid,
    source: &WriterSourceDefinition,
) {
    // Trusted fixture maintenance, following laboratory_ordered_definition.rs.
    // No public metadata editor exists, and no editor attribution is invented.
    let corrected: (i64, Option<uuid::Uuid>) = sqlx::query_as(
        r#"
        WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at)
        UPDATE lab_tests
        SET name = 'Synthetic replacement current', specimen_type = 'plasma',
            category = 'Current only', result_unit = 'current-unit',
            version = version + 1, updated_at = point.at,
            catalog_changed_at = point.at, catalog_changed_by_user_id = NULL
        FROM point
        WHERE facility_id = $1 AND id = $2
        RETURNING version, catalog_changed_by_user_id
        "#,
    )
    .bind(facility_id)
    .bind(test_id)
    .fetch_one(pool)
    .await
    .expect("legitimate trusted current-definition correction succeeds");
    assert_eq!(corrected.0, source.0 + 1);
    assert!(corrected.1.is_none());
    let current = writer_source_definition(pool, facility_id, test_id).await;
    assert!(
        current
            == (
                source.0 + 1,
                source.1.clone(),
                "Synthetic replacement current".to_owned(),
                Some("Current only".to_owned()),
                "plasma".to_owned(),
                Some("current-unit".to_owned()),
            ),
        "the current source actually changes while permanent code/identity remain"
    );
}

async fn writer_reject_snapshot_rewrite(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    order_id: uuid::Uuid,
    test_id: uuid::Uuid,
) {
    let error = sqlx::query(
        r#"
        UPDATE lab_order_tests binding SET definition_name = 'Forged writer snapshot'
        FROM lab_orders orders
        WHERE orders.id = binding.order_id AND orders.facility_id = $1
          AND binding.order_id = $2 AND binding.test_id = $3
        "#,
    )
    .bind(facility_id)
    .bind(order_id)
    .bind(test_id)
    .execute(pool)
    .await
    .expect_err("direct persisted snapshot rewriting must be refused");
    let database = error
        .as_database_error()
        .expect("intrinsic database refusal");
    assert!(
        database.code().as_deref() == Some("P0001")
            && database.message() == "laboratory_ordered_definition_immutable",
        "the intended snapshot immutability guard rejects the rewrite"
    );
}

async fn writer_billing_fingerprint(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
) -> Vec<(&'static str, i64, String)> {
    let mut state = Vec::new();
    let mut transaction = pool
        .begin()
        .await
        .expect("billing fingerprint transaction starts");
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *transaction)
        .await
        .expect("billing fingerprint is a coherent read-only snapshot");
    sqlx::query("SET LOCAL TIME ZONE 'UTC'")
        .execute(&mut *transaction)
        .await
        .expect("billing JSON timestamp rendering is deterministic");
    // These fixed table names are test code, never request input. Full-row JSON
    // stays inside PostgreSQL; only a count and SHA-256 digest can be reported.
    for table in ["invoices", "invoice_lines", "payments", "receipts"] {
        let sql = format!(
            r#"
            SELECT count(*)::bigint,
                   encode(sha256(convert_to(
                       COALESCE(jsonb_agg(to_jsonb(item) ORDER BY item.id), '[]'::jsonb)::text,
                       'UTF8')), 'hex')
            FROM {table} item WHERE item.facility_id = $1
            "#
        );
        let (count, digest): (i64, String) = sqlx::query_as(&sql)
            .bind(facility_id)
            .fetch_one(&mut *transaction)
            .await
            .expect("facility-wide billing count and full-row fingerprint load");
        assert!(
            count > 0,
            "preexisting paid billing fixture keeps {table} nonempty"
        );
        state.push((table, count, digest));
    }
    transaction
        .commit()
        .await
        .expect("read-only billing fingerprint completes");
    state
}

async fn seed_writer_billing_http(app: TestApp, auth_header: &str, patient_id: &str) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/billing/service-catalog?limit=100&is_active=true")
                .header(AUTHORIZATION, auth_header)
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("real billing service catalog request succeeds");
    assert_eq!(response.status(), StatusCode::OK);
    let catalog = json_body(response).await;
    let service_price_id = catalog["data"]
        .as_array()
        .expect("billing catalog is an array")
        .iter()
        .find(|service| {
            service["active"] == true
                && service["active_price_amount_minor"]
                    .as_i64()
                    .unwrap_or_default()
                    > 0
        })
        .and_then(|service| service["active_price_id"].as_str())
        .expect("active positive-priced billing service exists");
    let response = app.clone().oneshot(
        Request::builder().method(Method::POST).uri("/api/v2/billing/invoices")
            .header(AUTHORIZATION, auth_header).header("content-type", "application/json")
            .body(Body::from(json!({
                "patient_id": patient_id, "service_price_id": service_price_id, "quantity": 1
            }).to_string())).expect("request builds"),
    ).await.expect("preexisting invoice creation uses the real billing HTTP route");
    assert_eq!(response.status(), StatusCode::OK);
    let invoice = json_body(response).await;
    let invoice_id = invoice["data"]["id"].as_str().expect("invoice id exists");
    let gross_amount = invoice["data"]["gross_amount_minor"]
        .as_i64()
        .expect("invoice amount exists");
    assert!(gross_amount > 0);
    let response = app.clone().oneshot(
        Request::builder().method(Method::POST).uri("/api/v2/billing/payments")
            .header(AUTHORIZATION, auth_header).header("content-type", "application/json")
            .body(Body::from(json!({
                "invoice_id": invoice_id, "amount_minor": gross_amount, "method": "mobile_money"
            }).to_string())).expect("request builds"),
    ).await.expect("preexisting payment creation uses the real billing HTTP route");
    assert_eq!(response.status(), StatusCode::OK);
    let payment = json_body(response).await;
    assert_eq!(payment["data"]["method"], "mobile_money");
    assert_eq!(payment["data"]["amount_minor"], gross_amount);
    let payment_id = payment["data"]["id"].as_str().expect("payment id exists");
    let response = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/billing/payments/{payment_id}/receipt"))
                .header(AUTHORIZATION, auth_header)
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("preexisting receipt reads through the real billing HTTP route");
    assert_eq!(response.status(), StatusCode::OK);
    let receipt = json_body(response).await;
    assert!(receipt["data"]["id"].is_string());
    assert_eq!(receipt["data"]["payment_id"], payment_id);
    assert_eq!(receipt["data"]["invoice_id"], invoice_id);
    assert_eq!(
        receipt["data"]["receipt_number"],
        payment["data"]["receipt_number"]
    );
    assert_eq!(receipt["data"]["amount_minor"], gross_amount);
}
