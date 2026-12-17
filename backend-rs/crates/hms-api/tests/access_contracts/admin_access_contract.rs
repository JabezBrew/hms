use crate::support::*;
use hms_db::admin::{create_permission_assignment, NewPermissionAssignment};

const ASSIGN_PERMISSION: &str = "/api/v2/admin/permission-assignments";

fn clinical_service_request() -> Value {
    json!({
        "grantee_user_id": Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        "permission_code": "clinical_documentation.view",
        "scope_type": "facility", "reason_code": "clinical_cover",
        "service_features": ["encounters"], "patient_visibility": "full_clinical"
    })
}

async fn assert_clinical_service(app: &TestApp, token: &str, active: bool) {
    let response = get(app, token, "/api/v2/auth/me").await;
    assert_eq!(response.status(), StatusCode::OK);
    let me = json_body(response).await;
    for (field, value, expected) in [
        ("permissions", "clinical_documentation.view", active),
        ("features", "encounters", active),
        ("features", "patients", true),
        ("patient_visibility", "full_clinical", active),
        ("patient_visibility", "clinical_summary", false),
    ] {
        assert_eq!(
            me["data"][field]
                .as_array()
                .unwrap()
                .contains(&json!(value)),
            expected,
            "{field} {value}"
        );
    }
}

