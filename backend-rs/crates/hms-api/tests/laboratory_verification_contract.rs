//! Real router/authentication controls; execution is queued with the coordinator.
mod support;
use support::*;

async fn ok(response: axum::response::Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    json_body(response).await["data"].clone()
}

fn id(value: &Value) -> Uuid {
    Uuid::parse_str(value.as_str().unwrap()).unwrap()
}

struct Fixture {
    app: TestApp,
    entrant: Actor,
    reviewer: Actor,
    patient: Uuid,
    tests: Vec<Uuid>,
}

impl Fixture {
    async fn new() -> Self {
        let app = app().await;
        let other = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
        for permission in [
            PermissionCode::LaboratoryOrderManage,
            PermissionCode::LaboratoryResultVerify,
            PermissionCode::PatientDemographicsView,
        ] {
            grant_test_permission(&app, other, permission).await;
        }
        grant_test_feature(&app, other, FeatureKey::Laboratory).await;
        for user in [other, Uuid::from_u128(hms_db::provision::OWNER_USER_ID)] {
            grant_test_patient_visibility(&app, user, PatientDataVisibility::Demographics).await;
            grant_test_patient_visibility(&app, user, PatientDataVisibility::Laboratory).await;
        }
        // The existing helper completes actual password/factor HTTP ceremonies.
        let entrant = Actor::login(&app, "owner@hms.local").await;
        let reviewer = Actor::login(&app, "limited@hms.local").await;
        let patient = id(
            &ok(api_get(app.clone(), &entrant, "/api/v2/patients?limit=1").await).await[0]["id"],
        );
        let pool = app.db_pool().await;
        let mut tests = Vec::new();
        for _ in 0..2 {
            let test = Uuid::new_v4();
            sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic verification test','blood')")
                .bind(test).bind(app.state().facility_id()).bind(test.to_string()).execute(&pool).await.unwrap();
            tests.push(test);
        }
        Self {
            app,
            entrant,
            reviewer,
            patient,
            tests,
        }
    }

    async fn order(&self) -> (Uuid, Uuid) {
        let order = ok(api_post_json(self.app.clone(), &self.entrant, "/api/v2/laboratory/orders",
            json!({"patient_id":self.patient,"test_ids":self.tests,"panel_ids":[],"priority":"routine"})).await).await;
        let order = id(&order["id"]);
        let specimen = ok(api_post_json(
            self.app.clone(),
            &self.entrant,
            "/api/v2/laboratory/specimens",
            json!({"order_id":order,"specimen_type":"blood"}),
        )
        .await)
        .await;
        let specimen = id(&specimen["id"]);
        for path in [
            format!("/api/v2/laboratory/orders/{order}/collect"),
            format!("/api/v2/laboratory/specimens/{specimen}/receive"),
            format!("/api/v2/laboratory/orders/{order}/start-processing"),
        ] {
            ok(api_post_json(self.app.clone(), &self.entrant, path, json!({})).await).await;
        }
        (order, specimen)
    }

    async fn result(&self, specimen: Uuid, test: Uuid, actor: &Actor) -> Uuid {
        id(&ok(api_post_json(self.app.clone(), actor, "/api/v2/laboratory/results",
            json!({"specimen_id":specimen,"test_id":test,"value":"Synthetic observation","unit":"entered-unit"})).await).await["id"])
    }

    async fn status(&self, order: Uuid) -> Value {
        ok(api_get(
            self.app.clone(),
            &self.entrant,
            format!("/api/v2/laboratory/orders/{order}"),
        )
        .await)
        .await["status"]
            .clone()
    }

    async fn evidence(&self) -> String {
        sqlx::query_scalar("SELECT md5(jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM lab_orders o),'results',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM lab_results r),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_events a WHERE event_type IN ('laboratory.result.verified','laboratory.results.verified')))::text)")
            .fetch_one(&self.app.db_pool().await).await.unwrap()
    }
}

async fn definite_self_refusal(response: axum::response::Response) {
    assert_eq!(
        response.status(),
        StatusCode::FORBIDDEN,
        "RED: authorized entrant receives a definite self-verification refusal"
    );
    let body = json_body(response).await;
    assert_eq!(body["error"]["code"], "lab_result_self_verification_denied");
}

