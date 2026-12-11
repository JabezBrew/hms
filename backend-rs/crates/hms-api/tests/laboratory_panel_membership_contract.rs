//! Actual router/proof, exact recipe review and immutable original evidence.
mod support;
use support::*;

const PASSWORD: &str = "SyntheticPanel!ReviewedCredential049";

struct Fixture {
    app: TestApp,
    ordinary: String,
    fresh: String,
    panel: Uuid,
    baseline: Uuid,
    added: Uuid,
}

impl Fixture {
    async fn new() -> Self {
        let app = app().await;
        let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
        let pool = app.db_pool().await;
        sqlx::query("DELETE FROM user_patient_visibility WHERE user_id=$1")
            .bind(user)
            .execute(&pool)
            .await
            .unwrap();
        grant_test_permission(&app, user, PermissionCode::LaboratoryCatalogManage).await;
        grant_test_feature(&app, user, FeatureKey::Laboratory).await;
        let login = raw_password_login(&app, "limited@hms.local", "ChangeMe123!", None).await;
        assert_eq!(login.status(), StatusCode::OK);
        let initial = json_body(login).await;
        let changed = fixture_json_post(
            &app,
            initial["data"]["access_token"].as_str(),
            "/api/v2/auth/password",
            json!({"current_password":"ChangeMe123!","new_password":PASSWORD}),
        )
        .await;
        let status = changed.status();
        let changed = json_body(changed).await;
        assert_eq!(
            status,
            StatusCode::OK,
            "fixture password change error code: {}",
            changed["error"]["code"].as_str().unwrap_or("none"),
        );
        assert_eq!(changed["data"]["changed"], true);
        let (ordinary, _, _) =
            login_with_password(app.clone(), "limited@hms.local", PASSWORD).await;
        let (command_session, _, _) =
            login_with_password(app.clone(), "limited@hms.local", PASSWORD).await;
        let ordinary_session = access_claims(&ordinary).session_id;
        assert_ne!(ordinary_session, access_claims(&command_session).session_id);
        // A real login already verifies the password. Keep this separate
        // session valid for reads, with proof outside the 15-minute write window.
        let aged = sqlx::query(
            "UPDATE refresh_sessions SET password_verified_at = clock_timestamp() - interval '16 minutes' \
             WHERE session_id = $1 AND revoked_at IS NULL",
        )
        .bind(ordinary_session)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(aged.rows_affected(), 1);
        let confirmed = fixture_json_post(
            &app,
            Some(&command_session),
            "/api/v2/auth/reauthenticate",
            json!({"current_password":PASSWORD}),
        )
        .await;
        assert_eq!(confirmed.status(), StatusCode::OK);
        let fresh = json_body(confirmed).await["data"]["access_token"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            access_claims(&fresh).session_id,
            access_claims(&command_session).session_id,
        );

        let [panel, baseline, added] = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        let facility = app.state().facility_id();
        sqlx::query("INSERT INTO lab_panels(id,facility_id,code,name,is_system_default) VALUES($1,$2,$3,'Synthetic reviewed panel',true)")
            .bind(panel).bind(facility).bind(panel.simple().to_string()).execute(&pool).await.unwrap();
        for test in [baseline, added] {
            sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,category,specimen_type,result_unit) VALUES($1,$2,$3,'Synthetic test Ω',NULL,'serum','')")
                .bind(test).bind(facility).bind(test.simple().to_string()).execute(&pool).await.unwrap();
        }
        sqlx::query("INSERT INTO lab_panel_tests(panel_id,test_id) VALUES($1,$2)")
            .bind(panel)
            .bind(baseline)
            .execute(&pool)
            .await
            .unwrap();
        Self {
            app,
            ordinary,
            fresh,
            panel,
            baseline,
            added,
        }
    }

    fn route(&self, suffix: &str) -> String {
        format!("/api/v2/laboratory/panels/{}/{suffix}", self.panel)
    }

    async fn preview(&self, request: Value) -> Value {
        ok(at(
            &self.app,
            &self.ordinary,
            Method::POST,
            &self.route("membership-previews"),
            Some(request),
        )
        .await)
        .await
    }

    async fn desired(&self, initial: &Value, ids: &[Uuid]) -> Value {
        self.preview(json!({
            "mode":"proposed",
            "expected_panel_version":initial["panel"]["version"],
            "expected_membership_generation":initial["panel"]["membership_generation"],
            "desired_test_ids":ids,
        }))
        .await
    }

    async fn fingerprint(&self) -> String {
        sqlx::query_scalar("SELECT md5(jsonb_build_object('panel',(SELECT to_jsonb(p) FROM lab_panels p WHERE id=$1),'edges',(SELECT jsonb_agg(test_id ORDER BY test_id) FROM lab_panel_tests WHERE panel_id=$1),'commands',(SELECT count(*) FROM laboratory_panel_membership_commands WHERE panel_id=$1),'audit',(SELECT count(*) FROM audit_events WHERE event_type='laboratory.catalog.panel_membership' AND resource_id=$1))::text)")
            .bind(self.panel).fetch_one(&self.app.db_pool().await).await.unwrap()
    }

    async fn command(&self, request: Value) -> axum::response::Response {
        at(
            &self.app,
            &self.fresh,
            Method::POST,
            &self.route("membership"),
            Some(request),
        )
        .await
    }
}