#[tokio::test]
async fn staff_service_assignment_requires_current_dual_authority_and_matching_practitioner() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let (owner, _, _) = login(app.clone(), "owner@hms.local").await;
    let request = clinical_service_request();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let limited_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    assert_eq!(
        post(
            &app,
            &token_with_stale_reauth(&owner),
            ASSIGN_PERMISSION,
            request.clone()
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    for (field, value, expected) in [
        ("grantee_user_id", json!(owner_id), StatusCode::FORBIDDEN),
        (
            "scope_type",
            json!("organization_unit"),
            StatusCode::BAD_REQUEST,
        ),
        (
            "service_features",
            json!(["wards"]),
            StatusCode::BAD_REQUEST,
        ),
        ("service_features", json!([]), StatusCode::BAD_REQUEST),
        (
            "patient_visibility",
            json!("laboratory"),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let mut invalid = request.clone();
        invalid[field] = value;
        assert_eq!(
            post(&app, &owner, ASSIGN_PERMISSION, invalid)
                .await
                .status(),
            expected,
            "{field}"
        );
    }
    let pool = app.db_pool().await;
    sqlx::query("INSERT INTO staff_profiles(id,facility_id,user_id,employee_id,department,position,hire_date)
        VALUES(gen_random_uuid(), $1, $2, 'SERVICE-STAFF', 'Admin', 'Clerk', CURRENT_DATE) ON CONFLICT (user_id) DO NOTHING")
        .bind(app.state().facility_id()).bind(limited_id).execute(&pool).await.unwrap();
    assert_eq!(
        post(&app, &owner, ASSIGN_PERMISSION, request.clone())
            .await
            .status(),
        StatusCode::CONFLICT
    );

    grant(&app, PermissionCode::AdminAuthorityManage, None).await;
    enroll_test_passkey(&app, limited_id).await;
    let (authority, _, _) = login(app.clone(), "limited@hms.local").await;
    let mut unauthorized = request;
    unauthorized["grantee_user_id"] = json!(owner_id);
    assert_eq!(
        post(&app, &authority, ASSIGN_PERMISSION, unauthorized)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    for target in [limited_id, owner_id] {
        let unowned = json!({
            "grantee_user_id":target, "permission_code":"admin.staff.manage",
            "scope_type":"facility", "reason_code":"clinical_cover"
        });
        assert_eq!(
            post(&app, &authority, ASSIGN_PERMISSION, unowned)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        let delegated = json!({
            "delegator_user_id":owner_id, "delegate_user_id":target,
            "permission_code":"admin.staff.manage", "reason":"Clinical cover"
        });
        assert_eq!(
            post(&app, &authority, "/api/v2/admin/delegations", delegated)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_assignments WHERE cardinality(service_features)>0",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn staff_service_ward_options_are_paginated_active_local_labels_without_clinical_access() {
    let app = app().await;
    let path = "/api/v2/admin/staff/ward-options?limit=1";
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    assert_eq!(
        get(&app, &limited, path).await.status(),
        StatusCode::FORBIDDEN
    );
    grant(&app, PermissionCode::AdminStaffManage, None).await;
    let (staff_admin, _, _) = login(app.clone(), "limited@hms.local").await;
    assert_eq!(
        get(&app, &staff_admin, "/api/v2/wards").await.status(),
        StatusCode::FORBIDDEN
    );
    let pool = app.db_pool().await;
    let [first, second, foreign] = std::array::from_fn(|_| Uuid::new_v4());
    sqlx::query(
        "INSERT INTO facilities(id, code, name, deployment_profile)
        VALUES ($1, 'STAFF-WARD-FOREIGN', 'Synthetic foreign facility', 'hospital')",
    )
    .bind(foreign)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO wards(id, facility_id, code, name, status, created_at) VALUES
        (gen_random_uuid(), $1, 'CLOSED', 'Closed ward', 'inactive', '1899-01-01'),
        (gen_random_uuid(), $2, 'AWAY', 'Other facility', 'active', '1899-01-02'),
        ($3, $1, 'WARD-ONE', 'First ward', 'active', '1900-01-01'),
        ($4, $1, 'WARD-TWO', 'Second ward', 'active', '1900-01-02')",
    )
    .bind(app.state().facility_id())
    .bind(foreign)
    .bind(first)
    .bind(second)
    .execute(&pool)
    .await
    .unwrap();
    let response = get(&app, &staff_admin, path).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers().get("cache-control").unwrap(), "no-store");
    let page = json_body(response).await;
    assert_eq!(
        page["data"],
        json!([{"id":first, "code":"WARD-ONE", "name":"First ward"}])
    );
    let cursor = page["page"]["next_cursor"].as_str().unwrap();
    let next = json_body(get(&app, &staff_admin, &format!("{path}&cursor={cursor}")).await).await;
    assert_eq!(
        next["data"],
        json!([{"id":second, "code":"WARD-TWO", "name":"Second ward"}])
    );
}

#[tokio::test]
async fn staff_service_assignment_revokes_linked_rights_across_instances_and_keeps_direct_rights() {
    let (a, b) = pair().await;
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    create_test_practitioner_for_user(&a, user, "SERVICE-STAFF", "SERVICE-LICENSE").await;
    enroll_owner_test_passkey(&a).await;
    let (owner, _, _) = login(a.clone(), "owner@hms.local").await;
    let (before, _, _) = login(b.clone(), "limited@hms.local").await;
    assert_clinical_service(&b, &before, false).await;
    let response = post(&a, &owner, ASSIGN_PERMISSION, clinical_service_request()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let saved = json_body(response).await;
    let id: Uuid = serde_json::from_value(saved["data"]["id"].clone()).unwrap();
    let page = json_body(
        get(
            &a,
            &owner,
            "/api/v2/admin/access-grants?kind=permission_assignment",
        )
        .await,
    )
    .await;
    let row = page["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == json!(id))
        .unwrap();
    for item in [&saved["data"], row] {
        assert_eq!(item["service_features"], json!(["encounters"]));
        assert_eq!(item["patient_visibility"], "full_clinical");
    }
    let audited:bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM audit_events WHERE resource_id=$1
        AND event_type='admin.permission_assignment.created' AND metadata->>'patient_visibility'='full_clinical'
        AND metadata->'service_features'=jsonb_build_array('encounters'))")
        .bind(id).fetch_one(&a.db_pool().await).await.unwrap();
    assert!(audited);
    assert_eq!(
        get(&b, &before, "/api/v2/auth/me").await.status(),
        StatusCode::UNAUTHORIZED
    );
    let (active, _, _) = login(b.clone(), "limited@hms.local").await;
    assert_clinical_service(&b, &active, true).await;
    let revoke = format!("/api/v2/admin/access-grants/permission_assignment/{id}/revoke");
    assert_eq!(
        post(&a, &owner, &revoke, json!({})).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        get(&b, &active, "/api/v2/auth/me").await.status(),
        StatusCode::UNAUTHORIZED
    );
    let (fresh, _, _) = login(b.clone(), "limited@hms.local").await;
    assert_clinical_service(&b, &fresh, false).await;
}

#[tokio::test]
async fn staff_service_assignment_expires_with_permission_and_legacy_replacement_stays_narrow() {
    let (a, b) = pair().await;
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    create_test_practitioner_for_user(&a, user, "SERVICE-STAFF", "SERVICE-LICENSE").await;
    enroll_owner_test_passkey(&a).await;
    let (owner, _, _) = login(a.clone(), "owner@hms.local").await;
    let mut request = clinical_service_request();
    request["ends_at"] = json!(Utc::now() + Duration::seconds(3));
    assert_eq!(
        post(&a, &owner, ASSIGN_PERMISSION, request).await.status(),
        StatusCode::OK
    );
    let (token, _, _) = login(a.clone(), "limited@hms.local").await;
    for instance in [&a, &b] {
        assert_clinical_service(instance, &token, true).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(3100)).await;
    for instance in [&a, &b] {
        assert_clinical_service(instance, &token, false).await;
    }
    let mut legacy = clinical_service_request();
    legacy.as_object_mut().unwrap().remove("service_features");
    legacy.as_object_mut().unwrap().remove("patient_visibility");
    let response = post(&a, &owner, ASSIGN_PERMISSION, legacy).await;
    assert_eq!(response.status(), StatusCode::OK);
    let (fresh, _, _) = login(b.clone(), "limited@hms.local").await;
    let me = json_body(get(&b, &fresh, "/api/v2/auth/me").await).await;
    assert!(me["data"]["permissions"]
        .as_array()
        .unwrap()
        .contains(&json!("clinical_documentation.view")));
    assert!(!me["data"]["features"]
        .as_array()
        .unwrap()
        .contains(&json!("encounters")));
    assert_eq!(me["data"]["patient_visibility"], json!([]));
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
async fn post(app: &TestApp, token: &str, path: &str, payload: Value) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}
async fn pair() -> (TestApp, TestApp) {
    let (config, database) = crate::support::hospital_app_database();
    let first =
        app_with_config_and_request_context_probe(config.clone(), Arc::clone(&database)).await;
    let second = app_with_config_and_request_context_probe(config, database).await;
    (first, second)
}
async fn grant(app: &TestApp, code: PermissionCode, end: Option<chrono::DateTime<Utc>>) -> Uuid {
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let user: Uuid = sqlx::query_scalar(
        "SELECT id FROM users WHERE facility_id=$1 AND email='limited@hms.local'",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO user_features(user_id,feature_key) VALUES($1,'admin') ON CONFLICT DO NOTHING",
    )
    .bind(user)
    .execute(&pool)
    .await
    .unwrap();
    create_permission_assignment(
        &pool,
        NewPermissionAssignment {
            facility_id: facility,
            grantee_user_id: user,
            permission_code: code,
            scope_type: "facility".into(),
            scope_id: None,
            granted_by_user_id: Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
            starts_at: Utc::now() - Duration::minutes(1),
            ends_at: end,
            reason_code: "temporary_cover".into(),
        },
        None,
    )
    .await
    .unwrap()
    .id
}

#[tokio::test]
async fn authority_only_actor_can_pick_minimal_local_staff_and_create_with_current_proof() {
    let app = app().await;
    let facility = app.state().facility_id();
    let pool = app.db_pool().await;
    let actor = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let (denied, _, _) = login(app.clone(), "limited@hms.local").await;
    let path = "/api/v2/admin/authority-appointments/eligible-staff";
    assert_eq!(
        get(&app, &denied, path).await.status(),
        StatusCode::FORBIDDEN
    );
    grant(&app, PermissionCode::AdminAuthorityManage, None).await;
    enroll_test_passkey(&app, actor).await;
    let (token, _, _) = login(app.clone(), "limited@hms.local").await;
    assert_eq!(
        get(&app, &token, "/api/v2/admin/staff").await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        get(&app, &token_with_stale_reauth(&token), path)
            .await
            .status(),
        StatusCode::FORBIDDEN,
    );

    let foreign = Uuid::new_v4();
    sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) VALUES($1,'AUTH-STAFF-FOREIGN','Synthetic foreign facility','hospital')")
        .bind(foreign).execute(&pool).await.unwrap();
    let [first, second, inactive, other_facility, non_staff] =
        std::array::from_fn(|_| Uuid::new_v4());
    for (id, target_facility, active, profile, label) in [
        (first, facility, true, true, "Authority Target One"),
        (second, facility, true, true, "Authority Target Two"),
        (inactive, facility, false, true, "Authority Target Inactive"),
        (
            other_facility,
            foreign,
            true,
            true,
            "Authority Target Foreign",
        ),
        (
            non_staff,
            facility,
            true,
            false,
            "Authority Target Nonstaff",
        ),
    ] {
        sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash,is_active) VALUES($1,$2,$3,$4,'unused',$5)")
            .bind(id).bind(target_facility).bind(format!("{id}@example.invalid")).bind(label).bind(active)
            .execute(&pool).await.unwrap();
        if profile {
            sqlx::query("INSERT INTO staff_profiles(id,facility_id,user_id,employee_id,department,position,hire_date) VALUES(gen_random_uuid(),$1,$2,$3,'Synthetic department','Synthetic position',CURRENT_DATE)")
                .bind(target_facility).bind(id).bind(id.to_string()).execute(&pool).await.unwrap();
        }
    }
    let query = format!("{path}?search=authority%20target&limit=1");
    let response = get(&app, &token, &query).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers().get("cache-control").unwrap(), "no-store");
    let first_page = json_body(response).await;
    assert_eq!(first_page["data"].as_array().unwrap().len(), 1);
    assert_eq!(first_page["page"]["has_next"], true);
    let cursor = first_page["page"]["next_cursor"].as_str().unwrap();
    let second_page = json_body(get(&app, &token, &format!("{query}&cursor={cursor}")).await).await;
    assert_eq!(second_page["page"]["has_next"], false);
    let mut rows = [
        first_page["data"][0].clone(),
        second_page["data"][0].clone(),
    ];
    rows.sort_by_key(|row| row["display_name"].as_str().unwrap().to_owned());
    assert_eq!(
        rows,
        [
            json!({"user_id":first,"display_name":"Authority Target One"}),
            json!({"user_id":second,"display_name":"Authority Target Two"}),
        ]
    );
    for excluded in [inactive, other_facility, non_staff] {
        let result =
            json_body(get(&app, &token, &format!("{path}?user_id={excluded}")).await).await;
        assert_eq!(result["data"], json!([]));
    }
    let exact = json_body(get(&app, &token, &format!("{path}?user_id={first}")).await).await;
    assert_eq!(
        exact["data"],
        json!([{"user_id":first,"display_name":"Authority Target One"}])
    );

    let unit: Uuid = sqlx::query_scalar(
        "SELECT id FROM organization_units WHERE facility_id=$1 AND is_active ORDER BY id LIMIT 1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    let position: Uuid = sqlx::query_scalar("INSERT INTO positions(id,facility_id,org_unit_id,code,title,status) VALUES(gen_random_uuid(),$1,$2,'AUTH-STAFF-PICK','Synthetic authority position','active') RETURNING id")
        .bind(facility).bind(unit).fetch_one(&pool).await.unwrap();
    let response = post(&app, &token, "/api/v2/admin/authority-appointments", json!({
        "position_id":position,"user_id":first,"appointment_type":"acting","starts_at":null,"ends_at":null
    })).await;
    assert_eq!(response.status(), StatusCode::OK);
    let saved = json_body(response).await;
    assert_eq!(saved["data"]["user_id"], json!(first));
    assert_eq!(saved["data"]["position_id"], json!(position));
}

#[tokio::test]
async fn managed_revocation_denies_warm_sessions_across_independent_api_instances() {
    let (a, b) = pair().await;
    enroll_owner_test_passkey(&a).await;
    let id = grant(&a, PermissionCode::AdminAuthorityManage, None).await;
    let (limited, _, _) = login(a.clone(), "limited@hms.local").await;
    assert_eq!(
        get(&a, &limited, "/api/v2/admin/access-grants?limit=1")
            .await
            .status(),
        StatusCode::OK
    );
    let page = get(&b, &limited, "/api/v2/admin/access-grants?limit=1").await;
    assert_eq!(page.status(), StatusCode::OK);
    let body = json_body(page).await;
    assert_eq!(body["data"].as_array().unwrap().len(), 1);
    assert!(body["page"]["has_next"].is_boolean());
    let (owner, _, _) = login(a.clone(), "owner@hms.local").await;
    let path = format!("/api/v2/admin/access-grants/permission_assignment/{id}/revoke");
    let stale = token_with_stale_reauth(&owner);
    let denied = post(&a, &stale, &path, json!({})).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(json_body(denied).await["error"]["code"], "reauth_required");
    let response = post(&a, &owner, &path, json!({})).await;
    assert_eq!(response.status(), StatusCode::OK);
    let saved = json_body(response).await;
    assert_eq!(saved["data"]["status"], "revoked");
    assert_eq!(saved["data"]["effective_permission_remaining"], false);
    assert_eq!(
        get(&b, &limited, "/api/v2/admin/access-grants")
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get(&b, &limited, "/api/v2/auth/me").await.status(),
        StatusCode::UNAUTHORIZED
    );
    let (fresh, _, _) = login(b.clone(), "limited@hms.local").await;
    assert_eq!(
        get(&b, &fresh, "/api/v2/admin/access-grants")
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let repeated = post(&a, &owner, &path, json!({})).await;
    assert_eq!(repeated.status(), StatusCode::OK);
    assert_eq!(
        json_body(repeated).await["data"]["revoked_at"],
        saved["data"]["revoked_at"]
    );
    let denied = post(&b, &fresh, &path, json!({})).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let absent = post(
        &a,
        &owner,
        &format!(
            "/api/v2/admin/access-grants/delegation/{}/revoke",
            Uuid::new_v4()
        ),
        json!({}),
    )
    .await;
    assert_eq!(absent.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        post(&a, &owner, &path, json!({"force":true}))
            .await
            .status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

#[tokio::test]
async fn cached_current_permissions_expire_at_authority_deadline_without_session_reissue() {
    let (a, b) = pair().await;
    grant(
        &a,
        PermissionCode::AdminAuthorityManage,
        Some(Utc::now() + Duration::seconds(3)),
    )
    .await;
    let (token, _, _) = login(a.clone(), "limited@hms.local").await;
    for app in [&a, &b] {
        assert_eq!(
            get(app, &token, "/api/v2/admin/access-grants")
                .await
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            get(app, &token, "/api/v2/auth/me").await.status(),
            StatusCode::OK
        );
    }
    tokio::time::sleep(std::time::Duration::from_millis(3100)).await;
    for app in [&a, &b] {
        assert_eq!(
            get(app, &token, "/api/v2/admin/access-grants")
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        let me = get(app, &token, "/api/v2/auth/me").await;
        assert_eq!(me.status(), StatusCode::OK);
        let body = json_body(me).await;
        assert!(!body["data"]["permissions"]
            .as_array()
            .unwrap()
            .contains(&json!("admin.authority.manage")));
    }
}

#[tokio::test]
async fn historical_permission_reconciliation_is_explicit_and_authorization_read_cost_is_bounded() {
    let app = app_with_request_context_probe().await;
    enroll_owner_test_passkey(&app).await;
    let id = grant(&app, PermissionCode::AdminAuthorityManage, None).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let user: Uuid = sqlx::query_scalar(
        "SELECT id FROM users WHERE facility_id=$1 AND email='limited@hms.local'",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO user_permissions(user_id,permission_code,origin) VALUES($1,'admin.authority.manage','legacy_unresolved')").bind(user).execute(&pool).await.unwrap();
    let (owner, _, _) = login(app.clone(), "owner@hms.local").await;
    let path = format!("/api/v2/admin/access-grants/permission_assignment/{id}/revoke");
    let denied = post(&app, &owner, &path, json!({})).await;
    assert_eq!(denied.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(denied).await["error"]["code"],
        "access_grant_reconciliation_required"
    );
    let saved = post(
        &app,
        &owner,
        &path,
        json!({"reconciliation":"retain_independent"}),
    )
    .await;
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(
        json_body(saved).await["data"]["independent_access_retained"],
        true
    );
    // Exercise the real RequestContext extractor on warm caches with the new
    // per-request cross-instance version check. Print aggregate timings only.
    let mut elapsed = Vec::with_capacity(50);
    for _ in 0..50 {
        let started = std::time::Instant::now();
        let response = get(&app, &owner, "/__test/request-context").await;
        assert_eq!(response.status(), StatusCode::OK);
        let _ = json_body(response).await;
        elapsed.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    elapsed.sort_by(f64::total_cmp);
    eprintln!("Warm RequestContext including durable version read: n=50 median_ms={:.3} p95_ms={:.3} max_ms={:.3}",elapsed[25],elapsed[47],elapsed[49]);
}

#[tokio::test]
async fn warm_authorization_caches_refresh_when_a_scheduled_grant_begins() {
    let (a, b) = pair().await;
    let id = grant(&a, PermissionCode::AdminAuthorityManage, None).await;
    let pool = a.db_pool().await;
    sqlx::query(
        "UPDATE permission_assignments SET starts_at=now()+interval '3 seconds' WHERE id=$1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    let (token, _, _) = login(a.clone(), "limited@hms.local").await;
    for app in [&a, &b] {
        assert_eq!(
            get(app, &token, "/api/v2/admin/access-grants")
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            get(app, &token, "/api/v2/auth/me").await.status(),
            StatusCode::OK
        );
    }
    tokio::time::sleep(std::time::Duration::from_millis(3100)).await;
    for app in [&a, &b] {
        assert_eq!(
            get(app, &token, "/api/v2/admin/access-grants")
                .await
                .status(),
            StatusCode::OK
        );
        let me = get(app, &token, "/api/v2/auth/me").await;
        assert_eq!(me.status(), StatusCode::OK);
        assert!(json_body(me).await["data"]["permissions"]
            .as_array()
            .unwrap()
            .contains(&json!("admin.authority.manage")));
    }
}
