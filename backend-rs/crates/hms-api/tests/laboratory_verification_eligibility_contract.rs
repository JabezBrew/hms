//! Real HTTP actors and required current-read fields; separate from raw rule13.
mod support;
use support::*;
async fn ok(response: axum::response::Response) -> Value {
    assert!(
        response.status() == StatusCode::OK,
        "actual authorized request succeeds"
    );
    json_body(response).await["data"].clone()
}
fn id(v: &Value) -> Uuid {
    Uuid::parse_str(v.as_str().unwrap()).unwrap()
}
fn rules(row: &Value, result: &str, order: &str) {
    assert_eq!(row["verification_eligibility"], result);
    assert_eq!(row["order_verification_eligibility"], order);
    assert!(row.get("entered_by_user_id").is_none() && row.get("entered_by_name").is_none());
}
struct F {
    app: TestApp,
    a: Actor,
    b: Actor,
    read_only: Actor,
    patient: Uuid,
    tests: Vec<Uuid>,
}
impl F {
    async fn new() -> Self {
        let app = app().await;
        let pool = app.db_pool().await;
        let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
        let other = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
        let reader = Uuid::new_v4();
        sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash) SELECT $1,facility_id,'rule-reader@example.invalid','Synthetic rule reader',password_hash FROM users WHERE id=$2")
            .bind(reader).bind(owner).execute(&pool).await.unwrap();
        for user in [owner, other, reader] {
            for permission in [
                PermissionCode::PatientDemographicsView,
                PermissionCode::LaboratoryOrderManage,
            ] {
                grant_test_permission(&app, user, permission).await;
            }
            if user != reader {
                grant_test_permission(&app, user, PermissionCode::LaboratoryResultVerify).await;
            }
            grant_test_feature(&app, user, FeatureKey::Laboratory).await;
            for visibility in [
                PatientDataVisibility::Demographics,
                PatientDataVisibility::Laboratory,
            ] {
                grant_test_patient_visibility(&app, user, visibility).await;
            }
        }
        let a = Actor::login(&app, "owner@hms.local").await;
        let b = Actor::login(&app, "limited@hms.local").await;
        let read_only = Actor::login(&app, "rule-reader@example.invalid").await;
        let patient =
            id(&ok(api_get(app.clone(), &a, "/api/v2/patients?limit=1").await).await[0]["id"]);
        let mut tests = Vec::new();
        for _ in 0..2 {
            let test = Uuid::new_v4();
            sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic eligibility test','blood')")
                .bind(test).bind(app.state().facility_id()).bind(test.to_string()).execute(&pool).await.unwrap();
            tests.push(test);
        }
        Self {
            app,
            a,
            b,
            read_only,
            patient,
            tests,
        }
    }
    async fn order(&self) -> (Uuid, Uuid) {
        let created=ok(api_post_json(self.app.clone(),&self.a,"/api/v2/laboratory/orders",
            json!({"patient_id":self.patient,"test_ids":self.tests,"panel_ids":[],"priority":"routine"})).await).await;
        assert_eq!(
            created["order_verification_eligibility"],
            "no_pending_results"
        );
        assert_eq!(
            created["status"], "ordered",
            "no pending is not an order-completion claim"
        );
        let order = id(&created["id"]);
        let submitted = ok(api_post_json(
            self.app.clone(),
            &self.a,
            format!("/api/v2/laboratory/orders/{order}/submit"),
            json!({}),
        )
        .await)
        .await;
        assert_eq!(
            submitted["order_verification_eligibility"],
            "no_pending_results"
        );
        let specimen = id(&ok(api_post_json(
            self.app.clone(),
            &self.a,
            "/api/v2/laboratory/specimens",
            json!({"order_id":order,"specimen_type":"blood"}),
        )
        .await)
        .await["id"]);
        for path in [
            format!("/api/v2/laboratory/orders/{order}/collect"),
            format!("/api/v2/laboratory/specimens/{specimen}/receive"),
            format!("/api/v2/laboratory/orders/{order}/start-processing"),
        ] {
            let saved =
                ok(api_post_json(self.app.clone(), &self.a, path.clone(), json!({})).await).await;
            if path.contains("/orders/") {
                assert_eq!(
                    saved["order_verification_eligibility"],
                    "no_pending_results"
                );
            }
        }
        (order, specimen)
    }
    async fn result(&self, specimen: Uuid, index: usize, actor: &Actor) -> Value {
        ok(api_post_json(self.app.clone(),actor,"/api/v2/laboratory/results",json!({"specimen_id":specimen,"test_id":self.tests[index],"value":"Synthetic observation","unit":null})).await).await
    }
}