async fn at(
    app: &TestApp,
    token: &str,
    method: Method,
    path: &str,
    input: Option<Value>,
) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(
                    input.map(|value| value.to_string()).unwrap_or_default(),
                ))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn ok(response: axum::response::Response) -> Value {
    let status = response.status();
    let body = json_body(response).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "laboratory response error code: {}",
        body["error"]["code"].as_str().unwrap_or("none"),
    );
    body["data"].clone()
}

fn command(preview: &Value, key: Uuid) -> Value {
    let fences = preview["members"].as_array().unwrap().iter().map(|member| json!({
        "id":member["facts"]["id"],"version":member["facts"]["version"],"facts_digest":member["facts_digest"]
    })).collect::<Vec<_>>();
    json!({
        "client_request_id":key,
        "expected_panel_version":preview["panel"]["version"],
        "expected_membership_generation":preview["panel"]["membership_generation"],
        "baseline_test_ids":preview["baseline_test_ids"],
        "desired_test_ids":preview["desired_test_ids"],
        "member_fences":fences,
        "review_digest":preview["review_digest"],
        "reason":"  Synthetic reviewed change  ",
    })
}

#[tokio::test]
async fn complete_panel_review_commands_history_and_original_receipt_cross_actual_routes() {
    let f = Fixture::new().await;
    let before = f.fingerprint().await;
    let current = f.preview(json!({"mode":"current"})).await;
    assert_eq!(current["baseline_test_ids"], json!([f.baseline]));
    let proposal = f.desired(&current, &[f.added]).await;
    assert_eq!(proposal["added_test_ids"], json!([f.added]));
    assert_eq!(proposal["removed_test_ids"], json!([f.baseline]));
    assert_eq!(proposal["members"].as_array().unwrap().len(), 2);
    assert!(proposal["members"][0]["facts"]["category"].is_null());
    assert_eq!(proposal["members"][0]["facts"]["result_unit"], "");
    assert_eq!(f.fingerprint().await, before);

    let key = Uuid::new_v4();
    let request = command(&proposal, key);
    let denied = at(
        &f.app,
        &f.ordinary,
        Method::POST,
        &f.route("membership"),
        Some(request.clone()),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        json_body(denied).await["error"]["code"],
        "laboratory_catalog_authority_required"
    );
    assert_eq!(f.fingerprint().await, before);

    let saved = ok(f.command(request.clone()).await).await;
    assert_eq!(
        saved["reviewed_input"]["reason"],
        "Synthetic reviewed change"
    );
    let revision = &saved["revision"];
    assert_eq!(revision["resulting_panel"]["version"], "5");
    assert_eq!(revision["resulting_panel"]["membership_generation"], "3");
    assert_eq!(revision["resulting_panel"]["is_facility_modified"], true);
    assert_eq!(revision["changed"], true);
    let id = revision["id"].as_str().unwrap();
    let receipt_path = format!("/api/v2/laboratory/panel-membership-commands/{key}");
    let denied_receipt = at(&f.app, &f.ordinary, Method::GET, &receipt_path, None).await;
    assert_eq!(denied_receipt.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        json_body(denied_receipt).await["error"]["code"],
        "laboratory_catalog_authority_required"
    );
    let persisted = f.fingerprint().await;
    assert_eq!(ok(f.command(request).await).await, saved);
    assert_eq!(
        ok(at(&f.app, &f.fresh, Method::GET, &receipt_path, None).await).await,
        saved
    );
    assert_eq!(
        ok(at(
            &f.app,
            &f.ordinary,
            Method::GET,
            &f.route(&format!("membership-revisions/{id}")),
            None
        )
        .await)
        .await,
        *revision
    );
    let history = ok(at(
        &f.app,
        &f.ordinary,
        Method::GET,
        &f.route("membership-history?limit=1"),
        None,
    )
    .await)
    .await;
    assert_eq!(history[0]["id"], id);
    assert_eq!(history[0]["after_version"], "5");
    assert_eq!(history[0]["added_count"], 1);
    assert!(history[0].get("reason").is_none());
    assert_eq!(f.fingerprint().await, persisted);

    let unchanged_preview = f.preview(json!({"mode":"current"})).await;
    assert_eq!(unchanged_preview["baseline_test_ids"], json!([f.added]));
    let unchanged = ok(f.command(command(&unchanged_preview, Uuid::new_v4())).await).await;
    assert_eq!(unchanged["revision"]["changed"], false);
    assert_eq!(
        unchanged["revision"]["resulting_panel"],
        unchanged_preview["panel"]
    );
    let reuse = at(&f.app, &f.fresh, Method::POST,
        &format!("/api/v2/laboratory/panels/{}/availability",f.panel),
        Some(json!({"client_request_id":key,"expected_version":5,"is_active":false,"reason":"Synthetic conflicting intent"}))).await;
    assert_eq!(reuse.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(reuse).await["error"]["code"],
        "laboratory_catalog_request_conflict"
    );
}

