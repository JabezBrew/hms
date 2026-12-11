//! Post-original-RED ownership controls with actual router/authentication; unrun.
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
        sqlx::query_scalar("SELECT md5(jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM lab_orders o),'specimens',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM lab_specimens s),'results',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM lab_results r),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_events a WHERE event_type IN ('laboratory.result.verified','laboratory.results.verified')))::text)")
            .fetch_one(&self.app.db_pool().await).await.unwrap()
    }
}

async fn other_patient(f: &Fixture) -> Uuid {
    id(&ok(api_post_json(f.app.clone(), &f.entrant, "/api/v2/patients",
        json!({"first_name":"SyntheticOwnership","last_name":"Fixture","date_of_birth":"1990-01-01","sex":"female"})).await).await["id"])
}

async fn malformed_pending(f: &Fixture, result: Uuid) -> Uuid {
    let other = other_patient(f).await;
    let changed = sqlx::query("UPDATE lab_results SET patient_id=$2,value='SYNTHETIC-FOREIGN-CONTENT' WHERE id=$1 AND verified_at IS NULL")
        .bind(result).bind(other).execute(&f.app.db_pool().await).await.unwrap().rows_affected();
    assert_eq!(changed, 1);
    let malformed: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_results r JOIN lab_orders o ON o.id=r.order_id WHERE r.id=$1 AND r.patient_id<>o.patient_id AND r.verified_at IS NULL)")
        .bind(result).fetch_one(&f.app.db_pool().await).await.unwrap();
    assert!(
        malformed,
        "the imported fixture is actually pending and inconsistent"
    );
    other
}
async fn definite_refusal(
    response: axum::response::Response,
    order_selector: bool,
    forbidden: &[Uuid],
) {
    assert_eq!(
        response.status(),
        if order_selector {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::NOT_FOUND
        }
    );
    let body = json_body(response).await;
    assert_eq!(
        body["error"]["code"],
        if order_selector {
            "lab_verification_unavailable"
        } else {
            "lab_result_not_found"
        }
    );
    let wire = body.to_string();
    assert!(!wire.contains("write_unconfirmed") && !wire.contains("SYNTHETIC-FOREIGN-CONTENT"));
    for identifier in forbidden {
        assert!(
            !wire.contains(&identifier.to_string()),
            "refusal contains no selected or patient identifiers"
        );
    }
}
#[tokio::test]
async fn router_pending_wrong_patient_single_and_both_bulk_selectors_refuse_without_partial_writes()
{
    for selector in ["single", "ids", "order"] {
        let f = Fixture::new().await;
        let (order, specimen) = f.order().await;
        let valid = f.result(specimen, f.tests[0], &f.entrant).await;
        let malformed = f.result(specimen, f.tests[1], &f.entrant).await;
        let other = malformed_pending(&f, malformed).await;
        let before = f.evidence().await;
        let response = if selector == "single" {
            api_post_json(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/results/{malformed}/verify"),
                json!({}),
            )
            .await
        } else {
            api_post_json(
                f.app.clone(),
                &f.reviewer,
                "/api/v2/laboratory/results/bulk-verify",
                if selector == "order" {
                    json!({"order_id":order})
                } else {
                    json!({"result_ids":[valid,malformed]})
                },
            )
            .await
        };
        definite_refusal(
            response,
            selector == "order",
            &[f.patient, other, order, valid, malformed],
        )
        .await;
        assert_eq!(
            f.evidence().await,
            before,
            "every result, parent and verification audit is unchanged"
        );
        sqlx::query("UPDATE lab_results SET patient_id=$2 WHERE id=$1")
            .bind(malformed)
            .bind(f.patient)
            .execute(&f.app.db_pool().await)
            .await
            .unwrap();
        if selector == "single" {
            let saved = ok(api_post_json(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/results/{malformed}/verify"),
                json!({}),
            )
            .await)
            .await;
            assert!(
                saved["status"] == "verified",
                "the same actual authorized reviewer succeeds after only ownership repair"
            );
        } else {
            let saved = ok(api_post_json(
                f.app.clone(),
                &f.reviewer,
                "/api/v2/laboratory/results/bulk-verify",
                if selector == "order" {
                    json!({"order_id":order})
                } else {
                    json!({"result_ids":[valid,malformed]})
                },
            )
            .await)
            .await;
            assert_eq!(saved["verified_count"], 2);
        }
    }
}
#[tokio::test]
async fn router_selected_result_batch_leaves_valid_other_orders_unchanged() {
    let f = Fixture::new().await;
    let (order, specimen) = f.order().await;
    let valid = f.result(specimen, f.tests[0], &f.entrant).await;
    let malformed = f.result(specimen, f.tests[1], &f.entrant).await;
    let (other_order, other_specimen) = f.order().await;
    let other_result = f.result(other_specimen, f.tests[0], &f.entrant).await;
    let other_patient = malformed_pending(&f, malformed).await;
    let before = f.evidence().await;
    let response = api_post_json(
        f.app.clone(),
        &f.reviewer,
        "/api/v2/laboratory/results/bulk-verify",
        json!({"result_ids":[valid,other_result,malformed]}),
    )
    .await;
    definite_refusal(
        response,
        false,
        &[
            f.patient,
            other_patient,
            order,
            other_order,
            valid,
            other_result,
            malformed,
        ],
    )
    .await;
    assert_eq!(f.evidence().await, before);
}
#[tokio::test]
async fn router_lists_search_and_exact_reads_never_surface_a_wrong_patient_result() {
    let f = Fixture::new().await;
    let (order, specimen) = f.order().await;
    let valid = f.result(specimen, f.tests[0], &f.entrant).await;
    let malformed = f.result(specimen, f.tests[1], &f.entrant).await;
    hms_db::search::rebuild_search_index_for_facility(
        &f.app.db_pool().await,
        f.app.state().facility_id(),
    )
    .await
    .unwrap();
    let other_patient = malformed_pending(&f, malformed).await;
    for query in ["Synthetic", "Sy"] {
        let search = ok(api_post_json(
            f.app.clone(),
            &f.reviewer,
            "/api/v2/search/omni",
            json!({"q":query,"types":["laboratory"],"limit":25}),
        )
        .await)
        .await;
        let results = search["groups"]["laboratory"].as_array().unwrap();
        assert!(
            results.iter().any(|row| row["id"] == valid.to_string()),
            "current Omni keeps a valid local result"
        );
        assert!(
            !results.iter().any(|row| row["id"] == malformed.to_string()),
            "both current Omni query branches reject a stale malformed document before rebuilding"
        );
    }

    let response = api_get(
        f.app.clone(),
        &f.reviewer,
        format!("/api/v2/laboratory/results/{malformed}"),
    )
    .await;
    definite_refusal(
        response,
        false,
        &[f.patient, other_patient, order, malformed],
    )
    .await;
    let rows = ok(api_get(
        f.app.clone(),
        &f.reviewer,
        "/api/v2/laboratory/results?limit=100",
    )
    .await)
    .await;
    let search = ok(api_post_json(
        f.app.clone(),
        &f.reviewer,
        "/api/v2/laboratory/results/search",
        json!({"search":order.to_string(),"limit":100}),
    )
    .await)
    .await;
    for page in [rows, search] {
        let page = page.as_array().unwrap();
        assert!(page.len() == 1 && page[0]["id"] == valid.to_string());
        assert_eq!(page[0]["verification_eligibility"], "unavailable");
        assert_eq!(page[0]["order_verification_eligibility"], "unavailable");
        let wire = serde_json::to_string(page).unwrap();
        assert!(
            !wire.contains("SYNTHETIC-FOREIGN-CONTENT")
                && !wire.contains(&other_patient.to_string())
        );
    }
    let exact = ok(api_get(
        f.app.clone(),
        &f.reviewer,
        format!("/api/v2/laboratory/results/{valid}"),
    )
    .await)
    .await;
    assert_eq!(exact["verification_eligibility"], "unavailable");
    assert_eq!(exact["order_verification_eligibility"], "unavailable");
    for parent in [
        ok(api_get(
            f.app.clone(),
            &f.reviewer,
            format!("/api/v2/laboratory/orders/{order}"),
        )
        .await)
        .await,
        ok(api_post_json(
            f.app.clone(),
            &f.reviewer,
            "/api/v2/laboratory/orders/search",
            json!({"search":order.to_string(),"limit":100}),
        )
        .await)
        .await[0]
            .clone(),
    ] {
        assert_eq!(parent["order_verification_eligibility"], "unavailable");
    }
}

