use crate::support::*;

const ROSTERS: &str = "/api/v2/admin/department-rosters";

#[tokio::test]
async fn department_roster_publishes_only_reviewed_drafts_and_scopes_duty_reads() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let viewer_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let department = Uuid::new_v4();
    let other = Uuid::new_v4();

    sqlx::query(
        "INSERT INTO organization_units (id, facility_id, code, name, unit_type)
         VALUES ($1, $3, 'ROSTER-PRIMARY', 'Synthetic roster department', 'department'),
                ($2, $3, 'ROSTER-SECOND', 'Synthetic other department', 'department')",
    )
    .bind(department)
    .bind(other)
    .bind(facility)
    .execute(&pool)
    .await
    .unwrap();
    grant_test_feature(&app, viewer_id, FeatureKey::DepartmentRosters).await;
    grant_test_feature(&app, owner_id, FeatureKey::DepartmentRosters).await;
    grant_test_permission(&app, owner_id, PermissionCode::RosterManage).await;
    sqlx::query(
        "INSERT INTO permission_assignments
            (id, facility_id, grantee_user_id, permission_code,
             scope_type, scope_id, granted_by_user_id, status)
         VALUES ($1, $2, $3, 'roster.view', 'organization_unit', $4, $5, 'active')",
    )
    .bind(Uuid::new_v4())
    .bind(facility)
    .bind(viewer_id)
    .bind(department)
    .bind(owner_id)
    .execute(&pool)
    .await
    .unwrap();
    let practitioner =
        create_test_practitioner_for_user(&app, owner_id, "ROSTER-CLINICIAN", "ROSTER-LICENSE")
            .await;
    let replacement = create_test_practitioner_for_user(
        &app,
        viewer_id,
        "ROSTER-REPLACEMENT",
        "ROSTER-REPLACEMENT-LICENSE",
    )
    .await;

    let manager = Actor::login(&app, "owner@hms.local").await;
    let viewer = Actor::login(&app, "limited@hms.local").await;
    let directory = assert_json_status(
        api_get(app.clone(), &viewer, format!("{ROSTERS}/units?limit=1")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(directory["data"].as_array().unwrap().len(), 1);
    assert_eq!(directory["data"][0]["id"], department.to_string());
    assert_eq!(directory["data"][0]["can_manage"], false);
    assert_eq!(directory["page"]["has_next"], false);

    let shift = assert_json_status(
        api_post_json(app.clone(), &manager, format!("{ROSTERS}/{department}/duty-types"), json!({
            "client_request_id": Uuid::new_v4(), "code": "ON-CALL", "name": "On call", "category": "on_call"
        })).await,
        StatusCode::OK,
    ).await;
    let draft = assert_json_status(
        api_post_json(app.clone(), &manager, format!("{ROSTERS}/{department}/entries"), json!({
            "client_request_id": Uuid::new_v4(), "duty_type_id": shift["data"]["result"]["duty_type"]["id"],
            "practitioner_id": practitioner, "starts_at": "2037-01-01T20:00:00Z", "ends_at": "2037-01-02T08:00:00Z"
        })).await,
        StatusCode::OK,
    ).await;
    let entry = &draft["data"]["result"]["entry"];
    assert_eq!(entry["status"], "draft");
    let entry_id = entry["id"].as_str().unwrap();
    let detail_url = format!("{ROSTERS}/{department}/entries/{entry_id}");
    let on_duty_url = format!("{ROSTERS}/{department}/on-duty?at=2037-01-01T20:00:00Z");
    let draft_detail = api_get(app.clone(), &viewer, &detail_url).await;
    assert_eq!(draft_detail.status(), StatusCode::NOT_FOUND);
    let before = assert_json_status(
        api_get(app.clone(), &viewer, &on_duty_url).await,
        StatusCode::OK,
    )
    .await;
    assert!(before["data"].as_array().unwrap().is_empty());

    let publish_url = format!("{ROSTERS}/{department}/publish");
    let stale = api_post_json(
        app.clone(),
        &manager,
        &publish_url,
        json!({
            "client_request_id": Uuid::new_v4(),
            "entries": [{ "id": entry_id, "version": entry["version"].as_i64().unwrap() + 1 }]
        }),
    )
    .await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);

    let request_id = Uuid::new_v4();
    let publication = json!({
        "client_request_id": request_id,
        "entries": [{ "id": entry_id, "version": entry["version"] }]
    });
    let result = assert_json_status(
        api_post_json(app.clone(), &manager, &publish_url, publication).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        result["data"]["result"]["entries"][0]["status"],
        "published"
    );
    let receipt = assert_json_status(
        api_get(
            app.clone(),
            &manager,
            format!("{ROSTERS}/{department}/commands/{request_id}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(receipt["data"], result["data"]);

    let during = assert_json_status(
        api_get(app.clone(), &viewer, &on_duty_url).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(during["data"][0]["id"], entry_id);

    let override_result = assert_json_status(
        api_post_json(
            app.clone(),
            &manager,
            format!("{detail_url}/override"),
            json!({
                "client_request_id": Uuid::new_v4(),
                "expected_version": during["data"][0]["version"],
                "practitioner_id": replacement,
                "reason": "Reviewed relief coverage"
            }),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        override_result["data"]["result"]["entry"]["practitioner_id"],
        replacement.to_string()
    );
    let after_override = assert_json_status(
        api_get(app.clone(), &viewer, &on_duty_url).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        after_override["data"][0]["practitioner_id"],
        replacement.to_string()
    );
    let original = assert_json_status(
        api_get(
            app.clone(),
            &manager,
            format!("{ROSTERS}/{department}/commands/{request_id}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(original["data"], result["data"]);

    let ended = assert_json_status(
        api_get(
            app.clone(),
            &viewer,
            format!("{ROSTERS}/{department}/on-duty?at=2037-01-02T08:00:00Z"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert!(ended["data"].as_array().unwrap().is_empty());

    let sibling = api_get(
        app,
        &viewer,
        format!("{ROSTERS}/{other}/on-duty?at=2037-01-01T20:00:00Z"),
    )
    .await;
    assert_eq!(sibling.status(), StatusCode::FORBIDDEN);
}