#[tokio::test]
async fn order_detail_only_projects_the_last_verified_value_for_this_patient_and_exact_test() {
    let mut f = Fixture::new().await;
    let patient = f.patient;
    let test = f.tests[0];
    let mut last_match = Value::Null;
    // The fixture creates two tests with identical names and different IDs.
    // Verify both, repeat the first, then verify it for another patient.
    for index in 0..3 {
        if index == 2 {
            f.patient = [
                hms_db::provision::PATIENT_ONE_ID,
                hms_db::provision::PATIENT_TWO_ID,
            ]
            .into_iter()
            .map(Uuid::from_u128)
            .find(|other| *other != patient)
            .unwrap();
        }
        let (_, specimen) = f.order().await;
        for &test_id in &f.tests {
            let result = f.result(specimen, test_id, &f.entrant).await;
            let verified = ok(api_post_json(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/results/{result}/verify"),
                json!({}),
            )
            .await)
            .await;
            if index == 1 && test_id == test {
                last_match = verified;
            }
        }
    }
    f.patient = patient;
    f.tests.truncate(1);
    let (_, pending) = f.order().await;
    let pending_result = f.result(pending, test, &f.entrant).await;
    let (order, _) = f.order().await;
    let path = format!("/api/v2/laboratory/orders/{order}");
    for verify_after_order in [false, true] {
        if verify_after_order {
            ok(api_post_json(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/results/{pending_result}/verify"),
                json!({}),
            )
            .await)
            .await;
        }
        let detail = ok(api_get(f.app.clone(), &f.reviewer, &path).await).await;
        let prior = &detail["patient_context"]["prior_results"];
        assert!(
            prior
                == &json!([{
                    "test_id":test,
                    "value":last_match["value"],
                    "unit":last_match["unit"],
                    "verified_at":last_match["verified_at"]
                }])
        );
    }
}

#[tokio::test]
async fn router_single_verification_refuses_entrant_and_allows_a_distinct_authorized_reviewer() {
    let f = Fixture::new().await;
    let (_order, specimen) = f.order().await;
    let result = f.result(specimen, f.tests[0], &f.entrant).await;
    let before = f.evidence().await;
    definite_self_refusal(
        api_post_json(
            f.app.clone(),
            &f.entrant,
            format!("/api/v2/laboratory/results/{result}/verify"),
            json!({}),
        )
        .await,
    )
    .await;
    assert!(
        before == f.evidence().await,
        "definite denial leaves business evidence exact"
    );
    let saved = ok(api_post_json(
        f.app.clone(),
        &f.reviewer,
        format!("/api/v2/laboratory/results/{result}/verify"),
        json!({}),
    )
    .await)
    .await;
    assert!(saved["status"] == "verified" && saved["unit"] == "entered-unit");
}

#[tokio::test]
async fn router_both_bulk_selectors_refuse_mixed_entrants_without_partial_verification() {
    for by_order in [false, true] {
        let f = Fixture::new().await;
        let (order, specimen) = f.order().await;
        let own = f.result(specimen, f.tests[0], &f.entrant).await;
        let other = f.result(specimen, f.tests[1], &f.reviewer).await;
        let before = f.evidence().await;
        let payload = if by_order {
            json!({"order_id":order})
        } else {
            json!({"result_ids":[other,own]})
        };
        definite_self_refusal(
            api_post_json(
                f.app.clone(),
                &f.entrant,
                "/api/v2/laboratory/results/bulk-verify",
                payload,
            )
            .await,
        )
        .await;
        assert!(
            before == f.evidence().await,
            "all candidates, parents and verification audits stay exact"
        );
    }
}

#[tokio::test]
async fn router_single_and_bulk_require_all_ordered_results_before_completing_an_order() {
    for mode in ["single", "ids", "order"] {
        let f = Fixture::new().await;
        let (order, specimen) = f.order().await;
        for index in 0..2 {
            let result = f.result(specimen, f.tests[index], &f.entrant).await;
            if mode == "single" {
                ok(api_post_json(
                    f.app.clone(),
                    &f.reviewer,
                    format!("/api/v2/laboratory/results/{result}/verify"),
                    json!({}),
                )
                .await)
                .await;
            } else {
                let payload = if mode == "order" {
                    json!({"order_id":order})
                } else {
                    json!({"result_ids":[result]})
                };
                let saved = ok(api_post_json(
                    f.app.clone(),
                    &f.reviewer,
                    "/api/v2/laboratory/results/bulk-verify",
                    payload,
                )
                .await)
                .await;
                assert_eq!(saved["verified_count"], 1);
            }
            assert_eq!(
                f.status(order).await,
                if index == 0 {
                    "result_entered"
                } else {
                    "verified"
                },
                "RED: verified rows do not supply a missing required test result"
            );
        }
    }
}