#[tokio::test]
async fn router_single_valid_selection_keeps_parent_incomplete_with_off_selector_wrong_patient_result(
) {
    for already_verified in [false, true] {
        let f = Fixture::new().await;
        let (order, specimen) = f.order().await;
        let valid = f.result(specimen, f.tests[0], &f.entrant).await;
        let malformed = f.result(specimen, f.tests[1], &f.entrant).await;
        malformed_pending(&f, malformed).await;
        if already_verified {
            sqlx::query("UPDATE lab_results SET status='verified',verified_at=now(),verified_by_user_id=$2 WHERE id=$1")
                .bind(malformed).bind(Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)).execute(&f.app.db_pool().await).await.unwrap();
        }
        let before: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(malformed)
                .fetch_one(&f.app.db_pool().await)
                .await
                .unwrap();
        let saved = ok(api_post_json(
            f.app.clone(),
            &f.reviewer,
            format!("/api/v2/laboratory/results/{valid}/verify"),
            json!({}),
        )
        .await)
        .await;
        assert_eq!(saved["status"], "verified");
        assert_eq!(saved["verification_eligibility"], "unavailable");
        assert_eq!(saved["order_verification_eligibility"], "unavailable");
        let parent = ok(api_get(
            f.app.clone(),
            &f.reviewer,
            format!("/api/v2/laboratory/orders/{order}"),
        )
        .await)
        .await;
        assert_eq!(parent["status"], "result_entered");
        assert_eq!(parent["order_verification_eligibility"], "unavailable");
        let after: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(malformed)
                .fetch_one(&f.app.db_pool().await)
                .await
                .unwrap();
        assert_eq!(
            before, after,
            "actual single-result review never rewrites the off-selector row"
        );
    }
}