#[tokio::test]
async fn member_definition_drift_and_late_evidence_failure_refuse_the_entire_recipe() {
    let f = Fixture::new().await;
    let current = f.preview(json!({"mode":"current"})).await;
    let proposal = f.desired(&current, &[f.added]).await;
    let pool = f.app.db_pool().await;
    sqlx::query(r#"WITH point AS MATERIALIZED(SELECT clock_timestamp() AS now)
        UPDATE lab_tests SET name='Synthetic corrected name', version=version+1, catalog_changed_at=point.now, updated_at=point.now FROM point WHERE id=$1"#)
        .bind(f.baseline).execute(&pool).await.unwrap();
    let before = f.fingerprint().await;
    let stale = f.command(command(&proposal, Uuid::new_v4())).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(stale).await["error"]["code"],
        "laboratory_catalog_version_conflict"
    );
    assert_eq!(f.fingerprint().await, before);

    let proposal = f.desired(&current, &[f.added]).await;
    sqlx::query("ALTER TABLE laboratory_panel_membership_commands ADD CONSTRAINT synthetic_block_commit CHECK(false)")
        .execute(&pool).await.unwrap();
    let request = command(&proposal, Uuid::new_v4());
    assert_eq!(
        f.command(request.clone()).await.status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
    assert_eq!(f.fingerprint().await, before);
    sqlx::query(
        "ALTER TABLE laboratory_panel_membership_commands DROP CONSTRAINT synthetic_block_commit",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(f.command(request).await.status(), StatusCode::OK);
}
