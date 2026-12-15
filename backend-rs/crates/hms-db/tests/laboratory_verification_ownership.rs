//! Post-original-RED ownership regressions; production repository interfaces, unrun.
use hms_db::{
    laboratory::{self, NewLabOrder, NewLabResult, NewSpecimen},
    test_support::TestDb,
};
use hms_domain::laboratory::LabPriority;
use uuid::Uuid;

struct Fixture {
    db: TestDb,
    patient: Uuid,
    tests: Vec<Uuid>,
}

impl Fixture {
    async fn new() -> Self {
        let db = TestDb::hospital().await.expect("isolated Docker fixture");
        let patient = db
            .scenario("lab-verification")
            .registered_patient()
            .await
            .unwrap()
            .id;
        let mut tests = Vec::new();
        for _ in 0..3 {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic verification test','blood')")
                .bind(id).bind(db.facility_id()).bind(id.to_string()).execute(db.pool()).await.unwrap();
            tests.push(id);
        }
        Self { db, patient, tests }
    }

    fn entrant(&self) -> Uuid {
        self.db.owner_user_id()
    }
    fn verifier(&self) -> Uuid {
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)
    }

    async fn order(&self, tests: &[Uuid]) -> Uuid {
        laboratory::create_order(
            self.db.pool(),
            NewLabOrder {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                patient_id: self.patient,
                encounter_id: None,
                visit_id: None,
                test_ids: tests.to_vec(),
                panel_ids: vec![],
                priority: LabPriority::Routine,
                actor_user_id: self.entrant(),
            },
        )
        .await
        .unwrap()
        .id
    }

    async fn result(&self, order: Uuid, test: Uuid, entrant: Uuid) -> Uuid {
        let specimen = laboratory::create_specimen(
            self.db.pool(),
            NewSpecimen {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                order_id: order,
                patient_id: self.patient,
                specimen_type: "blood".into(),
                actor_user_id: entrant,
            },
        )
        .await
        .unwrap();
        laboratory::create_result(
            self.db.pool(),
            NewLabResult {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                order_id: order,
                specimen_id: specimen.id,
                patient_id: self.patient,
                test_id: test,
                value: "Synthetic observation".into(),
                unit: Some("entered-unit".into()),
                actor_user_id: entrant,
            },
        )
        .await
        .unwrap()
        .id
    }

    async fn status(&self, order: Uuid) -> String {
        sqlx::query_scalar("SELECT status FROM lab_orders WHERE id=$1")
            .bind(order)
            .fetch_one(self.db.pool())
            .await
            .unwrap()
    }

    async fn evidence(&self) -> String {
        // Only a scalar fingerprint leaves the database; no clinical body is logged.
        sqlx::query_scalar("SELECT md5(jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM lab_orders o),'results',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM lab_results r),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_events a))::text)")
            .fetch_one(self.db.pool()).await.unwrap()
    }
}

async fn malformed_pending(f: &Fixture, result: Uuid) -> Uuid {
    let other =
        f.db.scenario("verification-pending-foreign-owner")
            .registered_patient()
            .await
            .unwrap()
            .id;
    let changed =
        sqlx::query("UPDATE lab_results SET patient_id=$2 WHERE id=$1 AND verified_at IS NULL")
            .bind(result)
            .bind(other)
            .execute(f.db.pool())
            .await
            .unwrap()
            .rows_affected();
    assert_eq!(changed, 1);
    let malformed: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_results r JOIN lab_orders o ON o.id=r.order_id WHERE r.id=$1 AND r.patient_id<>o.patient_id AND r.verified_at IS NULL)")
        .bind(result).fetch_one(f.db.pool()).await.unwrap();
    assert!(
        malformed,
        "fixture retains the actual pending ownership mismatch"
    );
    other
}

