mod support;
use support::*;

async fn send(
    app: TestApp,
    token: &str,
    method: Method,
    path: String,
    body: Option<Value>,
) -> axum::response::Response {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(AUTHORIZATION, format!("Bearer {token}"));
    let body = if let Some(body) = body {
        builder = builder.header("content-type", "application/json");
        Body::from(serde_json::to_vec(&body).unwrap())
    } else {
        Body::empty()
    };
    app.oneshot(builder.body(body).unwrap()).await.unwrap()
}
async fn fixture(app: &TestApp) -> (Uuid, Uuid, Uuid) {
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(app, owner, PatientDataVisibility::FullClinical).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let patient:Uuid=sqlx::query_scalar("SELECT p.id FROM patients p WHERE p.facility_id=$1 AND NOT EXISTS(SELECT 1 FROM admission_cases a WHERE a.facility_id=p.facility_id AND a.patient_id=p.id AND a.status IN ('ready_for_activation','admitted','discharge_pending')) ORDER BY p.id LIMIT 1").bind(facility).fetch_one(&pool).await.unwrap();
    let ward: Uuid = sqlx::query_scalar(
        "SELECT id FROM wards WHERE facility_id=$1 AND status='active' ORDER BY id LIMIT 1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    let admission:Uuid=sqlx::query_scalar("INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,status) VALUES(gen_random_uuid(),$1,$2,$3,'admitted') RETURNING id").bind(facility).bind(patient).bind(ward).fetch_one(&pool).await.unwrap();
    context(app, owner, patient).await;
    (patient, admission, ward)
}
async fn context(app: &TestApp, user: Uuid, patient: Uuid) {
    sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind) VALUES(gen_random_uuid(),$1,$2,$3,'inpatient') ON CONFLICT DO NOTHING").bind(app.state().facility_id()).bind(user).bind(patient).execute(&app.db_pool().await).await.unwrap();
}
async fn limited(app: &TestApp, patient: Uuid, full: bool) {
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    for p in [
        PermissionCode::PatientDemographicsView,
        PermissionCode::ClinicalDocumentationView,
        PermissionCode::ClinicalDocumentationManage,
        PermissionCode::NursingTaskManage,
    ] {
        grant_test_permission(app, user, p).await;
    }
    for feature in [
        FeatureKey::Patients,
        FeatureKey::Encounters,
        FeatureKey::Nursing,
    ] {
        grant_test_feature(app, user, feature).await;
    }
    grant_test_patient_visibility(app, user, PatientDataVisibility::Demographics).await;
    if full {
        grant_test_patient_visibility(app, user, PatientDataVisibility::FullClinical).await;
    }
    context(app, user, patient).await;
}
fn path(patient: Uuid) -> String {
    format!("/api/v2/patients/{patient}/chronicle/ward-rounds")
}
fn draft(admission: Uuid) -> Value {
    json!({"client_request_id":Uuid::new_v4(),"ward_round_id":null,"expected_version":0,"admission_case_id":admission,"note_sections":{"interval_history":null,"examination":null,"assessment":"Synthetic protected round assessment","plan":"Synthetic reviewed plan","clinical_readiness_blockers":[]},"rendered_note":"Synthetic complete protected narrative","actions":[{"action_type":"nursing_task","payload":{"title":"Synthetic ward task","instruction":"Synthetic instruction","due_at":Utc::now(),"task_type":"ward_round","assigned_to_user_id":null}}]})
}
async fn counts(app: &TestApp) -> (i64, i64, i64, i64) {
    sqlx::query_as("SELECT (SELECT count(*) FROM ward_rounds),(SELECT count(*) FROM ward_round_commands),(SELECT count(*) FROM nursing_tasks),(SELECT count(*) FROM audit_events)").fetch_one(&app.db_pool().await).await.unwrap()
}
// Seed prior releases' immutable evidence through the repository, never through
// the retired HTTP actions that these tests must reject.
async fn historical_actor(
    app: &TestApp,
    token: &str,
) -> hms_db::ward_rounds::governed::WardRoundActor {
    let claims = access_claims(token);
    hms_db::ward_rounds::governed::WardRoundActor {
        facility_id: app.state().facility_id(),
        user_id: claims.sub,
        request_id: None,
        authorization: hms_db::clinical::prescription_courses::PrescriptionAuthorization {
            ordinary_reauth_required: false,
            original_password_verified_at: None,
            resolved_network_policy_version: Some(
                hms_db::network::get_policy(&app.db_pool().await, app.state().facility_id())
                    .await
                    .unwrap()
                    .version,
            ),
            session_id: claims.session_id,
            session_version: claims.session_version,
            permission_version: claims.permission_version,
            active_profile: DeploymentProfile::Hospital,
            valid_until: Utc::now() + Duration::minutes(15),
        },
        can_write: true,
        can_prescribe: true,
        can_order_labs: true,
        can_create_nursing_task: true,
        can_request_discharge: true,
        can_view_all_wards: true,
    }
}