#[tokio::test]
async fn router_foreign_facility_child_is_never_a_silently_excluded_whole_order_candidate() {
    for mode in [
        "single_bad",
        "ids_mixed",
        "whole_mixed",
        "whole_only_foreign",
        "whole_verified_foreign",
        "single_pending",
        "single_verified",
    ] {
        let f = Fixture::new().await;
        let (order, specimen) = f.order().await;
        let valid = f.result(specimen, f.tests[0], &f.entrant).await;
        let foreign = f.result(specimen, f.tests[1], &f.entrant).await;
        let foreign_facility = Uuid::new_v4();
        let pool = f.app.db_pool().await;
        let created=sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) SELECT $1,$2,'Synthetic foreign facility',deployment_profile FROM facilities WHERE id=$3")
            .bind(foreign_facility).bind(format!("SYNTHETIC-{}",foreign_facility.simple())).bind(f.app.state().facility_id()).execute(&pool).await.unwrap().rows_affected();
        assert_eq!(created, 1);
        let changed = sqlx::query(
            "UPDATE lab_results SET facility_id=$2 WHERE id=$1 AND verified_at IS NULL",
        )
        .bind(foreign)
        .bind(foreign_facility)
        .execute(&pool)
        .await
        .unwrap()
        .rows_affected();
        assert_eq!(changed, 1);
        let actual:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_results r JOIN lab_orders o ON o.id=r.order_id WHERE r.id=$1 AND r.facility_id<>o.facility_id AND r.patient_id=o.patient_id AND r.verified_at IS NULL)")
            .bind(foreign).fetch_one(&pool).await.unwrap();
        assert!(actual,"actual second facility and independent foreign keys retain the intended malformed child");
        if mode == "single_verified" || mode == "whole_verified_foreign" {
            sqlx::query("UPDATE lab_results SET status='verified',verified_at=now(),verified_by_user_id=$2 WHERE id=$1")
                .bind(foreign).bind(Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)).execute(&pool).await.unwrap();
        }
        if mode == "whole_only_foreign" {
            let saved = ok(api_post_json(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/results/{valid}/verify"),
                json!({}),
            )
            .await)
            .await;
            assert_eq!(saved["status"], "verified");
        }
        let before = f.evidence().await;
        let foreign_before: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(foreign)
                .fetch_one(&pool)
                .await
                .unwrap();
        if mode.starts_with("single_") && mode != "single_bad" {
            let saved = ok(api_post_json(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/results/{valid}/verify"),
                json!({}),
            )
            .await)
            .await;
            assert_eq!(saved["status"], "verified");
            assert_eq!(saved["order_verification_eligibility"], "unavailable");
            let parent = ok(api_get(
                f.app.clone(),
                &f.reviewer,
                format!("/api/v2/laboratory/orders/{order}"),
            )
            .await)
            .await;
            assert_eq!(parent["status"], "result_entered");
            assert_eq!(parent["order_verification_eligibility"], "unavailable");
        } else {
            let response = if mode == "single_bad" {
                api_post_json(
                    f.app.clone(),
                    &f.reviewer,
                    format!("/api/v2/laboratory/results/{foreign}/verify"),
                    json!({}),
                )
                .await
            } else {
                api_post_json(
                    f.app.clone(),
                    &f.reviewer,
                    "/api/v2/laboratory/results/bulk-verify",
                    if mode.starts_with("whole") {
                        json!({"order_id":order})
                    } else {
                        json!({"result_ids":[valid,foreign]})
                    },
                )
                .await
            };
            definite_refusal(
                response,
                mode.starts_with("whole"),
                &[
                    f.patient,
                    f.app.state().facility_id(),
                    foreign_facility,
                    order,
                    valid,
                    foreign,
                ],
            )
            .await;
            assert_eq!(
                f.evidence().await,
                before,
                "actual router refusal cannot verify a local prefix or change the foreign row"
            );
        }
        let foreign_after: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(foreign)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(foreign_before, foreign_after);
    }
}