#[tokio::test]
async fn pending_wrong_patient_candidates_refuse_every_selector_before_any_mutation() {
    for selector in ["single", "ids", "order"] {
        let f = Fixture::new().await;
        let order = f.order(&f.tests[..2]).await;
        let valid = f.result(order, f.tests[0], f.entrant()).await;
        let malformed = f.result(order, f.tests[1], f.entrant()).await;
        malformed_pending(&f, malformed).await;
        let before = f.evidence().await;
        let selected_result_ids = [valid, malformed];
        let error = if selector == "single" {
            laboratory::verify_result(f.db.pool(), f.db.facility_id(), malformed, f.verifier())
                .await
                .err()
                .expect("pending ownership mismatch must refuse before mutation")
        } else {
            laboratory::verify_results(
                f.db.pool(),
                f.db.facility_id(),
                (selector == "order").then_some(order),
                if selector == "ids" {
                    &selected_result_ids
                } else {
                    &[]
                },
                f.verifier(),
            )
            .await
            .err()
            .expect("pending ownership mismatch must refuse before mutation")
        };
        assert!(
            error.to_string() == "The selected results could not be verified.",
            "ownership is a definite whole-batch refusal"
        );
        assert_eq!(
            f.evidence().await,
            before,
            "no result, parent or verification audit changes"
        );
        assert_eq!(
            error.to_string(),
            "The selected results could not be verified."
        );
        // The exact same live public repository call works after fixing only the
        // synthetic imported ownership, ruling out an unrelated setup failure.
        sqlx::query("UPDATE lab_results SET patient_id=$2 WHERE id=$1")
            .bind(malformed)
            .bind(f.patient)
            .execute(f.db.pool())
            .await
            .unwrap();
        if selector == "single" {
            assert!(laboratory::verify_result(
                f.db.pool(),
                f.db.facility_id(),
                malformed,
                f.verifier()
            )
            .await
            .unwrap()
            .unwrap()
            .verified_at
            .is_some());
        } else {
            let ids = [valid, malformed];
            assert_eq!(
                laboratory::verify_results(
                    f.db.pool(),
                    f.db.facility_id(),
                    (selector == "order").then_some(order),
                    if selector == "ids" { &ids } else { &[] },
                    f.verifier()
                )
                .await
                .unwrap(),
                2
            );
        }
    }
}

#[tokio::test]
async fn selected_result_batch_refuses_valid_other_orders_atomically_with_a_malformed_candidate() {
    let f = Fixture::new().await;
    let first = f.order(&f.tests[..2]).await;
    let valid = f.result(first, f.tests[0], f.entrant()).await;
    let malformed = f.result(first, f.tests[1], f.entrant()).await;
    let other = f.order(&f.tests[2..]).await;
    let other_result = f.result(other, f.tests[2], f.entrant()).await;
    malformed_pending(&f, malformed).await;
    for selected in [
        [valid, other_result, malformed],
        [malformed, other_result, valid],
    ] {
        let before = f.evidence().await;
        let error = laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            None,
            &selected,
            f.verifier(),
        )
        .await
        .err()
        .expect("pending ownership mismatch must refuse before mutation");
        assert!(error.to_string() == "The selected results could not be verified.");
        assert_eq!(
            f.evidence().await,
            before,
            "all local parents and every selected valid result remain unchanged"
        );
    }
}

