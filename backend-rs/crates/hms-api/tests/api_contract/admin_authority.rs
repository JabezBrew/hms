use super::*;

#[tokio::test]
async fn audit_statistics_count_current_facility_events_and_distinct_active_users() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let (owner, _, _) = login(app.clone(), "owner@hms.local").await;
    let _second_owner_session = login(app.clone(), "owner@hms.local").await;
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let pool = app.db_pool().await;
    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("fixture facility exists");
    let foreign_facility = Uuid::new_v4();

    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         VALUES ($1, 'AUDIT-STATS-OTHER', 'Synthetic audit facility', 'hospital')",
    )
    .bind(foreign_facility)
    .execute(&pool)
    .await
    .expect("foreign facility inserts");

    sqlx::query("DELETE FROM audit_events")
        .execute(&pool)
        .await
        .expect("fixture begins with an empty audit log");
    let anchor: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT statement_timestamp() - interval '1 second'")
            .fetch_one(&pool)
            .await
            .expect("read fixture time");
    sqlx::query(
        "INSERT INTO audit_events (id, facility_id, event_type, resource_type, occurred_at)
         SELECT gen_random_uuid(), scope, 'audit.fixture.created', 'audit_fixture', recorded_at
         FROM (
             SELECT $1::uuid AS scope, $3::timestamptz AS recorded_at FROM generate_series(1, 105)
             UNION ALL SELECT $1, $3 - interval '6 days'
             UNION ALL SELECT $1, $3 - interval '8 days'
             UNION ALL SELECT $1, $3 + interval '1 day'
             UNION ALL SELECT $2, $3
             UNION ALL SELECT NULL, $3
         ) AS fixtures",
    )
    .bind(facility_id)
    .bind(foreign_facility)
    .bind(anchor)
    .execute(&pool)
    .await
    .expect("local, foreign, unscoped and out-of-window audit events insert");

    sqlx::query(
        "WITH accounts AS (
             INSERT INTO users (id, facility_id, email, display_name, password_hash, is_active)
             SELECT gen_random_uuid(), CASE WHEN fixture = 'foreign' THEN $2 ELSE $1 END,
                    fixture || '@synthetic.hms.local', fixture, 'placeholder', fixture <> 'inactive'
             FROM (VALUES ('foreign'), ('inactive'), ('expired'), ('idle'),
                          ('absolute'), ('revoked'), ('session_version'), ('permission_version'),
                          ('foreign_session')) AS fixtures(fixture)
             RETURNING id, facility_id, display_name
         ), sessions AS (
             SELECT accounts.*, gen_random_uuid() AS session_id FROM accounts
         )
         INSERT INTO refresh_sessions (
             token_hash, session_id, session_family_id, user_id, facility_id, session_version,
             permission_version_at_issue, csrf_token_hash, expires_at, revoked_at,
             session_started_at, idle_expires_at, absolute_expires_at
         )
         SELECT session_id::text, session_id, session_id, id,
                CASE WHEN display_name = 'foreign_session' THEN $2 ELSE facility_id END,
                CASE WHEN display_name = 'session_version' THEN 2 ELSE 1 END,
                CASE WHEN display_name = 'permission_version' THEN 2 ELSE 1 END, 'fixture-csrf',
                CASE WHEN display_name = 'expired' THEN now() - interval '1 minute'
                     ELSE now() + interval '1 hour' END,
                CASE WHEN display_name = 'revoked' THEN now() ELSE NULL END,
                now() - interval '2 hours',
                CASE WHEN display_name IN ('idle', 'absolute') THEN now() - interval '1 minute'
                     ELSE now() + interval '1 hour' END,
                CASE WHEN display_name = 'absolute' THEN now() - interval '1 minute'
                     ELSE now() + interval '2 hours' END
         FROM sessions",
    )
    .bind(facility_id)
    .bind(foreign_facility)
    .execute(&pool)
    .await
    .expect("ineligible sessions insert");

    let request = |token: Option<&str>| {
        let mut builder = Request::builder().uri("/api/v2/admin/audit-events/stats");
        if let Some(token) = token {
            builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        builder
            .body(Body::empty())
            .expect("statistics request builds")
    };
    for (token, status) in [
        (None, StatusCode::UNAUTHORIZED),
        (Some(limited.as_str()), StatusCode::FORBIDDEN),
    ] {
        let response = app.clone().oneshot(request(token)).await.unwrap();
        assert_eq!(response.status(), status);
    }
    let response = app.clone().oneshot(request(Some(&owner))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    assert_eq!(
        body["data"].as_object().expect("statistics fields").len(),
        5
    );
    let statistics: hms_domain::admin::AuditEventStatistics =
        serde_json::from_value(body["data"].clone()).expect("minimal statistics response");
    assert!(statistics.as_of > anchor);
    assert_eq!(statistics.total_logs, 107);
    assert_eq!(statistics.logs_last_7_days, 106);
    let expected_today = if statistics.as_of.date_naive() == anchor.date_naive() {
        105
    } else {
        0
    };
    assert_eq!(statistics.logs_today_utc, expected_today);
    assert_eq!(statistics.active_users, 2);

    let mut blocker = pool.begin().await.expect("begin blocked-report fixture");
    sqlx::query("LOCK TABLE audit_events IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .expect("hold the audit source across its report deadline");
    let unavailable = app.clone().oneshot(request(Some(&owner))).await.unwrap();
    blocker.rollback().await.expect("release audit source");
    assert_eq!(unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        json_body(unavailable).await["error"]["code"],
        "audit_statistics_unavailable"
    );
}

#[tokio::test]
async fn admin_authority_workflows_are_permission_scoped_and_audited() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let (owner_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let limited_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);

    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/admin/org-units?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("admin denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    let units = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/admin/org-units?limit=5")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("org units list succeeds");
    assert_eq!(units.status(), StatusCode::OK);
    let units_body = json_body(units).await;
    assert!(
        units_body["data"]
            .as_array()
            .expect("units are array")
            .len()
            <= 5
    );
    assert!(units_body["page"]["limit"].as_u64().unwrap() <= 5);

    let facility_units = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/admin/org-units?unit_type=facility&is_active=true&limit=10")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("facility org units list succeeds");
    assert_eq!(facility_units.status(), StatusCode::OK);
    let facility_units_body = json_body(facility_units).await;
    let facility_units_data = facility_units_body["data"]
        .as_array()
        .expect("facility units are array");
    assert!(!facility_units_data.is_empty());
    assert!(facility_units_data.iter().all(|unit| {
        unit["unit_type"] == "facility" && unit["is_active"].as_bool() == Some(true)
    }));

    let org_unit = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/org-units")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id": Uuid::new_v4(),
                        "code": "LAB_ADMIN",
                        "name": "Laboratory Administration",
                        "unit_type": "department",
                        "parent_unit_id": null
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("org unit create succeeds");
    assert_eq!(org_unit.status(), StatusCode::OK);
    let org_unit_body = json_body(org_unit).await;
    let org_unit_id = org_unit_body["data"]["unit"]["id"]
        .as_str()
        .expect("org unit id");

    let org_unit_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admin/org-units/{org_unit_id}"))
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("org unit detail succeeds");
    assert_eq!(org_unit_detail.status(), StatusCode::OK);
    let org_unit_detail_body = json_body(org_unit_detail).await;
    assert_eq!(org_unit_detail_body["data"]["id"], org_unit_id);

    let child_org_unit = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/org-units")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id": Uuid::new_v4(),
                        "code": "LAB_ADMIN_CHILD",
                        "name": "Laboratory Administration Child",
                        "unit_type": "service",
                        "parent_unit_id": org_unit_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("child org unit create succeeds");
    assert_eq!(child_org_unit.status(), StatusCode::OK);
    let child_org_unit_body = json_body(child_org_unit).await;
    let child_org_unit_id = child_org_unit_body["data"]["unit"]["id"]
        .as_str()
        .expect("child org unit id");

    let grandchild_org_unit = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/org-units")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id": Uuid::new_v4(),
                        "code": "LAB_ADMIN_GRANDCHILD",
                        "name": "Laboratory Administration Grandchild",
                        "unit_type": "ward",
                        "parent_unit_id": child_org_unit_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("grandchild org unit create succeeds");
    assert_eq!(grandchild_org_unit.status(), StatusCode::OK);
    let grandchild_org_unit_body = json_body(grandchild_org_unit).await;
    let grandchild_org_unit_id = grandchild_org_unit_body["data"]["unit"]["id"]
        .as_str()
        .expect("grandchild org unit id");

    let org_unit_children = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/admin/org-units/{org_unit_id}/children?limit=5"
                ))
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("org unit children succeeds");
    assert_eq!(org_unit_children.status(), StatusCode::OK);
    let org_unit_children_body = json_body(org_unit_children).await;
    assert!(org_unit_children_body["data"]
        .as_array()
        .expect("org unit children are an array")
        .iter()
        .any(|child| child["id"] == child_org_unit_id));

    let org_unit_ancestors = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/admin/org-units/{grandchild_org_unit_id}/ancestors?limit=5"
                ))
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("org unit ancestors succeeds");
    assert_eq!(org_unit_ancestors.status(), StatusCode::OK);
    let org_unit_ancestors_body = json_body(org_unit_ancestors).await;
    let ancestor_ids: Vec<&str> = org_unit_ancestors_body["data"]
        .as_array()
        .expect("org unit ancestors are an array")
        .iter()
        .map(|ancestor| ancestor["id"].as_str().expect("ancestor id"))
        .collect();
    assert_eq!(ancestor_ids, vec![org_unit_id, child_org_unit_id]);

    let org_unit_descendants = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/admin/org-units/{org_unit_id}/descendants?limit=5"
                ))
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("org unit descendants succeeds");
    assert_eq!(org_unit_descendants.status(), StatusCode::OK);
    let org_unit_descendants_body = json_body(org_unit_descendants).await;
    let descendant_ids: Vec<&str> = org_unit_descendants_body["data"]
        .as_array()
        .expect("org unit descendants are an array")
        .iter()
        .map(|descendant| descendant["id"].as_str().expect("descendant id"))
        .collect();
    assert_eq!(
        descendant_ids,
        vec![child_org_unit_id, grandchild_org_unit_id]
    );

    let org_unit_detail_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admin/org-units/{org_unit_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("org unit detail denial succeeds");
    assert_eq!(org_unit_detail_denied.status(), StatusCode::FORBIDDEN);

    let template = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/position-templates")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("x-request-id", "admin-position-template-audit-test")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "LAB_MANAGER",
                        "title": "Laboratory Manager",
                        "description": "Manages laboratory workflow authority.",
                        "permission_codes": ["laboratory.order.manage", "laboratory.result.verify"]
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("position template create succeeds");
    assert_eq!(template.status(), StatusCode::OK);
    let template_body = json_body(template).await;
    let template_id = template_body["data"]["id"].as_str().expect("template id");

    let position = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/positions")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("x-request-id", "admin-position-audit-test")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "LAB_MANAGER_01",
                        "title": "Laboratory Manager",
                        "org_unit_id": org_unit_id,
                        "template_id": template_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("position create succeeds");
    assert_eq!(position.status(), StatusCode::OK);
    let position_body = json_body(position).await;
    let position_id = position_body["data"]["id"].as_str().expect("position id");

    let appointment = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/authority-appointments")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "position_id": position_id,
                        "user_id": limited_id,
                        "appointment_type": "acting",
                        "starts_at": null,
                        "ends_at": null
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("authority appointment create succeeds");
    assert_eq!(appointment.status(), StatusCode::OK);

    let unsupported_ops_assignment = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/permission-assignments")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "grantee_user_id": limited_id,
                        "permission_code": "system.ops.view",
                        "scope_type": "facility",
                        "scope_id": null,
                        "starts_at": null,
                        "ends_at": null,
                        "reason_code": "ops_dashboard_platform_boundary_test"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("unsupported ops permission assignment request succeeds");
    let unsupported_ops_status = unsupported_ops_assignment.status();
    let unsupported_ops_body = json_body(unsupported_ops_assignment).await;
    assert_eq!(
        unsupported_ops_status,
        StatusCode::BAD_REQUEST,
        "{unsupported_ops_body}"
    );
    assert_eq!(
        unsupported_ops_body["error"]["code"],
        "unsupported_permission"
    );

    let assignment = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/permission-assignments")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "grantee_user_id": limited_id,
                        "permission_code": "dashboard.view",
                        "scope_type": "facility",
                        "scope_id": null,
                        "starts_at": null,
                        "ends_at": null,
                        "reason_code": "baseline_test"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("permission assignment create succeeds");
    assert_eq!(assignment.status(), StatusCode::OK);

    let committee = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/committees")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "code": "LAB_QA",
                        "name": "Laboratory Quality Committee",
                        "mandate": "Reviews laboratory quality incidents and corrective actions."
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("committee create succeeds");
    assert_eq!(committee.status(), StatusCode::OK);

    let delegation = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admin/delegations")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "delegator_user_id": limited_id,
                        "delegate_user_id": limited_id,
                        "permission_code": "patient.demographics.view",
                        "starts_at": null,
                        "ends_at": null,
                        "reason": "Duty cover"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("delegation create succeeds");
    assert_eq!(delegation.status(), StatusCode::OK);

    let audit_events = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/admin/audit-events?limit=20")
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("audit list succeeds");
    assert_eq!(audit_events.status(), StatusCode::OK);
    let audit_body = json_body(audit_events).await;
    let event_types: Vec<_> = audit_body["data"]
        .as_array()
        .expect("audit events are array")
        .iter()
        .filter_map(|event| event["event_type"].as_str())
        .collect();
    assert!(event_types.contains(&"admin.position_template.created"));
    assert!(event_types.contains(&"admin.position.created"));
    assert!(event_types.contains(&"admin.permission_assignment.created"));
    assert!(event_types.contains(&"admin.delegation.created"));
    let delegation_event = audit_body["data"]
        .as_array()
        .expect("audit events are array")
        .iter()
        .find(|event| event["event_type"] == "admin.delegation.created")
        .expect("delegation audit event exists");
    assert_eq!(delegation_event["actor_user_id"], owner_id.to_string());

    let filtered_audit_events = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/admin/audit-events?limit=10&search=delegation&category=ADMIN&action=CREATE&user_id={owner_id}&resource_type=delegation"))
                .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("filtered audit list succeeds");
    assert_eq!(filtered_audit_events.status(), StatusCode::OK);
    let filtered_audit_body = json_body(filtered_audit_events).await;
    let filtered_event_types: Vec<_> = filtered_audit_body["data"]
        .as_array()
        .expect("filtered audit events are array")
        .iter()
        .filter_map(|event| event["event_type"].as_str())
        .collect();
    assert_eq!(filtered_event_types, vec!["admin.delegation.created"]);

    for (method, path, payload, code) in [
        (
            Method::GET,
            "/api/v2/admin/audit-events?category=unknown",
            None,
            "invalid_audit_filter",
        ),
        (
            Method::POST,
            "/api/v2/admin/audit-events/search",
            Some(json!({"action": "unknown"})),
            "invalid_audit_filter",
        ),
        (
            Method::POST,
            "/api/v2/admin/audit-events/search",
            Some(json!({"resource_type": " "})),
            "invalid_audit_filter",
        ),
        (
            Method::GET,
            "/api/v2/admin/audit-events?start_date=2026-12-12&end_date=2026-12-10",
            None,
            "invalid_audit_date_range",
        ),
        (
            Method::POST,
            "/api/v2/admin/audit-events/search",
            Some(json!({"end_date": chrono::NaiveDate::MAX})),
            "invalid_audit_date_range",
        ),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header(AUTHORIZATION, format!("Bearer {owner_token}"))
                    .header("content-type", "application/json")
                    .body(payload.map_or_else(Body::empty, |json| Body::from(json.to_string())))
                    .expect("audit query request builds"),
            )
            .await
            .expect("invalid audit query is rejected");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = json_body(response).await;
        assert_eq!(body["error"]["code"], code);
        assert!(body.get("data").is_none());
    }

    // Authority changes retire the old token. Test authorization with a current session.
    let (current_limited_token, _, _) = login(app.clone(), "limited@hms.local").await;

    for (token, user_id, resource_type, status, count) in [
        (&owner_token, owner_id, "delegation", StatusCode::OK, 1),
        (&owner_token, limited_id, "delegation", StatusCode::OK, 0),
        (&owner_token, owner_id, "deleg", StatusCode::OK, 0),
        (
            &current_limited_token,
            owner_id,
            "delegation",
            StatusCode::FORBIDDEN,
            0,
        ),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v2/admin/audit-events/search")
                    .header(AUTHORIZATION, format!("Bearer {token}"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "limit": 10,
                            "search": "delegation",
                            "user_id": user_id,
                            "resource_type": resource_type
                        })
                        .to_string(),
                    ))
                    .expect("request builds"),
            )
            .await
            .expect("audit search succeeds");
        assert_eq!(response.status(), status);
        if status == StatusCode::OK {
            let body = json_body(response).await;
            assert_eq!(
                body["data"].as_array().expect("search results").len(),
                count
            );
        }
    }
}
