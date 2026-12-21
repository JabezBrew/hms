use super::*;

#[tokio::test]
async fn ward_admission_and_nursing_workflows_are_patient_access_scoped() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);

    let created_ward_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/wards")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "TEST-WARD",
                        "name": "Test Ward"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward create succeeds");
    assert_eq!(created_ward_response.status(), StatusCode::OK);
    let created_ward_body = json_body(created_ward_response).await;
    assert_eq!(created_ward_body["data"]["code"], "TEST-WARD");
    assert_eq!(created_ward_body["data"]["name"], "Test Ward");
    assert_eq!(created_ward_body["data"]["status"], "active");
    assert_eq!(created_ward_body["data"]["active_bed_count"], 0);
    assert_eq!(created_ward_body["data"]["available_bed_count"], 0);
    assert_eq!(created_ward_body["data"]["occupied_bed_count"], 0);
    assert_eq!(created_ward_body["data"]["reserved_bed_count"], 0);
    assert_eq!(created_ward_body["data"]["cleaning_bed_count"], 0);
    let created_ward_id = created_ward_body["data"]["id"]
        .as_str()
        .expect("created ward id exists");
    let updated_ward_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/wards/{created_ward_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "TEST-WARD-RENAMED",
                        "name": "Renamed Test Ward",
                        "status": "inactive"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward update succeeds");
    assert_eq!(updated_ward_response.status(), StatusCode::OK);
    let updated_ward_body = json_body(updated_ward_response).await;
    assert_eq!(updated_ward_body["data"]["id"], created_ward_id);
    assert_eq!(updated_ward_body["data"]["code"], "TEST-WARD-RENAMED");
    assert_eq!(updated_ward_body["data"]["name"], "Renamed Test Ward");
    assert_eq!(updated_ward_body["data"]["status"], "inactive");

    let ward_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward list succeeds");
    assert_eq!(ward_response.status(), StatusCode::OK);
    let ward_body = json_body(ward_response).await;
    let ward_id = ward_body["data"][0]["id"].as_str().expect("ward id exists");

    let ward_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/{ward_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward detail succeeds");
    assert_eq!(ward_detail.status(), StatusCode::OK);
    let ward_detail_body = json_body(ward_detail).await;
    assert_eq!(ward_detail_body["data"]["id"], ward_id);

    let ward_analytics = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/analytics?ward_id={ward_id}&start_date=2026-06-01&end_date=2026-06-04"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward analytics succeeds");
    assert_eq!(ward_analytics.status(), StatusCode::OK);
    let ward_analytics_body = json_body(ward_analytics).await;
    assert_eq!(
        ward_analytics_body["data"]["meta"]["mode"],
        "rust_v2_aggregates"
    );
    assert!(!ward_analytics_body["data"]["meta"]["unavailable_metrics"]
        .as_array()
        .expect("unavailable metrics exist")
        .iter()
        .any(|metric| metric == "transfers"));
    let movement_metrics = ward_analytics_body["data"]["admissions_by_ward"]
        .as_array()
        .expect("ward episode metrics exist");
    assert!(!movement_metrics.is_empty());
    assert!(movement_metrics
        .iter()
        .all(|metric| metric["transfers"].as_i64() == Some(0)));
    assert!(ward_analytics_body["data"]["meta"]["partial_metrics"].is_array());
    assert!(
        ward_analytics_body["data"]["occupancy_trends"]
            .as_array()
            .expect("occupancy trends exist")
            .len()
            >= 4
    );
    assert!(ward_analytics_body["data"]["ward_utilization"]
        .as_array()
        .expect("ward utilization exists")
        .iter()
        .all(|metric| metric.get("ward_id").is_some()));

    let section_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/wards/{ward_id}/sections"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "EAST",
                        "name": "East Section"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward section create succeeds");
    assert_eq!(section_response.status(), StatusCode::OK);
    let section_body = json_body(section_response).await;
    let section_id = section_body["data"]["id"]
        .as_str()
        .expect("section id exists");

    let bed_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/wards/{ward_id}/beds"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "section_id": section_id,
                        "bed_code": "E-99"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward bed create succeeds");
    assert_eq!(bed_response.status(), StatusCode::OK);
    let bed_body = json_body(bed_response).await;
    let bed_id = bed_body["data"]["id"].as_str().expect("bed id exists");
    assert_eq!(bed_body["data"]["status"], "available");
    let updated_bed_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/wards/beds/{bed_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "section_id": section_id,
                        "bed_code": "E-100",
                        "status": "cleaning"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward bed update succeeds");
    assert_eq!(updated_bed_response.status(), StatusCode::OK);
    let updated_bed_body = json_body(updated_bed_response).await;
    assert_eq!(updated_bed_body["data"]["id"], bed_id);
    assert_eq!(updated_bed_body["data"]["bed_code"], "E-100");
    assert_eq!(updated_bed_body["data"]["status"], "cleaning");
    let updated_section_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/wards/sections/{section_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "EAST-RENAMED",
                        "name": "Renamed East Section",
                        "status": "inactive"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward section update succeeds");
    assert_eq!(updated_section_response.status(), StatusCode::OK);
    let updated_section_body = json_body(updated_section_response).await;
    assert_eq!(updated_section_body["data"]["id"], section_id);
    assert_eq!(updated_section_body["data"]["code"], "EAST-RENAMED");
    assert_eq!(updated_section_body["data"]["name"], "Renamed East Section");
    assert_eq!(updated_section_body["data"]["status"], "inactive");

    let bed_list = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/{ward_id}/beds?limit=10"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward beds list succeeds");
    assert_eq!(bed_list.status(), StatusCode::OK);
    let bed_list_body = json_body(bed_list).await;
    assert_eq!(bed_list_body["page"]["limit"], 10);

    let bed_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/beds/{bed_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward bed detail succeeds");
    assert_eq!(bed_detail.status(), StatusCode::OK);
    let bed_detail_body = json_body(bed_detail).await;
    assert_eq!(bed_detail_body["data"]["id"], bed_id);
    assert_eq!(bed_detail_body["data"]["section_id"], section_id);

    let section_list = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/{ward_id}/sections?limit=10"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward sections list succeeds");
    assert_eq!(section_list.status(), StatusCode::OK);
    let section_list_body = json_body(section_list).await;
    assert!(section_list_body["data"]
        .as_array()
        .expect("sections are an array")
        .iter()
        .any(|section| section["id"] == section_id));

    let section_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/sections/{section_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward section detail succeeds");
    assert_eq!(section_detail.status(), StatusCode::OK);
    let section_detail_body = json_body(section_detail).await;
    assert_eq!(section_detail_body["data"]["id"], section_id);
    assert_eq!(section_detail_body["data"]["ward_id"], ward_id);
    assert_eq!(section_detail_body["data"]["active_bed_count"], 1);
    assert_eq!(section_detail_body["data"]["available_bed_count"], 0);
    assert_eq!(section_detail_body["data"]["occupied_bed_count"], 0);
    assert_eq!(section_detail_body["data"]["reserved_bed_count"], 0);
    assert_eq!(section_detail_body["data"]["cleaning_bed_count"], 1);

    let section_beds = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/sections/{section_id}/beds?limit=10"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward section beds list succeeds");
    assert_eq!(section_beds.status(), StatusCode::OK);
    let section_beds_body = json_body(section_beds).await;
    assert!(section_beds_body["data"]
        .as_array()
        .expect("section beds are an array")
        .iter()
        .any(|bed| bed["id"] == bed_id));

    let patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=2")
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
    let case_patient_id = patient_body["data"][1]["id"]
        .as_str()
        .expect("case patient id exists");

    let lab_catalog_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/laboratory/test-catalog?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("lab catalog succeeds");
    assert_eq!(lab_catalog_response.status(), StatusCode::OK);
    let lab_catalog_body = json_body(lab_catalog_response).await;
    let lab_test_id = lab_catalog_body["data"][0]["id"]
        .as_str()
        .expect("lab test id exists");

    let pre_admission_lab_order = app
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
                        "test_ids": [lab_test_id],
                        "panel_ids": [],
                        "priority": "routine"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("pre-admission lab order create succeeds");
    assert_eq!(pre_admission_lab_order.status(), StatusCode::OK);

    let admission_case_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admissions/cases")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": case_patient_id,
                        "ward_id": ward_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("admission case create succeeds");
    assert_eq!(admission_case_response.status(), StatusCode::OK);
    let admission_case_body = json_body(admission_case_response).await;
    let admission_case_id = admission_case_body["data"]["id"]
        .as_str()
        .expect("admission case id exists");
    assert_eq!(
        admission_case_body["data"]["status"],
        "ready_for_activation"
    );

    let premature_discharge = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/discharges")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "admission_case_id": admission_case_id }).to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("premature discharge request completes");
    let conflict = assert_json_status(premature_discharge, StatusCode::CONFLICT).await;
    assert_eq!(conflict["error"]["code"], "discharge_create_failed");

    let admission_case_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admissions/cases/{admission_case_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("admission case detail succeeds");
    assert_eq!(admission_case_detail.status(), StatusCode::OK);
    let admission_case_detail_body = json_body(admission_case_detail).await;
    assert_eq!(admission_case_detail_body["data"]["id"], admission_case_id);
    assert_eq!(
        admission_case_detail_body["data"]["status"],
        "ready_for_activation"
    );
    assert_eq!(
        admission_case_detail_body["data"]["patient_id"],
        case_patient_id
    );

    let reserve_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/admissions/cases/{admission_case_id}/reserve-bed"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "bed_id": null }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("admission bed reservation succeeds");
    assert_eq!(reserve_response.status(), StatusCode::OK);
    let reserve_body = json_body(reserve_response).await;
    assert!(reserve_body["data"]["bed_id"].is_string());
    let reserved_bed_id = reserve_body["data"]["bed_id"]
        .as_str()
        .expect("reserved bed id exists");

    let inactive_admission_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admissions/{admission_case_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("inactive admission detail succeeds");
    assert_eq!(inactive_admission_detail.status(), StatusCode::NOT_FOUND);

    let activate_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/admissions/cases/{admission_case_id}/activate"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("admission case activation succeeds");
    assert_eq!(activate_response.status(), StatusCode::OK);
    let activate_body = json_body(activate_response).await;
    assert_eq!(activate_body["data"]["status"], "admitted");

    let active_admission_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admissions/{admission_case_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("active admission detail succeeds");
    assert_eq!(active_admission_detail.status(), StatusCode::OK);
    let active_admission_detail_body = json_body(active_admission_detail).await;
    assert_eq!(
        active_admission_detail_body["data"]["admission_id"],
        admission_case_id
    );
    assert_eq!(
        active_admission_detail_body["data"]["patient_id"],
        case_patient_id
    );
    assert_eq!(
        active_admission_detail_body["data"]["admission_status"],
        "admitted"
    );

    let occupied_beds_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/{ward_id}/beds?limit=100"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("occupied ward beds list succeeds");
    assert_eq!(occupied_beds_response.status(), StatusCode::OK);
    let occupied_beds_body = json_body(occupied_beds_response).await;
    let occupied_bed = occupied_beds_body["data"]
        .as_array()
        .expect("beds are an array")
        .iter()
        .find(|bed| bed["id"] == reserved_bed_id)
        .expect("reserved bed appears in ward bed list");
    assert!(occupied_bed.get("occupied_since").is_none());
    assert!(occupied_bed.get("active_admission_id").is_none());
    assert!(occupied_bed.get("admitted_at").is_none());
    assert!(occupied_bed.get("patient_id").is_none());
    assert!(occupied_bed.get("patient_code").is_none());
    assert!(occupied_bed.get("patient_display_name").is_none());

    let bed_map_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/{ward_id}/bed-map"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward bed map succeeds");
    assert_eq!(bed_map_response.status(), StatusCode::OK);
    let bed_map_body = json_body(bed_map_response).await;
    assert_eq!(bed_map_body["data"]["ward_id"], ward_id);
    assert!(
        bed_map_body["data"]["totals"]["total_bed_count"]
            .as_i64()
            .expect("bed map total is numeric")
            >= 1
    );
    assert_eq!(bed_map_body["data"]["totals"]["occupied_bed_count"], 1);
    let bed_map_bed = bed_map_body["data"]["sections"]
        .as_array()
        .expect("bed map sections are an array")
        .iter()
        .flat_map(|section| {
            section["beds"]
                .as_array()
                .expect("bed map section beds are arrays")
                .iter()
        })
        .find(|bed| bed["id"] == reserved_bed_id)
        .expect("reserved bed appears in ward bed map");
    assert!(bed_map_bed["occupied_since"].is_string());
    assert!(bed_map_bed.get("active_admission_id").is_none());
    assert!(bed_map_bed.get("admission_id").is_none());
    assert!(bed_map_bed.get("patient_id").is_none());
    assert!(bed_map_bed.get("patient_code").is_none());
    assert!(bed_map_bed.get("patient_display_name").is_none());

    let cancellable_case = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admissions/cases")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "ward_id": ward_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancellable admission case create succeeds");
    assert_eq!(cancellable_case.status(), StatusCode::OK);
    let cancellable_case_body = json_body(cancellable_case).await;
    let cancellable_case_id = cancellable_case_body["data"]["id"]
        .as_str()
        .expect("cancellable admission case id exists");

    let cancel_case = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/admissions/cases/{cancellable_case_id}/cancel"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("admission case cancel succeeds");
    assert_eq!(cancel_case.status(), StatusCode::OK);
    let cancel_case_body = json_body(cancel_case).await;
    assert_eq!(cancel_case_body["data"]["status"], "cancelled");

    let admission_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admissions")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "ward_id": ward_id,
                        "bed_id": null
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("admission create succeeds");
    assert_eq!(admission_response.status(), StatusCode::OK);
    let admission_body = json_body(admission_response).await;
    let admission_id = admission_body["data"]["admission_id"]
        .as_str()
        .expect("admission id exists");
    assert_eq!(admission_body["data"]["admission_status"], "admitted");

    let board_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/board?limit=1&patient_id={patient_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward board succeeds");
    assert_eq!(board_response.status(), StatusCode::OK);
    let board_body = json_body(board_response).await;
    assert_eq!(board_body["data"].as_array().unwrap().len(), 1);
    let board_row = &board_body["data"][0];
    assert_eq!(board_row["open_nursing_task_count"], 0);
    assert_eq!(board_row["overdue_nursing_task_count"], 0);
    assert_eq!(board_row["due_medication_count"], 0);
    assert_eq!(board_row["active_alert_count"], 0);
    assert_eq!(board_row["critical_alert_count"], 0);
    assert_eq!(board_row["unverified_result_count"], 0);
    assert_eq!(board_row["critical_unverified_result_count"], 0);
    assert_eq!(board_row["pending_lab_order_count"], 0);
    assert_eq!(board_row["open_discharge_blocker_count"], 0);
    assert!(board_row["last_activity_at"].is_string());

    // Free-text board searches use a POST body, both for house and single-ward boards.
    for (filters, matches) in [
        (json!({"search": board_row["patient_display_name"]}), true),
        (
            json!({"search": board_row["patient_code"], "ward_id": ward_id}),
            true,
        ),
        (
            json!({"search": board_row["ward_name"], "ward_id": ward_id}),
            true,
        ),
        (json!({"search": "%", "patient_id": patient_id}), false),
    ] {
        let response = fixture_json_post(
            &app,
            Some(&access_token),
            "/api/v2/wards/board/search",
            filters,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        let rows = body["data"].as_array().expect("board search rows");
        assert_eq!(
            rows.iter().any(|row| row["admission_id"] == admission_id),
            matches
        );
    }

    let current_lab_order = app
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
                        "test_ids": [lab_test_id],
                        "panel_ids": [],
                        "priority": "routine"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("current lab order create succeeds");
    assert_eq!(current_lab_order.status(), StatusCode::OK);

    let results_board = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/board?limit=1&patient_id={patient_id}&monitoring_filter=results"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("results ward board succeeds");
    assert_eq!(results_board.status(), StatusCode::OK);
    let results_board_body = json_body(results_board).await;
    let results_row = &results_board_body["data"][0];
    assert_eq!(results_row["pending_lab_order_count"], 1);

    let task_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/nursing/tasks")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_id,
                        "task_type": "observation",
                        "due_at": "2026-05-10T11:00:00Z",
                        "assigned_to_user_id": null
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("nursing task create succeeds");
    assert_eq!(task_response.status(), StatusCode::OK);
    let task_body = json_body(task_response).await;
    let task_id = task_body["data"]["id"].as_str().expect("task id exists");
    assert_eq!(task_body["data"]["status"], "open");

    let complete_task = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/nursing/tasks/{task_id}/complete"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("nursing task complete succeeds");
    assert_eq!(complete_task.status(), StatusCode::OK);
    let complete_task_body = json_body(complete_task).await;
    assert_eq!(complete_task_body["data"]["status"], "completed");

    let cancellable_task_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/nursing/tasks")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_id,
                        "task_type": "observation",
                        "due_at": "2026-05-10T11:30:00Z",
                        "assigned_to_user_id": null
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("cancellable nursing task create succeeds");
    assert_eq!(cancellable_task_response.status(), StatusCode::OK);
    let cancellable_task_body = json_body(cancellable_task_response).await;
    let cancellable_task_id = cancellable_task_body["data"]["id"]
        .as_str()
        .expect("task id exists");

    let cancel_task = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/nursing/tasks/{cancellable_task_id}/cancel"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("nursing task cancel succeeds");
    assert_eq!(cancel_task.status(), StatusCode::OK);
    let cancel_task_body = json_body(cancel_task).await;
    assert_eq!(cancel_task_body["data"]["status"], "cancelled");

    let medication_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/nursing/medication-administrations")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_id,
                        "medication_name": "Paracetamol",
                        "scheduled_at": "2026-05-10T12:00:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("medication administration create succeeds");
    assert_eq!(medication_response.status(), StatusCode::OK);
    let medication_body = json_body(medication_response).await;
    let medication_id = medication_body["data"]["id"]
        .as_str()
        .expect("medication administration id exists");
    assert_eq!(medication_body["data"]["status"], "scheduled");

    let attention_board = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/board?ward_id={ward_id}&patient_id={patient_id}&limit=1&monitoring_filter=needs_attention&sort=attention"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("attention ward board succeeds");
    assert_eq!(attention_board.status(), StatusCode::OK);
    let attention_board_body = json_body(attention_board).await;
    let attention_row = &attention_board_body["data"][0];
    assert_eq!(attention_row["due_medication_count"], 1);
    assert!(attention_row["next_due_medication_at"].is_string());

    let administer_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/nursing/medication-administrations/{medication_id}/administer"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "witness_user_id": null }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("medication administration update succeeds");
    assert_eq!(administer_response.status(), StatusCode::OK);
    let administer_body = json_body(administer_response).await;
    assert_eq!(administer_body["data"]["status"], "administered");

    let handoff_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/nursing/handoffs")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "ward_id": ward_id,
                        "to_user_id": owner_id,
                        "shift_label": "day"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("handoff create succeeds");
    assert_eq!(handoff_response.status(), StatusCode::OK);
    let handoff_body = json_body(handoff_response).await;
    let handoff_id = handoff_body["data"]["id"]
        .as_str()
        .expect("handoff id exists");

    let complete_handoff = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/nursing/handoffs/{handoff_id}/complete"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("handoff complete succeeds");
    assert_eq!(complete_handoff.status(), StatusCode::OK);
    let handoff_complete_body = json_body(complete_handoff).await;
    assert_eq!(handoff_complete_body["data"]["status"], "completed");

    let sheet_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/nursing/treatment-sheets")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_id,
                        "sheet_date": "2026-05-10"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("treatment sheet create succeeds");
    assert_eq!(sheet_response.status(), StatusCode::OK);
    let sheet_body = json_body(sheet_response).await;
    assert_eq!(sheet_body["data"]["status"], "active");

    let discharge_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/discharges")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("discharge create succeeds");
    assert_eq!(discharge_response.status(), StatusCode::OK);
    let discharge_body = json_body(discharge_response).await;
    let discharge_id = discharge_body["data"]["id"]
        .as_str()
        .expect("discharge id exists");
    assert_eq!(discharge_body["data"]["status"], "requested");

    let discharge_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/discharges/{discharge_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("discharge detail succeeds");
    assert_eq!(discharge_detail.status(), StatusCode::OK);
    let discharge_detail_body = json_body(discharge_detail).await;
    assert_eq!(discharge_detail_body["data"]["id"], discharge_id);
    assert_eq!(discharge_detail_body["data"]["cancellation_revision"], 0);
    assert_eq!(
        discharge_detail_body["data"]["admission_case_id"],
        admission_id
    );

    let cancellation_detail_request = |token: &str| {
        Request::builder()
            .uri(format!("/api/v2/discharges/{discharge_id}/cancellation"))
            .header(AUTHORIZATION, token)
            .body(Body::empty())
            .expect("request builds")
    };
    let cancel_request = |reason: Option<&str>, revision, placement| {
        Request::builder()
            .method(Method::POST)
            .uri(format!("/api/v2/discharges/{discharge_id}/cancel"))
            .header(AUTHORIZATION, auth_header.clone())
            .header("content-type", "application/json")
            .body(Body::from(
                json!({"reason": reason, "expected_cancellation_revision": revision, "expected_placement_revision": placement}).to_string(),
            ))
            .expect("request builds")
    };
    let request_discharge_again = || {
        Request::builder()
            .method(Method::POST)
            .uri("/api/v2/discharges")
            .header(AUTHORIZATION, auth_header.clone())
            .header("content-type", "application/json")
            .body(Body::from(
                json!({"admission_case_id": admission_id}).to_string(),
            ))
            .expect("request builds")
    };
    let cancellation_detail = app
        .clone()
        .oneshot(cancellation_detail_request(&auth_header))
        .await
        .unwrap();
    assert_eq!(cancellation_detail.status(), StatusCode::OK);
    assert_eq!(
        cancellation_detail.headers().get("cache-control").unwrap(),
        "no-store"
    );
    let requested = json_body(cancellation_detail).await;
    assert_eq!(requested["data"]["cancellation_revision"], 0);
    assert_eq!(requested["data"]["can_cancel"], true);
    assert!(requested["data"]["evidence"].is_null());
    let placement = requested["data"]["placement_revision"].as_i64().unwrap();

    let stale_placement = app
        .clone()
        .oneshot(cancel_request(None, 0, placement + 1))
        .await
        .unwrap();
    assert_eq!(stale_placement.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(stale_placement).await["error"]["code"],
        "discharge_placement_context_changed"
    );

    let reason = "Patient discharge plan changed";
    let cancel_discharge = app
        .clone()
        .oneshot(cancel_request(Some(reason), 0, placement))
        .await
        .expect("discharge cancel succeeds");
    assert_eq!(cancel_discharge.status(), StatusCode::OK);
    let cancel_discharge_body = json_body(cancel_discharge).await;
    assert_eq!(cancel_discharge_body["data"]["status"], "cancelled");
    assert!(cancel_discharge_body["data"].get("evidence").is_none());

    let duplicate_cancel = app
        .clone()
        .oneshot(cancel_request(
            Some(&format!(" {reason} ")),
            0,
            placement + 1,
        ))
        .await
        .unwrap();
    assert_eq!(duplicate_cancel.status(), StatusCode::OK);
    let conflicting_cancel = app
        .clone()
        .oneshot(cancel_request(Some("Replacement reason"), 0, placement))
        .await
        .unwrap();
    assert_eq!(conflicting_cancel.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(conflicting_cancel).await["error"]["code"],
        "discharge_cancellation_context_changed"
    );
    let exact_cancel = app
        .clone()
        .oneshot(cancellation_detail_request(&auth_header))
        .await
        .unwrap();
    assert_eq!(exact_cancel.status(), StatusCode::OK);
    let exact_cancel = json_body(exact_cancel).await;
    assert_eq!(exact_cancel["data"]["discharge_case_id"], discharge_id);
    assert_eq!(exact_cancel["data"]["admission_case_id"], admission_id);
    assert_eq!(exact_cancel["data"]["cancellation_revision"], 1);
    assert_eq!(exact_cancel["data"]["can_cancel"], false);
    assert_eq!(exact_cancel["data"]["evidence"]["reason"], reason);
    assert_eq!(
        exact_cancel["data"]["evidence"]["cancelled_by_user_id"],
        owner_id.to_string()
    );
    assert_eq!(
        exact_cancel["data"]["evidence"]["cancelled_by_current_user"],
        true
    );

    let admission_after_cancel = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admissions/{admission_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("active admission after discharge cancellation succeeds");
    assert_eq!(admission_after_cancel.status(), StatusCode::OK);
    let admission_after_cancel_body = json_body(admission_after_cancel).await;
    assert_eq!(
        admission_after_cancel_body["data"]["admission_status"],
        "admitted"
    );

    let discharge_response = app
        .clone()
        .oneshot(request_discharge_again())
        .await
        .expect("discharge recreate succeeds");
    assert_eq!(discharge_response.status(), StatusCode::OK);
    let discharge_body = json_body(discharge_response).await;
    assert_eq!(discharge_body["data"]["id"], discharge_id);
    assert_eq!(discharge_body["data"]["status"], "requested");
    assert_eq!(
        discharge_body["data"]["blockers"],
        discharge_detail_body["data"]["blockers"]
    );
    assert!(discharge_body["data"]
        .get("cancellation_revision")
        .is_none());
    let reopened = app
        .clone()
        .oneshot(cancellation_detail_request(&auth_header))
        .await
        .unwrap();
    assert_eq!(reopened.status(), StatusCode::OK);
    let reopened = json_body(reopened).await;
    assert_eq!(reopened["data"]["cancellation_revision"], 1);
    assert_eq!(reopened["data"]["can_cancel"], true);
    assert!(reopened["data"]["evidence"].is_null());

    let stale_finalize = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/discharges/{discharge_id}/complete?expected_cancellation_revision=0"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale_finalize.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(stale_finalize).await["error"]["code"],
        "discharge_cancellation_context_changed"
    );

    let stale_cancel = app
        .clone()
        .oneshot(cancel_request(Some(reason), 0, placement))
        .await
        .unwrap();
    assert_eq!(stale_cancel.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(stale_cancel).await["error"]["code"],
        "discharge_cancellation_context_changed"
    );
    let second_cancel = app
        .clone()
        .oneshot(cancel_request(None, 1, placement))
        .await
        .unwrap();
    assert_eq!(second_cancel.status(), StatusCode::OK);
    let second_evidence = app
        .clone()
        .oneshot(cancellation_detail_request(&auth_header))
        .await
        .unwrap();
    assert_eq!(second_evidence.status(), StatusCode::OK);
    let second_evidence = json_body(second_evidence).await;
    assert_eq!(second_evidence["data"]["cancellation_revision"], 2);
    assert!(second_evidence["data"]["evidence"]["reason"].is_null());
    assert_ne!(
        second_evidence["data"]["evidence"]["id"],
        exact_cancel["data"]["evidence"]["id"]
    );

    let pool = app.db_pool().await;
    let discharge_uuid = Uuid::parse_str(discharge_id).unwrap();
    let retained = sqlx::query_as::<_, (i64, Uuid, Option<String>)>(
        "SELECT revision, cancelled_by_user_id, reason FROM discharge_cancellation_events WHERE discharge_case_id = $1 ORDER BY revision",
    )
    .bind(discharge_uuid)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        retained,
        vec![(1, owner_id, Some(reason.to_owned())), (2, owner_id, None)]
    );
    assert!(sqlx::query(
        "UPDATE discharge_cancellation_events SET reason = 'changed' WHERE discharge_case_id = $1"
    )
    .bind(discharge_uuid)
    .execute(&pool)
    .await
    .is_err());

    let discharge_response = app
        .clone()
        .oneshot(request_discharge_again())
        .await
        .unwrap();
    assert_eq!(discharge_response.status(), StatusCode::OK);

    let complete_discharge = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/discharges/{discharge_id}/complete"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("discharge complete succeeds");
    assert_eq!(complete_discharge.status(), StatusCode::CONFLICT);
    let complete_discharge_body = json_body(complete_discharge).await;
    assert_eq!(
        complete_discharge_body["error"]["code"],
        "discharge_blockers_open"
    );

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied_cancellation_detail = app
        .clone()
        .oneshot(cancellation_detail_request(&format!(
            "Bearer {limited_token}"
        )))
        .await
        .unwrap();
    assert_eq!(denied_cancellation_detail.status(), StatusCode::FORBIDDEN);
    let denied_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/{ward_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward detail denial succeeds");
    assert_eq!(denied_detail.status(), StatusCode::FORBIDDEN);

    let bed_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/beds/{bed_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward bed detail denial succeeds");
    assert_eq!(bed_denied.status(), StatusCode::FORBIDDEN);

    let section_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/sections/{section_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward section detail denial succeeds");
    assert_eq!(section_denied.status(), StatusCode::FORBIDDEN);

    let admission_case_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admissions/cases/{admission_case_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("admission case detail denial succeeds");
    assert_eq!(admission_case_denied.status(), StatusCode::FORBIDDEN);

    let active_admission_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admissions/{admission_case_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("active admission detail denial succeeds");
    assert_eq!(active_admission_denied.status(), StatusCode::FORBIDDEN);

    let discharge_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/discharges/{discharge_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("discharge detail denial succeeds");
    assert_eq!(discharge_denied.status(), StatusCode::FORBIDDEN);

    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards/board?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward board denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    grant_test_permission(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        PermissionCode::PatientDemographicsView,
    )
    .await;
    grant_test_permission(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        PermissionCode::WardView,
    )
    .await;
    let (ward_view_only_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let analytics_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/analytics?ward_id={ward_id}&start_date=2026-06-01&end_date=2026-06-04"
                ))
                .header(AUTHORIZATION, format!("Bearer {ward_view_only_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward analytics denial succeeds");
    assert_eq!(analytics_denied.status(), StatusCode::FORBIDDEN);

    grant_test_feature(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        FeatureKey::Wards,
    )
    .await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        PatientDataVisibility::Demographics,
    )
    .await;
    let limited_practitioner_id = create_test_practitioner_for_user(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        "EMP-HMS-LIMITED-WARD",
        "MDC/LIMITED/WARD",
    )
    .await;
    let secondary_ward_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/wards")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "TEST-WARD-STAFF",
                        "name": "Staff Assignment Test Ward"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("secondary ward create succeeds");
    assert_eq!(secondary_ward_response.status(), StatusCode::OK);
    let secondary_ward_body = json_body(secondary_ward_response).await;
    let secondary_ward_id = secondary_ward_body["data"]["id"]
        .as_str()
        .expect("secondary ward id exists");
    let (assigned_scope_token, _, _) = login(app.clone(), "limited@hms.local").await;

    let unassigned_context = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards/my-board-context")
                .header(AUTHORIZATION, format!("Bearer {assigned_scope_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("unassigned ward board context succeeds");
    assert_eq!(unassigned_context.status(), StatusCode::OK);
    let unassigned_context_body = json_body(unassigned_context).await;
    assert!(unassigned_context_body["data"]["assigned_wards"]
        .as_array()
        .expect("assigned wards are listed")
        .is_empty());
    assert_eq!(unassigned_context_body["data"]["can_view_all_wards"], false);

    let all_wards_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards/board?limit=1")
                .header(AUTHORIZATION, format!("Bearer {assigned_scope_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("all-ward board denial succeeds");
    assert_eq!(all_wards_denied.status(), StatusCode::FORBIDDEN);

    let assignment_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/wards/staff-assignments")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "ward_id": ward_id,
                        "practitioner_id": limited_practitioner_id,
                        "role_code": "staff_nurse",
                        "is_primary": true
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("ward staff assignment create succeeds");
    let assignment_status = assignment_response.status();
    let assignment_body = json_body(assignment_response).await;
    assert_eq!(assignment_status, StatusCode::OK, "{assignment_body}");
    assert_eq!(assignment_body["data"]["ward_id"], ward_id.to_string());
    assert_eq!(assignment_body["data"]["is_primary"], true);
    let primary_assignment_id = assignment_body["data"]["id"]
        .as_str()
        .expect("primary assignment id exists");

    let invalid_primary_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/wards/staff-assignments")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "ward_id": Uuid::new_v4(),
                        "practitioner_id": limited_practitioner_id,
                        "role_code": "charge_nurse",
                        "is_primary": true
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("invalid primary assignment create returns");
    assert_eq!(invalid_primary_create.status(), StatusCode::NOT_FOUND);

    let primary_after_invalid_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/staff-assignments/{primary_assignment_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("primary assignment reload succeeds");
    assert_eq!(primary_after_invalid_create.status(), StatusCode::OK);
    let primary_after_invalid_create_body = json_body(primary_after_invalid_create).await;
    assert_eq!(
        primary_after_invalid_create_body["data"]["is_primary"],
        true
    );

    let secondary_assignment_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/wards/staff-assignments")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "ward_id": secondary_ward_id,
                        "practitioner_id": limited_practitioner_id,
                        "role_code": "staff_nurse",
                        "is_primary": false
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("secondary assignment create succeeds");
    assert_eq!(secondary_assignment_response.status(), StatusCode::OK);
    let secondary_assignment_body = json_body(secondary_assignment_response).await;
    let secondary_assignment_id = secondary_assignment_body["data"]["id"]
        .as_str()
        .expect("secondary assignment id exists");

    let invalid_primary_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!(
                    "/api/v2/wards/staff-assignments/{secondary_assignment_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "ward_id": Uuid::new_v4(),
                        "is_primary": true
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("invalid primary assignment update returns");
    assert_eq!(invalid_primary_update.status(), StatusCode::NOT_FOUND);

    let primary_after_invalid_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/wards/staff-assignments/{primary_assignment_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("primary assignment reload after invalid update succeeds");
    assert_eq!(primary_after_invalid_update.status(), StatusCode::OK);
    let primary_after_invalid_update_body = json_body(primary_after_invalid_update).await;
    assert_eq!(
        primary_after_invalid_update_body["data"]["is_primary"],
        true
    );

    let assigned_context = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards/my-board-context")
                .header(AUTHORIZATION, format!("Bearer {assigned_scope_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("assigned ward board context succeeds");
    assert_eq!(assigned_context.status(), StatusCode::OK);
    let assigned_context_body = json_body(assigned_context).await;
    assert_eq!(
        assigned_context_body["data"]["default_ward_id"],
        ward_id.to_string()
    );
    assert_eq!(
        assigned_context_body["data"]["assigned_wards"][0]["ward_id"],
        ward_id.to_string()
    );

    let assigned_board = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/wards/board?ward_id={ward_id}&limit=1"))
                .header(AUTHORIZATION, format!("Bearer {assigned_scope_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("assigned ward board succeeds");
    let assigned_board_status = assigned_board.status();
    let assigned_board_tag = assigned_board.headers()["etag"].clone();
    let assigned_board_body = json_body(assigned_board).await;
    assert_eq!(
        assigned_board_status,
        StatusCode::OK,
        "{assigned_board_body}"
    );
    assert_eq!(assigned_board_body["data"].as_array().unwrap().len(), 1);

    // Simulate another process removing just this assignment. The warm
    // board and its validator must not outlive the actor's ward access.
    hms_db::ward::deactivate_ward_staff_assignment(
        &pool,
        app.state().facility_id(),
        Uuid::parse_str(primary_assignment_id).unwrap(),
        owner_id,
    )
    .await
    .unwrap()
    .expect("assigned ward is removed");
    let revoked_board = app
        .clone()
        .oneshot(
            Request::get(format!("/api/v2/wards/board?ward_id={ward_id}&limit=1"))
                .header(AUTHORIZATION, format!("Bearer {assigned_scope_token}"))
                .header("if-none-match", assigned_board_tag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(revoked_board.status(), StatusCode::FORBIDDEN);
    assert!(!revoked_board.headers().contains_key("etag"));
    assert_eq!(
        json_body(revoked_board).await["error"]["code"],
        "ward_board_scope_denied"
    );
    let revoked_search = fixture_json_post(
        &app,
        Some(&assigned_scope_token),
        "/api/v2/wards/board/search",
        json!({"search": "ward", "ward_id": ward_id}),
    )
    .await;
    assert_eq!(revoked_search.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        json_body(revoked_search).await["error"]["code"],
        "ward_board_scope_denied"
    );

    grant_test_permission(
        &app,
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        PermissionCode::WardBoardViewAll,
    )
    .await;
    let (all_board_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let all_board_allowed = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards/board?limit=1")
                .header(AUTHORIZATION, format!("Bearer {all_board_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("all-ward board succeeds with broad permission");
    assert_eq!(all_board_allowed.status(), StatusCode::OK);
}

#[tokio::test]
async fn ward_list_records_stable_query_metrics_without_phi_labels() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards?limit=1&search=Ama%20Mensah")
                .header(AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward list succeeds");
    assert_eq!(response.status(), StatusCode::OK);

    let metrics = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/metrics")
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("metrics request succeeds");
    assert_eq!(metrics.status(), StatusCode::OK);
    let bytes = to_bytes(metrics.into_body(), usize::MAX)
        .await
        .expect("metrics body reads");
    let body = String::from_utf8(bytes.to_vec()).expect("metrics body is utf-8");

    assert!(body.contains("query=\"ward.admin.wards.list\""));
    assert!(body.contains("route=\"/api/v2/wards\""));
    assert!(!body.contains("Ama"));
    assert!(!body.contains("Mensah"));
}