#[tokio::test]
async fn viewer_reads_hide_inconsistent_rows_and_mark_the_complete_pending_scope_unavailable() {
    use hms_domain::laboratory::{
        LabOrderVerificationEligibility as O, LabResultVerificationEligibility as R,
    };
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..2]).await;
    let valid = f.result(order, f.tests[0], f.entrant()).await;
    let malformed = f.result(order, f.tests[1], f.entrant()).await;
    let other_patient = malformed_pending(&f, malformed).await;
    assert!(
        laboratory::get_result_context(f.db.pool(), f.db.facility_id(), malformed)
            .await
            .unwrap()
            .is_none()
    );
    assert!(laboratory::get_result_by_id_for_viewer(
        f.db.pool(),
        f.db.facility_id(),
        malformed,
        f.verifier()
    )
    .await
    .unwrap()
    .is_none());
    let historical = laboratory::get_result_by_id(f.db.pool(), f.db.facility_id(), malformed)
        .await
        .unwrap()
        .unwrap();
    assert!(
        historical.patient_id == other_patient,
        "trusted compatibility read does not relabel a foreign row as the parent patient"
    );
    assert_eq!(historical.verification_eligibility, R::Unavailable);
    assert_eq!(historical.order_verification_eligibility, O::Unavailable);
    assert_eq!(
        historical.ordered_definition.state,
        hms_domain::laboratory::LabOrderedDefinitionState::LegacyUnknown
    );
    for search in [None, Some(order.to_string())] {
        let rows = laboratory::list_results_for_viewer(
            f.db.pool(),
            f.db.facility_id(),
            None,
            100,
            laboratory::LabResultListFilters {
                search,
                ..Default::default()
            },
            f.verifier(),
        )
        .await
        .unwrap();
        assert!(
            rows.len() == 1 && rows[0].id == valid,
            "malformed rows cannot enter a viewer page or search"
        );
        assert_eq!(rows[0].verification_eligibility, R::Unavailable);
        assert_eq!(rows[0].order_verification_eligibility, O::Unavailable);
    }
    let parent = laboratory::get_order_by_id_for_viewer(
        f.db.pool(),
        f.db.facility_id(),
        order,
        f.verifier(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        parent.order_verification_eligibility,
        O::Unavailable,
        "off-page malformed pending ownership is never silently counted as eligible"
    );
}

#[tokio::test]
async fn current_chronicle_and_normal_omni_rebuild_exclude_inconsistent_patient_ownership() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..2]).await;
    let valid = f.result(order, f.tests[0], f.entrant()).await;
    let malformed = f.result(order, f.tests[1], f.entrant()).await;
    hms_db::search::rebuild_search_index_for_facility(f.db.pool(), f.db.facility_id())
        .await
        .unwrap();
    let was_indexed: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM search_documents WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$2 AND metadata->>'source_table'='lab_results')")
        .bind(f.db.facility_id()).bind(malformed).fetch_one(f.db.pool()).await.unwrap();
    assert!(
        was_indexed,
        "normal rebuild indexes the valid preimage before malformed ownership"
    );
    let other_patient = malformed_pending(&f, malformed).await;
    for query in ["Synthetic", "Sy"] {
        let results = hms_db::search::omni_search(
            f.db.pool(),
            hms_db::search::OmniSearchFilters {
                facility_id: f.db.facility_id(),
                user_id: f.verifier(),
                query: Some(query.into()),
                types: vec![hms_domain::search::SearchResourceType::Laboratory],
                limit_per_group: 25,
                permission_codes: vec![
                    hms_domain::deployment::PermissionCode::PatientDemographicsView,
                    hms_domain::deployment::PermissionCode::LaboratoryResultVerify,
                    hms_domain::deployment::PermissionCode::LaboratoryOrderManage,
                ],
                feature_keys: vec![hms_domain::deployment::FeatureKey::Laboratory],
                patient_visibility: vec![hms_domain::auth::PatientDataVisibility::Demographics],
            },
        )
        .await
        .unwrap();
        assert!(
            results.groups.laboratory.iter().any(|row| row.id == valid),
            "current search keeps a valid local result"
        );
        assert!(
            !results
                .groups
                .laboratory
                .iter()
                .any(|row| row.id == malformed),
            "both actual query branches reject the stale imported document before rebuild"
        );
    }

    for patient_id in [f.patient, other_patient] {
        let patient = hms_db::patients::get_patient(f.db.pool(), f.db.facility_id(), patient_id)
            .await
            .unwrap()
            .unwrap();
        let filters = hms_db::clinical::ChronicleTimelineFilters {
            include_unverified_lab_values: true,
            entry_type: Some("lab_result".into()),
            ..Default::default()
        };
        let startup = hms_db::clinical::patient_chronicle_startup_for_patient(
            f.db.pool(),
            &patient,
            20,
            20,
            None,
            filters.clone(),
        )
        .await
        .unwrap();
        let paged = hms_db::clinical::patient_chronicle_timeline(
            f.db.pool(),
            f.db.facility_id(),
            patient_id,
            None,
            20,
            filters,
        )
        .await
        .unwrap();
        assert!(
            !startup.lab_results.iter().any(|row| row.id == malformed),
            "startup lab summary excludes inconsistent ownership"
        );
        assert!(
            !startup
                .timeline_entries
                .iter()
                .any(|row| row.entry_id == malformed)
                && !paged.iter().any(|row| row.entry_id == malformed),
            "neither patient timeline borrows the inconsistent clinical row"
        );
        if patient_id == f.patient {
            assert!(
                startup.lab_results.iter().any(|row| row.id == valid)
                    && startup
                        .timeline_entries
                        .iter()
                        .any(|row| row.entry_id == valid)
                    && paged.iter().any(|row| row.entry_id == valid),
                "valid local rows remain visible in every current clinical projection"
            );
        }
    }
    hms_db::search::rebuild_search_index_for_facility(f.db.pool(), f.db.facility_id())
        .await
        .unwrap();
    let (valid_indexed, malformed_indexed): (bool,bool) = sqlx::query_as("SELECT EXISTS(SELECT 1 FROM search_documents WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$2 AND metadata->>'source_table'='lab_results'), EXISTS(SELECT 1 FROM search_documents WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$3 AND metadata->>'source_table'='lab_results')")
        .bind(f.db.facility_id()).bind(valid).bind(malformed).fetch_one(f.db.pool()).await.unwrap();
    assert!(
        valid_indexed && !malformed_indexed,
        "normal rebuild removes the former malformed document and preserves the valid one"
    );
}