async fn historical_draft(app: &TestApp, token: &str, patient: Uuid, input: Value) -> Value {
    let saved = hms_db::ward_rounds::governed::save(
        &app.db_pool().await,
        historical_actor(app, token).await,
        patient,
        serde_json::from_value(input).unwrap(),
    )
    .await
    .unwrap();
    serde_json::to_value(saved).unwrap()
}

async fn historical_commit(
    app: &TestApp,
    token: &str,
    patient: Uuid,
    id: &str,
    input: Value,
) -> Value {
    let saved = hms_db::ward_rounds::governed::commit(
        &app.db_pool().await,
        historical_actor(app, token).await,
        patient,
        Uuid::parse_str(id).unwrap(),
        serde_json::from_value(input).unwrap(),
    )
    .await
    .unwrap();
    serde_json::to_value(saved).unwrap()
}

fn assert_read_only(p: &Value) {
    assert_eq!(p["can_view"], true);
    assert_eq!(p["read_only"], true);
    for field in [
        "can_edit_draft",
        "can_commit",
        "can_add_prescription",
        "can_order_labs",
        "can_create_nursing_task",
        "can_request_discharge",
    ] {
        assert_eq!(p[field], false);
    }
}

#[tokio::test]
async fn all_writes_including_replays_leave_saved_actions_and_receipts_unchanged() {
    let app = app().await;
    let (patient, admission, _) = fixture(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let base = path(patient);
    let input = draft(admission);
    let saved = historical_draft(&app, &token, patient, input.clone()).await;
    let id = saved["ward_round"]["id"].as_str().unwrap();
    let action = saved["ward_round"]["actions"][0]["id"].as_str().unwrap();
    let current_path = format!("{base}/current?admission_case_id={admission}");
    let current = send(app.clone(), &token, Method::GET, current_path.clone(), None).await;
    assert_eq!(current.status(), StatusCode::OK);
    let current = json_body(current).await;
    assert_read_only(&current["data"]["permissions"]);
    assert_read_only(&current["data"]["ward_round"]["permissions"]);
    assert_eq!(current["data"]["ward_round"]["status"], "draft");
    let before = counts(&app).await;
    let mut edit = input.clone();
    edit["expected_version"] = json!(1);
    edit["ward_round_id"] = json!(id);
    edit["client_request_id"] = json!(Uuid::new_v4());
    edit["actions"] = json!([]);
    for (method, endpoint, payload) in [
        (
            Method::POST,
            base.clone(),
            Some(json!({"admission_case_id":admission})),
        ),
        (
            Method::PATCH,
            format!("{base}/{id}"),
            Some(json!({"expected_version":1})),
        ),
        (
            Method::POST,
            format!("{base}/{id}/actions"),
            Some(input["actions"][0].clone()),
        ),
        (
            Method::PATCH,
            format!("{base}/{id}/actions/{action}"),
            Some(json!({"title":"Synthetic change"})),
        ),
        (
            Method::DELETE,
            format!("{base}/{id}/actions/{action}"),
            None,
        ),
        (
            Method::POST,
            format!("{base}/draft"),
            Some(draft(admission)),
        ),
        (Method::POST, format!("{base}/draft"), Some(edit)),
        (Method::POST, format!("{base}/draft"), Some(input.clone())),
        (
            Method::POST,
            format!("{base}/{id}/commit"),
            Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":1})),
        ),
    ] {
        let response = send(app.clone(), &token, method, endpoint, payload).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body = json_body(response).await;
        assert_eq!(body["error"]["code"], "ward_round_retired");
        assert!(!body.to_string().contains("Synthetic"));
    }
    assert_eq!(before, counts(&app).await);
    let after = send(app.clone(), &token, Method::GET, current_path, None).await;
    assert!(
        current["data"] == json_body(after).await["data"],
        "saved evidence changed"
    );
    let original = send(
        app.clone(),
        &token,
        Method::GET,
        format!(
            "{base}/requests/{}",
            input["client_request_id"].as_str().unwrap()
        ),
        None,
    )
    .await;
    assert_eq!(original.status(), StatusCode::OK);
    let receipt = json_body(original).await;
    assert_eq!(receipt["data"]["replayed"], true);
    assert!(receipt["data"]["ward_round"] == saved["ward_round"]);
    let invoice = send(app.clone(), &token, Method::POST, "/api/v2/billing/invoices".into(),
        Some(json!({"patient_id":patient,"service_price_id":Uuid::new_v4(),"quantity":1,"source_type":"ward_round","source_id":id,"is_auto_generated":true}))).await;
    assert_eq!(invoice.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        json_body(invoice).await["error"]["code"],
        "source_not_found"
    );
}

#[tokio::test]
async fn historical_completed_record_is_readable_but_commit_replay_is_retired() {
    let app = app().await;
    let (patient, admission, _) = fixture(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let saved = historical_draft(&app, &token, patient, draft(admission)).await;
    let id = saved["ward_round"]["id"].as_str().unwrap();
    let command = json!({"client_request_id":Uuid::new_v4(),"expected_version":1});
    let committed = historical_commit(&app, &token, patient, id, command.clone()).await;
    let billing = hms_db::ward_rounds::committed_billing_context(
        &app.db_pool().await,
        app.state().facility_id(),
        patient,
        Uuid::parse_str(id).unwrap(),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(billing.admission_case_id == admission);
    let before = counts(&app).await;
    let replay = send(
        app.clone(),
        &token,
        Method::POST,
        format!("{}/{id}/commit", path(patient)),
        Some(command.clone()),
    )
    .await;
    assert_eq!(replay.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(replay).await["error"]["code"],
        "ward_round_retired"
    );
    let evidence = send(
        app.clone(),
        &token,
        Method::GET,
        format!("{}/{id}", path(patient)),
        None,
    )
    .await;
    assert_eq!(evidence.status(), StatusCode::OK);
    let evidence = json_body(evidence).await;
    assert_read_only(&evidence["data"]["permissions"]);
    assert_eq!(evidence["data"]["status"], "committed");
    assert!(evidence["data"]["signed_at"].is_string());
    assert_eq!(evidence["data"]["artifacts"].as_array().unwrap().len(), 1);
    let original = send(
        app.clone(),
        &token,
        Method::GET,
        format!(
            "{}/requests/{}",
            path(patient),
            command["client_request_id"].as_str().unwrap()
        ),
        None,
    )
    .await;
    assert_eq!(original.status(), StatusCode::OK);
    assert!(json_body(original).await["data"]["ward_round"] == committed["ward_round"]);
    assert_eq!(before, counts(&app).await);
    limited(&app, patient, true).await;
    let (other, _, _) = login(app.clone(), "limited@hms.local").await;
    let foreign = send(
        app.clone(),
        &other,
        Method::GET,
        format!(
            "{}/requests/{}",
            path(patient),
            command["client_request_id"].as_str().unwrap()
        ),
        None,
    )
    .await;
    assert_eq!(foreign.status(), StatusCode::NOT_FOUND);
    assert!(!json_body(foreign)
        .await
        .to_string()
        .contains("Synthetic protected"));
}

#[tokio::test]
async fn full_visibility_required_before_read_or_retired_response() {
    let app = app().await;
    let (patient, admission, _) = fixture(&app).await;
    limited(&app, patient, false).await;
    let (token, _, _) = login(app.clone(), "limited@hms.local").await;
    let before = counts(&app).await;
    for (method, p, b) in [
        (
            Method::GET,
            format!("{}/current?admission_case_id={admission}", path(patient)),
            None,
        ),
        (
            Method::POST,
            format!("{}/draft", path(patient)),
            Some(draft(admission)),
        ),
    ] {
        let response = send(app.clone(), &token, method, p, b).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(!json_body(response)
            .await
            .to_string()
            .contains("Synthetic protected"));
    }
    assert_eq!(counts(&app).await, before);
}

#[tokio::test]
async fn strict_supported_commands_reject_ignored_fields_and_prn_defaults_without_echo_or_writes() {
    let app = app().await;
    let (patient, admission, _) = fixture(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let before = counts(&app).await;
    for field in ["unsupported_clinical_text", "unknown_section"] {
        let mut input = draft(admission);
        if field == "unknown_section" {
            input["note_sections"][field] = json!("SYNTHETIC-DO-NOT-ECHO");
        } else {
            input[field] = json!("SYNTHETIC-DO-NOT-ECHO");
        }
        let r = send(
            app.clone(),
            &token,
            Method::POST,
            format!("{}/draft", path(patient)),
            Some(input),
        )
        .await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
        assert!(!json_body(r)
            .await
            .to_string()
            .contains("SYNTHETIC-DO-NOT-ECHO"));
    }
    let mut input = draft(admission);
    input["actions"] = json!([{"action_type":"prescription","payload":{"operation":"start","medication_name":"Synthetic medication","dose":"Explicit dose","frequency":"PRN","instructions":"","reason":"","route":"oral","start_date":Utc::now().date_naive(),"duration_days":null,"first_dose_at":null}}]);
    let r = send(
        app.clone(),
        &token,
        Method::POST,
        format!("{}/draft", path(patient)),
        Some(input),
    )
    .await;
    assert_eq!(r.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(r).await["error"]["code"], "ward_round_retired");
    assert_eq!(counts(&app).await, before);
}

#[tokio::test]
async fn imported_wrong_patient_child_is_rejected_without_foreign_narrative_or_side_effects() {
    let app = app().await;
    let (patient, admission, _) = fixture(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let saved = historical_draft(&app, &token, patient, draft(admission)).await;
    let id = saved["ward_round"]["id"].as_str().unwrap();
    let pool = app.db_pool().await;
    let foreign: Uuid =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 AND id<>$2 LIMIT 1")
            .bind(app.state().facility_id())
            .bind(patient)
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query("INSERT INTO ward_round_actions(id,facility_id,ward_round_id,patient_id,admission_case_id,action_type,status,title,instruction,payload) VALUES(gen_random_uuid(),$1,$2,$3,$4,'nursing_task','draft','SYNTHETIC-FOREIGN-NARRATIVE','SYNTHETIC-FOREIGN-NARRATIVE','{}'::jsonb)").bind(app.state().facility_id()).bind(Uuid::parse_str(id).unwrap()).bind(foreign).bind(admission).execute(&pool).await.unwrap();
    let before = counts(&app).await;
    for (method, p, body) in [
        (Method::GET, format!("{}/{id}", path(patient)), None),
        (
            Method::POST,
            format!("{}/{id}/commit", path(patient)),
            Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":1})),
        ),
    ] {
        let is_read = method == Method::GET;
        let r = send(app.clone(), &token, method, p, body).await;
        assert_eq!(r.status(), StatusCode::CONFLICT);
        let body = json_body(r).await;
        assert_eq!(
            body["error"]["code"],
            if is_read {
                "ward_round_draft_review_required"
            } else {
                "ward_round_retired"
            }
        );
        assert!(!body.to_string().contains("SYNTHETIC-FOREIGN-NARRATIVE"));
    }
    assert_eq!(counts(&app).await, before);
}

async fn wait_for_block(pool: &hms_db::PgPool, pid: i32) {
    tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {let n:i64=sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))").bind(pid).fetch_one(pool).await.unwrap();if n>0 {break;}tokio::time::sleep(std::time::Duration::from_millis(10)).await;}}).await.expect("real Ward Round request waits on source row");
}
async fn waiting_proof(expire: bool) {
    let app = if expire {
        app_with_expiry_wait().await
    } else {
        app().await
    };
    let (patient, admission, _) = fixture(&app).await;
    let (owner, _, _) = login(app.clone(), "owner@hms.local").await;
    let mut initial = draft(admission);
    initial["actions"] = json!([]);
    let saved = historical_draft(&app, &owner, patient, initial).await;
    let id = saved["ward_round"]["id"].as_str().unwrap().to_owned();
    limited(&app, patient, true).await;
    let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let timed_assignment = if expire {
        let permission = PermissionCode::ClinicalDocumentationView;
        let permission_text = serde_json::to_value(permission)
            .unwrap()
            .as_str()
            .unwrap()
            .to_owned();
        sqlx::query("DELETE FROM user_permissions WHERE user_id=$1 AND permission_code=$2")
            .bind(user)
            .bind(permission_text)
            .execute(&pool)
            .await
            .unwrap();
        let ends: chrono::DateTime<Utc> =
            sqlx::query_scalar("SELECT clock_timestamp()+interval '5 minutes'")
                .fetch_one(&pool)
                .await
                .unwrap();
        let assignment = hms_db::admin::create_permission_assignment(
            &pool,
            hms_db::admin::NewPermissionAssignment {
                facility_id: facility,
                grantee_user_id: user,
                permission_code: permission,
                scope_type: "facility".into(),
                scope_id: None,
                granted_by_user_id: Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
                starts_at: ends - Duration::minutes(6),
                ends_at: Some(ends),
                reason_code: "temporary_clinical_cover".into(),
            },
            None,
        )
        .await
        .unwrap();
        Some(assignment.id)
    } else {
        None
    };
    let (token, _, _) = login(app.clone(), "limited@hms.local").await;
    let claims = access_claims(&token);
    // Finish genuine factor/password setup before arming the short workflow
    // deadline. Four seconds must test the source-row wait, not setup duration.
    // This isolated fixture does not change permission/session versions after
    // authentication; discard setup's cached facts before the protected call.
    let end = if let Some(assignment_id) = timed_assignment {
        let ends: chrono::DateTime<Utc> = sqlx::query_scalar(
            "UPDATE permission_assignments SET ends_at=clock_timestamp()+interval '4 seconds' WHERE facility_id=$1 AND id=$2 AND grantee_user_id=$3 RETURNING ends_at",
        )
        .bind(facility)
        .bind(assignment_id)
        .bind(user)
        .fetch_one(&pool)
        .await
        .unwrap();
        app.state().invalidate_auth_cache_for_user(facility, user);
        Some(ends)
    } else {
        None
    };
    let mut held = pool.begin().await.unwrap();
    let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *held)
        .await
        .unwrap();
    sqlx::query("SELECT id FROM ward_rounds WHERE id=$1 FOR UPDATE")
        .bind(Uuid::parse_str(&id).unwrap())
        .execute(&mut *held)
        .await
        .unwrap();
    let before = counts(&app).await;
    let target = format!("{}/{id}", path(patient));
    let copy = app.clone();
    let pending = tokio::spawn(async move { send(copy, &token, Method::GET, target, None).await });
    wait_for_block(&pool, pid).await;
    if let Some(end) = end {
        let remaining:i64=sqlx::query_scalar("SELECT GREATEST(0,CEIL(EXTRACT(EPOCH FROM($1::timestamptz-clock_timestamp()))*1000))::bigint").bind(end).fetch_one(&pool).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(remaining as u64 + 50)).await;
    } else {
        sqlx::query("UPDATE refresh_sessions SET revoked_at=clock_timestamp() WHERE session_id=$1")
            .bind(claims.session_id)
            .execute(&pool)
            .await
            .unwrap();
    }
    held.commit().await.unwrap();
    let result = pending.await.unwrap();
    assert_eq!(result.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        json_body(result).await["error"]["code"],
        "ward_round_authorization_expired"
    );
    assert_eq!(counts(&app).await, before);
}
#[tokio::test]
async fn waiting_full_narrative_read_rechecks_actual_revoked_session() {
    waiting_proof(false).await;
}
#[tokio::test]
async fn waiting_full_narrative_read_rechecks_natural_managed_authority_expiry() {
    waiting_proof(true).await;
}

#[tokio::test]
async fn ward_round_panel_order_retains_provenance_on_the_exact_laboratory_detail() {
    let app = app().await;
    let (patient, admission, _) = fixture(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let test = Uuid::new_v4();
    let panel = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,'WARDMEMBER067','Synthetic ward panel member','blood')")
        .bind(test).bind(facility).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO lab_panels(id,facility_id,code,name) VALUES($1,$2,'WARDPANEL067','Synthetic ward panel')")
        .bind(panel).bind(facility).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO lab_panel_tests(panel_id,test_id) VALUES($1,$2)")
        .bind(panel)
        .bind(test)
        .execute(&pool)
        .await
        .unwrap();
    let mut input = draft(admission);
    input["actions"] = json!([{
        "action_type":"lab_order",
        "payload":{"panel_ids":[panel],"test_ids":[],"priority":"routine"}
    }]);
    let saved = historical_draft(&app, &token, patient, input).await;
    let round = saved["ward_round"]["id"].as_str().unwrap();
    let historical = historical_commit(
        &app,
        &token,
        patient,
        round,
        json!({"client_request_id":Uuid::new_v4(),"expected_version":1}),
    )
    .await;
    let artifact = &historical["created_artifacts"][0];
    assert_eq!(artifact["resource_type"], "lab_order");
    let order = artifact["resource_id"].as_str().unwrap();
    let response = send(
        app,
        &token,
        Method::GET,
        format!("/api/v2/laboratory/orders/{order}"),
        None,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    assert_eq!(
        body["data"]["selected_panels"],
        json!({"state":"captured","test_ids":[test],"panels":[{
            "id":panel,"code":"WARDPANEL067","name":"Synthetic ward panel",
            "catalog_version":"2","membership_generation":"1","member_bits":"1"
        }]}),
    );
}