#[tokio::test]
async fn current_actor_rules_cover_list_search_detail_exact_order_and_off_page_candidates() {
    let f = F::new().await;
    let (order, specimen) = f.order().await;
    let own = f.result(specimen, 0, &f.a).await;
    rules(&own, "own_entry", "own_entry");
    let other = f.result(specimen, 1, &f.b).await;
    rules(&other, "own_entry", "own_entry");
    sqlx::query("UPDATE lab_results SET entered_at='2020-01-01T00:00:00Z' WHERE id=$1")
        .bind(id(&own["id"]))
        .execute(&f.app.db_pool().await)
        .await
        .unwrap();
    for actor in [&f.a, &f.b, &f.a] {
        let expected = if std::ptr::eq(actor, &f.b) {
            "own_entry"
        } else {
            "eligible"
        };
        let page =
            ok(api_get(f.app.clone(), actor, "/api/v2/laboratory/results?limit=1").await).await;
        assert!(page.as_array().unwrap().len() == 1 && page[0]["id"] == other["id"]);
        rules(&page[0], expected, "own_entry");
        let search = ok(api_post_json(
            f.app.clone(),
            actor,
            "/api/v2/laboratory/results/search",
            json!({"search":order.to_string(),"limit":1}),
        )
        .await)
        .await;
        rules(&search[0], expected, "own_entry");
        let exact = ok(api_get(
            f.app.clone(),
            actor,
            format!("/api/v2/laboratory/results/{}", id(&other["id"])),
        )
        .await)
        .await;
        rules(&exact, expected, "own_entry");
        for data in [
            ok(api_get(
                f.app.clone(),
                actor,
                format!("/api/v2/laboratory/orders/{order}"),
            )
            .await)
            .await,
            ok(api_get(f.app.clone(), actor, "/api/v2/laboratory/orders?limit=1").await).await[0]
                .clone(),
            ok(api_post_json(
                f.app.clone(),
                actor,
                "/api/v2/laboratory/orders/search",
                json!({"search":order.to_string(),"limit":1}),
            )
            .await)
            .await[0]
                .clone(),
        ] {
            assert!(
                data["id"] == order.to_string(),
                "exact selected order identity"
            );
            assert_eq!(data["order_verification_eligibility"], "own_entry");
        }
    }
}