#[tokio::test]
async fn router_refuses_mismatched_specimen_reads_and_result_entry_without_writes() {
    let f = Fixture::new().await;
    let (order, specimen) = f.order().await;
    let (valid_order, valid_specimen) = f.order().await;
    let other = other_patient(&f).await;
    let changed = sqlx::query("UPDATE lab_specimens SET patient_id=$2 WHERE id=$1")
        .bind(specimen)
        .bind(other)
        .execute(&f.app.db_pool().await)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(changed, 1);
    let before = f.evidence().await;

    let specimens =
        ok(api_get(f.app.clone(), &f.reviewer, "/api/v2/laboratory/specimens").await).await;
    assert_eq!(specimens.as_array().unwrap().len(), 1);
    assert_eq!(specimens[0]["id"], valid_specimen.to_string());
    for (order_id, expected) in [(order, 0), (valid_order, 1)] {
        let detail = ok(api_get(
            f.app.clone(),
            &f.reviewer,
            format!("/api/v2/laboratory/orders/{order_id}"),
        )
        .await)
        .await;
        assert_eq!(detail["specimens"].as_array().unwrap().len(), expected);
    }
    let responses = [
        api_get(f.app.clone(), &f.reviewer, format!("/api/v2/laboratory/specimens/{specimen}")).await,
        api_post_json(f.app.clone(), &f.entrant, format!("/api/v2/laboratory/specimens/{specimen}/receive"), json!({})).await,
        api_post_json(f.app.clone(), &f.entrant, "/api/v2/laboratory/results",
            json!({"specimen_id":specimen,"test_id":f.tests[0],"value":"Synthetic wrong specimen"})).await,
        api_post_json(f.app.clone(), &f.entrant, "/api/v2/laboratory/results/bulk",
            json!({"specimen_id":specimen,"order_id":order,"results":[{"test_id":f.tests[1],"value":"Synthetic wrong specimen"}]})).await,
    ];
    for response in responses {
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            json_body(response).await["error"]["code"],
            "specimen_not_found"
        );
    }
    assert_eq!(f.evidence().await, before);
}

#[tokio::test]
async fn router_cancellation_stops_result_publication_and_review() {
    let f = Fixture::new().await;
    let (order, specimen) = f.order().await;
    let result = f.result(specimen, f.tests[0], &f.entrant).await;
    let cancelled = ok(api_post_json(
        f.app.clone(),
        &f.entrant,
        format!("/api/v2/laboratory/orders/{order}/cancel"),
        json!({"cancellation_reason":"Synthetic cancellation"}),
    )
    .await)
    .await;
    assert_eq!(cancelled["status"], "cancelled");
    assert_eq!(cancelled["order_verification_eligibility"], "unavailable");
    let before = f.evidence().await;

    for (path, input) in [
        (
            "/api/v2/laboratory/results",
            json!({"specimen_id":specimen,"test_id":f.tests[1],"value":"Synthetic late result"}),
        ),
        (
            "/api/v2/laboratory/results/bulk",
            json!({"specimen_id":specimen,"order_id":order,"results":[{"test_id":f.tests[1],"value":"Synthetic late result"}]}),
        ),
    ] {
        let response = api_post_json(f.app.clone(), &f.entrant, path, input).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
    }
    for (path, selection) in [
        (
            format!("/api/v2/laboratory/results/{result}/verify"),
            json!({}),
        ),
        (
            "/api/v2/laboratory/results/bulk-verify".to_string(),
            json!({"result_ids":[result]}),
        ),
        (
            "/api/v2/laboratory/results/bulk-verify".to_string(),
            json!({"order_id":order}),
        ),
    ] {
        definite_refusal(
            api_post_json(f.app.clone(), &f.reviewer, path, selection).await,
            true,
            &[order, specimen, result],
        )
        .await;
    }
    assert_eq!(f.evidence().await, before);
}