#[tokio::test]
async fn selecting_only_a_valid_result_never_uses_a_wrong_patient_required_result_for_completion() {
    use hms_domain::laboratory::{
        LabOrderVerificationEligibility as O, LabResultVerificationEligibility as R,
    };
    for already_verified in [false, true] {
        let f = Fixture::new().await;
        let order = f.order(&f.tests[..2]).await;
        let valid = f.result(order, f.tests[0], f.entrant()).await;
        let malformed = f.result(order, f.tests[1], f.entrant()).await;
        malformed_pending(&f, malformed).await;
        if already_verified {
            sqlx::query("UPDATE lab_results SET status='verified',verified_at=now(),verified_by_user_id=$2 WHERE id=$1")
                .bind(malformed).bind(f.verifier()).execute(f.db.pool()).await.unwrap();
        }
        let original: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(malformed)
                .fetch_one(f.db.pool())
                .await
                .unwrap();
        let saved = laboratory::verify_result(f.db.pool(), f.db.facility_id(), valid, f.verifier())
            .await
            .unwrap()
            .unwrap();
        assert!(
            saved.verified_at.is_some(),
            "a valid exact selection keeps its original single-result purpose"
        );
        assert_eq!(saved.verification_eligibility, R::Unavailable);
        assert_eq!(saved.order_verification_eligibility, O::Unavailable);
        assert_eq!(f.status(order).await, "result_entered", "a mismatched required-test result cannot supply completion, pending or already verified");
        let after: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(malformed)
                .fetch_one(f.db.pool())
                .await
                .unwrap();
        assert_eq!(
            original, after,
            "the off-selector malformed row remains exact"
        );
        let parent = laboratory::get_order_by_id_for_viewer(
            f.db.pool(),
            f.db.facility_id(),
            order,
            f.verifier(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(parent.order_verification_eligibility, O::Unavailable);
    }
}

#[tokio::test]
async fn foreign_facility_selected_children_refuse_atomically_without_widening_valid_single_selection(
) {
    for mode in [
        "single_bad",
        "ids_mixed",
        "whole_mixed",
        "whole_only_foreign",
        "single_pending",
        "single_verified",
    ] {
        let f = Fixture::new().await;
        let order = f.order(&f.tests[..2]).await;
        let valid = f.result(order, f.tests[0], f.entrant()).await;
        let foreign = f.result(order, f.tests[1], f.entrant()).await;
        let foreign_facility = Uuid::new_v4();
        let created=sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) SELECT $1,$2,'Synthetic foreign facility',deployment_profile FROM facilities WHERE id=$3")
            .bind(foreign_facility).bind(format!("SYNTHETIC-{}",foreign_facility.simple())).bind(f.db.facility_id()).execute(f.db.pool()).await.unwrap().rows_affected();
        assert_eq!(created, 1);
        let changed = sqlx::query(
            "UPDATE lab_results SET facility_id=$2 WHERE id=$1 AND verified_at IS NULL",
        )
        .bind(foreign)
        .bind(foreign_facility)
        .execute(f.db.pool())
        .await
        .unwrap()
        .rows_affected();
        assert_eq!(changed, 1);
        let actual:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_results r JOIN lab_orders o ON o.id=r.order_id WHERE r.id=$1 AND r.facility_id<>o.facility_id AND r.patient_id=o.patient_id AND r.verified_at IS NULL)")
            .bind(foreign).fetch_one(f.db.pool()).await.unwrap();
        assert!(
            actual,
            "fixture changes only child facility, retaining the same local parent and patient"
        );
        if mode == "single_verified" {
            sqlx::query("UPDATE lab_results SET status='verified',verified_at=now(),verified_by_user_id=$2 WHERE id=$1")
                .bind(foreign).bind(f.verifier()).execute(f.db.pool()).await.unwrap();
        }
        if mode == "whole_only_foreign" {
            assert!(laboratory::verify_result(
                f.db.pool(),
                f.db.facility_id(),
                valid,
                f.verifier()
            )
            .await
            .unwrap()
            .unwrap()
            .verified_at
            .is_some());
        }
        let before = f.evidence().await;
        let foreign_before: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(foreign)
                .fetch_one(f.db.pool())
                .await
                .unwrap();
        if mode.starts_with("single_") && mode != "single_bad" {
            let saved =
                laboratory::verify_result(f.db.pool(), f.db.facility_id(), valid, f.verifier())
                    .await
                    .unwrap()
                    .unwrap();
            assert!(saved.verified_at.is_some());
            assert_eq!(
                saved.order_verification_eligibility,
                hms_domain::laboratory::LabOrderVerificationEligibility::Unavailable
            );
            assert_eq!(
                f.status(order).await,
                "result_entered",
                "a foreign-facility row never supplies required-test completion"
            );
        } else {
            let error = if mode == "single_bad" {
                laboratory::verify_result(f.db.pool(), f.db.facility_id(), foreign, f.verifier())
                    .await
                    .err()
                    .expect("explicit malformed result must be refused")
            } else {
                let ids = [valid, foreign];
                laboratory::verify_results(
                    f.db.pool(),
                    f.db.facility_id(),
                    mode.starts_with("whole").then_some(order),
                    if mode == "ids_mixed" { &ids } else { &[] },
                    f.verifier(),
                )
                .await
                .err()
                .expect(
                    "the whole selected batch must refuse, including foreign-only pending children",
                )
            };
            assert_eq!(
                error.to_string(),
                "The selected results could not be verified."
            );
            assert_eq!(
                f.evidence().await,
                before,
                "valid local prefix, foreign child, parent and verification audits remain exact"
            );
        }
        let foreign_after: String =
            sqlx::query_scalar("SELECT md5(to_jsonb(r)::text) FROM lab_results r WHERE id=$1")
                .bind(foreign)
                .fetch_one(f.db.pool())
                .await
                .unwrap();
        assert_eq!(foreign_before, foreign_after);
    }
}