#[tokio::test]
async fn bulk_create_and_verified_repeat_producers_return_current_rules_without_changing_count_only_bulk_verify(
) {
    let f = F::new().await;
    let (order, specimen) = f.order().await;
    let created=ok(api_post_json(f.app.clone(),&f.a,"/api/v2/laboratory/results/bulk",json!({"order_id":order,"specimen_id":specimen,
        "results":[{"test_id":f.tests[0],"value":"Synthetic one"},{"test_id":f.tests[1],"value":"Synthetic two"}]})).await).await;
    assert_eq!(created["created_count"], 2);
    for row in created["results"].as_array().unwrap() {
        rules(row, "own_entry", "own_entry");
    }
    let first = id(&created["results"][0]["id"]);
    let verified = ok(api_post_json(
        f.app.clone(),
        &f.b,
        format!("/api/v2/laboratory/results/{first}/verify"),
        json!({}),
    )
    .await)
    .await;
    rules(&verified, "already_verified", "eligible");
    let repeated = ok(api_post_json(
        f.app.clone(),
        &f.a,
        format!("/api/v2/laboratory/results/{first}/verify"),
        json!({}),
    )
    .await)
    .await;
    rules(&repeated, "already_verified", "own_entry");
    let bulk = ok(api_post_json(
        f.app.clone(),
        &f.b,
        "/api/v2/laboratory/results/bulk-verify",
        json!({"order_id":order}),
    )
    .await)
    .await;
    assert_eq!(bulk["verified_count"], 1);
    assert!(
        bulk.get("order_verification_eligibility").is_none(),
        "count-only command is not a new state receipt"
    );
    let exact = ok(api_get(
        f.app.clone(),
        &f.a,
        format!("/api/v2/laboratory/orders/{order}"),
    )
    .await)
    .await;
    assert_eq!(
        exact["order_verification_eligibility"],
        "no_pending_results"
    );
    let result = ok(api_get(
        f.app.clone(),
        &f.a,
        format!("/api/v2/laboratory/results/{first}"),
    )
    .await)
    .await;
    rules(&result, "already_verified", "no_pending_results");
    let (cancel, _) = f.order().await;
    let cancelled = ok(api_post_json(
        f.app.clone(),
        &f.a,
        format!("/api/v2/laboratory/orders/{cancel}/cancel"),
        json!({"cancellation_reason":"Synthetic cancellation"}),
    )
    .await)
    .await;
    assert_eq!(
        cancelled["order_verification_eligibility"],
        "no_pending_results"
    );
}

#[tokio::test]
async fn eligible_rule_does_not_grant_verification_permission_or_accept_a_client_viewer() {
    let f = F::new().await;
    let (order, specimen) = f.order().await;
    let result = f.result(specimen, 0, &f.a).await;
    let result = id(&result["id"]);
    let allowed = ok(api_get(
        f.app.clone(),
        &f.read_only,
        format!("/api/v2/laboratory/results/{result}"),
    )
    .await)
    .await;
    rules(&allowed, "eligible", "eligible");
    let denied = api_post_json(
        f.app.clone(),
        &f.read_only,
        format!("/api/v2/laboratory/results/{result}/verify"),
        json!({}),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let actual = ok(api_get(
        f.app.clone(),
        &f.a,
        format!(
            "/api/v2/laboratory/results/{result}?viewer_id={}",
            Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)
        ),
    )
    .await)
    .await;
    rules(&actual, "own_entry", "own_entry");
    let exact = ok(api_get(
        f.app.clone(),
        &f.a,
        format!("/api/v2/laboratory/orders/{order}"),
    )
    .await)
    .await;
    assert_eq!(exact["status"], "result_entered");
}

#[tokio::test]
async fn compiled_wire_requires_closed_non_null_rule_enums_without_entrant_identity() {
    let document = hms_api::openapi::openapi_value();
    let schemas = &document["components"]["schemas"];
    for (name, fields) in [
        (
            "LabResultListItem",
            vec!["verification_eligibility", "order_verification_eligibility"],
        ),
        ("LabOrderListItem", vec!["order_verification_eligibility"]),
    ] {
        for field in fields {
            assert!(schemas[name]["required"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry == field));
        }
        assert!(schemas[name]["properties"]
            .get("entered_by_user_id")
            .is_none());
    }
    assert_eq!(
        schemas["LabResultVerificationEligibility"]["enum"],
        json!(["eligible", "own_entry", "already_verified", "unavailable"])
    );
    assert_eq!(
        schemas["LabOrderVerificationEligibility"]["enum"],
        json!(["eligible", "own_entry", "no_pending_results", "unavailable"])
    );
    for name in [
        "LabResultVerificationEligibility",
        "LabOrderVerificationEligibility",
    ] {
        assert_eq!(schemas[name]["type"], "string");
    }
}