#[tokio::test]
async fn chronicle_reported_result_keeps_specimen_order_and_distinct_pending_tests() {
    use chrono::{DateTime, Utc};
    use hms_db::clinical::{
        patient_chronicle_startup_for_patient, patient_chronicle_timeline, ChronicleTimelineFilters,
    };
    let f = Fixture::new().await;
    let order = f.order(&f.tests).await;
    let result = f.result(order, f.tests[0], f.entrant()).await;
    let preliminary = f.result(order, f.tests[0], f.entrant()).await;
    let patient = hms_db::patients::get_patient(f.db.pool(), f.db.facility_id(), f.patient)
        .await
        .unwrap()
        .unwrap();
    let noon = Uuid::new_v4();
    sqlx::query("INSERT INTO clinical_notes(id,facility_id,patient_id,note_type,title,body,status,created_at) VALUES
        ($1,$2,$3,'doctor_note','Synthetic midday note','Synthetic midday narrative','signed','2026-12-15 12:00Z')")
        .bind(noon).bind(f.db.facility_id()).bind(f.patient).execute(f.db.pool()).await.unwrap();
    sqlx::query("UPDATE lab_orders SET ordered_at='2026-12-15 08:00Z' WHERE id=$1")
        .bind(order)
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE lab_specimens SET collected_at=CASE WHEN id=(SELECT specimen_id FROM lab_results WHERE id=$1) THEN '2026-12-15 09:00Z'::timestamptz ELSE '2026-12-15 09:30Z'::timestamptz END WHERE order_id=$2")
        .bind(result).bind(order).execute(f.db.pool()).await.unwrap();
    sqlx::query("UPDATE lab_results SET entered_at='2026-12-15 10:00Z',status='verified',verified_at='2026-12-15 14:00Z',verified_by_user_id=$2 WHERE id=$1")
        .bind(result).bind(f.verifier()).execute(f.db.pool()).await.unwrap();
    sqlx::query("UPDATE lab_results SET entered_at='2026-12-15 11:00Z',value='Synthetic unreleased value' WHERE id=$1")
        .bind(preliminary).execute(f.db.pool()).await.unwrap();
    let startup = patient_chronicle_startup_for_patient(
        f.db.pool(),
        &patient,
        5,
        20,
        None,
        ChronicleTimelineFilters::default(),
    )
    .await
    .unwrap();
    assert_eq!(startup.lab_results.len(), 1);
    assert_eq!(startup.lab_results[0].id, result);
    let timeline = patient_chronicle_timeline(
        f.db.pool(),
        f.db.facility_id(),
        f.patient,
        None,
        20,
        ChronicleTimelineFilters::default(),
    )
    .await
    .unwrap();
    let stamp = |value: &str| value.parse::<DateTime<Utc>>().unwrap();
    for rows in [&startup.timeline_entries, &timeline] {
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0].entry_id, result);
        assert_eq!(rows[0].occurred_at, stamp("2026-12-15T14:00:00Z"));
        assert_eq!(
            stamp(rows[0].data["ordered_at"].as_str().unwrap()),
            stamp("2026-12-15T08:00:00Z")
        );
        assert_eq!(
            stamp(rows[0].data["collected_at"].as_str().unwrap()),
            stamp("2026-12-15T09:00:00Z")
        );
        assert_eq!(rows[0].data["reported_at"], rows[0].data["verified_at"]);
        assert_eq!(rows[0].data["unit"], "entered-unit");
        assert_eq!(rows[0].data["specimen_type"], "blood");
        assert_eq!(rows[1].entry_id, noon);
        assert_eq!(rows[2].entry_id, preliminary);
        assert_ne!(rows[0].data["specimen_id"], rows[2].data["specimen_id"]);
        assert!(rows[2].data["reported_at"].is_null() && rows[2].data.get("value").is_none());
        assert!(rows[3..].iter().all(|r| r.entry_type == "lab_order"));
        assert_ne!(rows[3].entry_id, rows[4].entry_id);
        assert_ne!(rows[3].data["test_id"], rows[4].data["test_id"]);
    }
    let search = ChronicleTimelineFilters {
        entry_type: Some("lab_result".to_owned()),
        search: Some("unreleased".to_owned()),
        ..Default::default()
    };
    assert!(patient_chronicle_timeline(
        f.db.pool(),
        f.db.facility_id(),
        f.patient,
        None,
        20,
        search.clone()
    )
    .await
    .unwrap()
    .is_empty());
    let privileged = patient_chronicle_timeline(
        f.db.pool(),
        f.db.facility_id(),
        f.patient,
        None,
        20,
        ChronicleTimelineFilters {
            include_unverified_lab_values: true,
            ..search
        },
    )
    .await
    .unwrap();
    assert_eq!(privileged.len(), 1);
    assert_eq!(privileged[0].entry_id, preliminary);
}
