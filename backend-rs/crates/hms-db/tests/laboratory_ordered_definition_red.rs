//! UNCOMPILED/UNRUN proposal: current public interfaces only, no future storage.
use chrono::{DateTime, Duration, Utc};
use hms_db::{
    care::lifecycle::CareActor,
    clinical::{
        self,
        prescription_courses::{PrescriptionActor, PrescriptionAuthorization},
    },
    laboratory::{
        self, LabOrderListFilters, LabResultListFilters, NewLabOrder, NewLabResult, NewSpecimen,
    },
    test_support::TestDb,
};
use hms_domain::{
    deployment::{DeploymentProfile, FeatureKey, PermissionCode},
    laboratory::LabPriority,
};
use uuid::Uuid;

const NAME: &str = "Synthetic originally ordered test";
const SPECIMEN: &str = "serum";
const CATALOG_UNIT: &str = "catalog-unit";
const ENTERED_UNIT: &str = "entered-unit";
const ORIGINAL_ROWS_HASH: &str = "SELECT md5(jsonb_build_object('order',(SELECT to_jsonb(o)FROM lab_orders o WHERE id=$1),'links',(SELECT jsonb_agg(to_jsonb(t)ORDER BY test_id)FROM lab_order_tests t WHERE order_id=$1),'specimens',(SELECT jsonb_agg(to_jsonb(s)ORDER BY id)FROM lab_specimens s WHERE order_id=$1),'results',(SELECT jsonb_agg(to_jsonb(r)ORDER BY id)FROM lab_results r WHERE order_id=$1))::text)";

#[derive(Clone, Copy)]
enum Material {
    Name,
    Specimen,
    Unit,
}
impl Material {
    fn column(self) -> &'static str {
        match self {
            Self::Name => "name",
            Self::Specimen => "specimen_type",
            Self::Unit => "result_unit",
        }
    }
    fn next(self) -> &'static str {
        match self {
            Self::Name => "Synthetic later current test",
            Self::Specimen => "plasma",
            Self::Unit => "later-catalog-unit",
        }
    }
}

struct Fixture {
    db: TestDb,
    actor: CareActor,
    patient: Uuid,
    test: Uuid,
    order: Uuid,
    result: Uuid,
}
struct Observation {
    names: Vec<(&'static str, String)>,
    specimen: [String; 2],
    catalog_unit: [Option<String>; 2],
    entered_units: Vec<Option<String>>,
    collected_specimen: String,
}
impl Fixture {
    async fn new() -> Self {
        let db = TestDb::hospital().await.expect("CONTROL_DB_DATABASE");
        hms_db::network::update_policy(
            db.pool(),
            hms_db::network::NetworkPolicyActor {
                facility_id: db.facility_id(),
                user_id: None,
                request_id: None,
                reauth_deadline: None,
                auth_versions: None,
                session_id: None,
                active_profile: None,
                resolved_policy_version: None,
            },
            hms_domain::network::UpdateNetworkPolicyRequest {
                client_request_id: Uuid::new_v4(),
                expected_version: 0,
                onsite_cidrs: vec!["127.0.0.1/32".into()],
                offsite_mode: hms_domain::network::NetworkOffsiteMode::Deny,
                reason: "Synthetic ordered-definition repository fixture".into(),
            },
            None,
        )
        .await
        .expect("CONTROL_DB_NETWORK_POLICY");
        // Public scenario uses create_patient, including the required status.
        let patient = db
            .scenario("ordered-definition-red")
            .registered_patient()
            .await
            .expect("CONTROL_DB_VALID_PATIENT")
            .id;
        let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
        sqlx::query("UPDATE users SET password_change_required=false WHERE id=$1")
            .bind(user)
            .execute(db.pool())
            .await
            .expect("CONTROL_DB_SYNTHETIC_USER");
        for code in ["laboratory.order.manage", "patient.demographics.view"] {
            sqlx::query("INSERT INTO user_permissions(user_id,permission_code)VALUES($1,$2)ON CONFLICT DO NOTHING").bind(user).bind(code).execute(db.pool()).await.expect("CONTROL_DB_ORDINARY_PURPOSE");
        }
        sqlx::query("INSERT INTO user_features(user_id,feature_key)VALUES($1,'laboratory')ON CONFLICT DO NOTHING").bind(user).execute(db.pool()).await.expect("CONTROL_DB_FEATURE");
        sqlx::query("INSERT INTO user_patient_visibility(user_id,visibility)VALUES($1,'demographics')ON CONFLICT DO NOTHING").bind(user).execute(db.pool()).await.expect("CONTROL_DB_VISIBILITY");
        let (sv, pv): (i64, i64) =
            sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
                .bind(user)
                .fetch_one(db.pool())
                .await
                .expect("CONTROL_DB_ACTUAL_VERSIONS");
        let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(db.pool())
            .await
            .expect("CONTROL_DB_CLOCK");
        let session = Uuid::new_v4();
        // Real DB session fixture through the existing public repository; this
        // is not public-auth/native acceptance or a fabricated factor proof.
        hms_db::auth::insert_refresh_session(
            db.pool(),
            &hms_db::auth::NewRefreshSession {
                token_hash: format!("synthetic-ordered-definition-{}", session.simple()),
                session_id: session,
                session_family_id: session,
                rotated_from_session_id: None,
                user_id: user,
                facility_id: db.facility_id(),
                session_version: sv,
                permission_version_at_issue: pv,
                csrf_token_hash: "synthetic-ordered-definition".into(),
                expires_at: now + Duration::hours(1),
                session_started_at: now,
                idle_expires_at: now + Duration::hours(1),
                absolute_expires_at: now + Duration::hours(1),
                device_label: None,
            },
        )
        .await
        .expect("CONTROL_DB_REAL_SESSION_ROW");
        let actor = CareActor {
            identity: PrescriptionActor {
                facility_id: db.facility_id(),
                user_id: user,
                request_id: None,
                authorization: Some(PrescriptionAuthorization {
                    ordinary_reauth_required: false,
                    original_password_verified_at: None,
                    session_id: session,
                    session_version: sv,
                    permission_version: pv,
                    active_profile: DeploymentProfile::Hospital,
                    valid_until: now + Duration::minutes(30),
                    resolved_network_policy_version: Some(
                        hms_db::network::get_policy(db.pool(), db.facility_id())
                            .await
                            .expect("CONTROL_DB_POLICY_PROOF")
                            .version,
                    ),
                }),
            },
            permission: PermissionCode::LaboratoryOrderManage,
            feature: FeatureKey::Laboratory,
        };
        let test = Uuid::new_v4();
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,result_unit,category)VALUES($1,$2,'S28_RED_SOURCE',$3,$4,$5,NULL)").bind(test).bind(db.facility_id()).bind(NAME).bind(SPECIMEN).bind(CATALOG_UNIT).execute(db.pool()).await.expect("CONTROL_DB_ACTIVE_SOURCE");
        let order = laboratory::create_order_authorized(
            db.pool(),
            actor.clone(),
            NewLabOrder {
                id: Uuid::new_v4(),
                facility_id: db.facility_id(),
                patient_id: patient,
                encounter_id: None,
                visit_id: None,
                test_ids: vec![test],
                panel_ids: vec![],
                priority: LabPriority::Routine,
                actor_user_id: user,
            },
        )
        .await
        .expect("CONTROL_DB_PROTECTED_ORDER");
        let specimen = laboratory::create_specimen(
            db.pool(),
            NewSpecimen {
                id: Uuid::new_v4(),
                facility_id: db.facility_id(),
                order_id: order.id,
                patient_id: patient,
                specimen_type: "blood".into(),
                actor_user_id: user,
            },
        )
        .await
        .expect("CONTROL_DB_ACTUAL_SPECIMEN");
        let result = laboratory::create_result(
            db.pool(),
            NewLabResult {
                id: Uuid::new_v4(),
                facility_id: db.facility_id(),
                specimen_id: specimen.id,
                order_id: order.id,
                patient_id: patient,
                test_id: test,
                value: "Synthetic negative".into(),
                unit: Some(ENTERED_UNIT.into()),
                actor_user_id: user,
            },
        )
        .await
        .expect("CONTROL_DB_ACTUAL_RESULT");
        Self {
            db,
            actor,
            patient,
            test,
            order: order.id,
            result: result.id,
        }
    }
    async fn observe(&self) -> Observation {
        let pool = self.db.pool();
        let facility = self.db.facility_id();
        let detail = laboratory::get_order_by_id(pool, facility, self.order)
            .await
            .expect("CONTROL_DB_ORDER_DETAIL_READ")
            .expect("CONTROL_DB_ORDER_PRESENT");
        let orders = laboratory::list_orders(
            pool,
            facility,
            None,
            25,
            LabOrderListFilters {
                search: Some(self.order.to_string()),
                ..Default::default()
            },
        )
        .await
        .expect("CONTROL_DB_ORDER_LIST_READ");
        let listed = orders
            .iter()
            .find(|o| o.id == self.order)
            .expect("CONTROL_DB_LISTED_ORDER_PRESENT");
        let result = laboratory::get_result_by_id(pool, facility, self.result)
            .await
            .expect("CONTROL_DB_RESULT_DETAIL_READ")
            .expect("CONTROL_DB_RESULT_PRESENT");
        let results = laboratory::list_results(
            pool,
            facility,
            None,
            25,
            LabResultListFilters {
                search: Some(self.order.to_string()),
                ..Default::default()
            },
        )
        .await
        .expect("CONTROL_DB_RESULT_LIST_READ");
        let listed_result = results
            .iter()
            .find(|r| r.id == self.result)
            .expect("CONTROL_DB_LISTED_RESULT_PRESENT");
        let patient = hms_db::patients::get_patient(pool, facility, self.patient)
            .await
            .expect("CONTROL_DB_PATIENT_READ")
            .expect("CONTROL_DB_PATIENT_PRESENT");
        let filter = || clinical::ChronicleTimelineFilters {
            include_unverified_lab_values: true,
            entry_type: Some("lab_result".into()),
            ..Default::default()
        };
        let startup =
            clinical::patient_chronicle_startup_for_patient(pool, &patient, 20, 25, None, filter())
                .await
                .expect("CONTROL_DB_STARTUP_READ");
        let summary = startup
            .lab_results
            .iter()
            .find(|r| r.id == self.result)
            .expect("CONTROL_DB_STARTUP_LAB_PRESENT");
        let timeline = startup
            .timeline_entries
            .iter()
            .find(|r| r.entry_id == self.result)
            .expect("CONTROL_DB_STARTUP_TIMELINE_PRESENT");
        let paged =
            clinical::patient_chronicle_timeline(pool, facility, self.patient, None, 25, filter())
                .await
                .expect("CONTROL_DB_PAGED_TIMELINE_READ");
        let paged = paged
            .iter()
            .find(|r| r.entry_id == self.result)
            .expect("CONTROL_DB_PAGED_LAB_PRESENT");
        let original = detail
            .order_tests
            .iter()
            .find(|t| t.test_id == self.test)
            .expect("CONTROL_DB_ORIGINAL_LINK");
        let listed = listed
            .order_tests
            .iter()
            .find(|t| t.test_id == self.test)
            .expect("CONTROL_DB_LISTED_LINK");
        Observation {
            names: vec![
                ("order_detail", original.test.name.clone()),
                ("order_worklist", listed.test.name.clone()),
                ("result_detail", result.test_name.clone()),
                ("result_worklist", listed_result.test_name.clone()),
                ("startup_labs", summary.test_name.clone()),
                ("startup_timeline_title", timeline.title.clone()),
                (
                    "startup_timeline_data",
                    timeline.data["test_name"]
                        .as_str()
                        .expect("CONTROL_DB_STARTUP_LABEL")
                        .into(),
                ),
                ("paged_timeline_title", paged.title.clone()),
                (
                    "paged_timeline_data",
                    paged.data["test_name"]
                        .as_str()
                        .expect("CONTROL_DB_PAGED_LABEL")
                        .into(),
                ),
            ],
            specimen: [
                original.test.specimen_type.clone(),
                listed.test.specimen_type.clone(),
            ],
            catalog_unit: [
                original.test.result_unit.clone(),
                listed.test.result_unit.clone(),
            ],
            entered_units: vec![
                result.unit.clone(),
                listed_result.unit.clone(),
                summary.unit.clone(),
            ],
            collected_specimen: detail.specimens[0].specimen_type.clone(),
        }
    }
    async fn original_hash(&self) -> String {
        sqlx::query_scalar(ORIGINAL_ROWS_HASH)
            .bind(self.order)
            .fetch_one(self.db.pool())
            .await
            .expect("CONTROL_DB_ORIGINAL_HASH")
    }
    async fn change(&self, material: Material) {
        let before: i64 = sqlx::query_scalar("SELECT version FROM lab_tests WHERE id=$1")
            .bind(self.test)
            .fetch_one(self.db.pool())
            .await
            .expect("CONTROL_DB_SOURCE_VERSION");
        let sql=format!("WITH point AS MATERIALIZED(SELECT clock_timestamp()at)UPDATE lab_tests SET {}=$3,version=version+1,updated_at=point.at,catalog_changed_at=point.at,catalog_changed_by_user_id=NULL FROM point WHERE facility_id=$1 AND id=$2 AND version=$4",material.column());
        let changed = sqlx::query(&sql)
            .bind(self.db.facility_id())
            .bind(self.test)
            .bind(material.next())
            .bind(before)
            .execute(self.db.pool())
            .await
            .expect("CONTROL_DB_LEGITIMATE_033_UPDATE");
        assert!(
            changed.rows_affected() == 1,
            "CONTROL_DB_EXACT_ONE_OBSERVED_UPDATE"
        );
        let proof:(i64,bool,bool)=sqlx::query_as("SELECT version,updated_at=catalog_changed_at,catalog_changed_by_user_id IS NULL FROM lab_tests WHERE id=$1").bind(self.test).fetch_one(self.db.pool()).await.expect("CONTROL_DB_TRANSITION_READ");
        assert!(
            proof == (before + 1, true, true),
            "CONTROL_DB_ONE_CLOCK_VERSION_UNKNOWN_ACTOR"
        );
        let new = laboratory::create_order_authorized(
            self.db.pool(),
            self.actor.clone(),
            NewLabOrder {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                patient_id: self.patient,
                encounter_id: None,
                visit_id: None,
                test_ids: vec![self.test],
                panel_ids: vec![],
                priority: LabPriority::Routine,
                actor_user_id: self.actor.identity.user_id,
            },
        )
        .await
        .expect("CONTROL_DB_NEW_CURRENT_ORDER");
        let current = &new.order_tests[0].test;
        let current_value = match material {
            Material::Name => current.name.as_str(),
            Material::Specimen => current.specimen_type.as_str(),
            Material::Unit => current
                .result_unit
                .as_deref()
                .expect("CONTROL_DB_CURRENT_UNIT"),
        };
        assert!(
            current_value == material.next(),
            "CONTROL_DB_NEW_ORDER_OBSERVES_UPDATED_SOURCE"
        );
    }
}

async fn historical_drift(material: Material) {
    let f = Fixture::new().await;
    let initial = f.observe().await;
    assert!(
        initial.names.iter().all(|(_, v)| v == NAME)
            && initial.specimen.iter().all(|v| v == SPECIMEN)
            && initial
                .catalog_unit
                .iter()
                .all(|v| v.as_deref() == Some(CATALOG_UNIT)),
        "CONTROL_DB_ALL_ORIGINAL_READERS_POSITIVE"
    );
    let original = f.original_hash().await;
    f.change(material).await;
    let after = f.observe().await;
    assert!(
        f.original_hash().await == original,
        "CONTROL_DB_ORIGINAL_CLINICAL_ROWS_UNCHANGED"
    );
    assert!(
        after
            .entered_units
            .iter()
            .all(|v| v.as_deref() == Some(ENTERED_UNIT)),
        "CONTROL_DB_ENTERED_UNITS_INDEPENDENT"
    );
    assert!(
        after.collected_specimen == "blood",
        "CONTROL_DB_COLLECTED_TYPE_INDEPENDENT"
    );
    let failed: Vec<&'static str> = match material {
        Material::Name => after
            .names
            .iter()
            .filter_map(|(label, v)| (v != NAME).then_some(*label))
            .collect(),
        Material::Specimen => {
            assert!(
                after.names.iter().all(|(_, v)| v == NAME),
                "CONTROL_DB_SPECIMEN_CHANGE_SAME_NAME"
            );
            [
                "order_detail_required_specimen",
                "order_worklist_required_specimen",
            ]
            .into_iter()
            .zip(after.specimen.iter())
            .filter_map(|(label, v)| (v != SPECIMEN).then_some(label))
            .collect()
        }
        Material::Unit => {
            assert!(
                after.names.iter().all(|(_, v)| v == NAME),
                "CONTROL_DB_UNIT_CHANGE_SAME_NAME"
            );
            ["order_detail_catalog_unit", "order_worklist_catalog_unit"]
                .into_iter()
                .zip(after.catalog_unit.iter())
                .filter_map(|(label, v)| (v.as_deref() != Some(CATALOG_UNIT)).then_some(label))
                .collect()
        }
    };
    assert!(
        failed.is_empty(),
        "RED28_BEHAVIOR_HISTORICAL_DRIFT static reader labels only: {failed:?}"
    );
}

#[tokio::test]
async fn recorded_name_survives_current_catalog_rename_across_existing_readers() {
    historical_drift(Material::Name).await;
}
#[tokio::test]
async fn recorded_specimen_survives_same_name_catalog_specimen_change() {
    historical_drift(Material::Specimen).await;
}
#[tokio::test]
async fn recorded_catalog_unit_survives_same_name_catalog_unit_change() {
    historical_drift(Material::Unit).await;
}

#[tokio::test]
async fn published_order_test_binding_is_retained_with_its_accepted_result() {
    let f = Fixture::new().await;
    let positive = f.observe().await;
    assert!(
        positive.names.iter().all(|(_, v)| v == NAME),
        "CONTROL_RETENTION_PROTECTED_ORDER_RESULT_AND_READERS_POSITIVE"
    );
    let original = f.original_hash().await;
    let mut tx =
        f.db.pool()
            .begin()
            .await
            .expect("CONTROL_RETENTION_OWN_TRANSACTION");
    let removal = sqlx::query("DELETE FROM lab_order_tests WHERE order_id=$1 AND test_id=$2")
        .bind(f.order)
        .bind(f.test)
        .execute(&mut *tx)
        .await;
    let (intrinsic_refusal, successful_loss_observed) = match removal {
        Ok(removed) => {
            let query=format!("SELECT(SELECT count(*)FROM lab_order_tests WHERE order_id=$1),(SELECT count(*)FROM lab_results WHERE order_id=$1),({ORIGINAL_ROWS_HASH})");
            let observation: Result<(i64, i64, String), sqlx::Error> = sqlx::query_as(&query)
                .bind(f.order)
                .fetch_one(&mut *tx)
                .await;
            (
                false,
                observation.ok().map(|(links, results, hash)| {
                    removed.rows_affected() == 1 && links == 0 && results == 1 && hash != original
                }),
            )
        }
        Err(error) => {
            // Standard integrity/PLpgSQL rejection classes only; connection,
            // syntax, permission, timeout/deadlock failures are not GREEN.
            // No new034 named error identifier or future schema is invented.
            let definite = error
                .as_database_error()
                .and_then(|e| e.code())
                .is_some_and(|code| code.starts_with("23") || code.starts_with("P0"));
            (definite, None)
        }
    };
    // Release/rollback BEFORE any behavioral assertion; never leave a damaged
    // synthetic accepted graph or an owned transaction open after expected RED.
    tx.rollback()
        .await
        .expect("CONTROL_RETENTION_OWN_TRANSACTION_ROLLBACK");
    assert!(
        f.original_hash().await == original,
        "CONTROL_RETENTION_ORIGINAL_GRAPH_RESTORED_EXACT"
    );
    assert!(
        intrinsic_refusal || successful_loss_observed == Some(true),
        "CONTROL_RETENTION_REFUSAL_OR_ACTUAL_LOSS_CLASSIFIED"
    );
    assert!(
        intrinsic_refusal,
        "RED28_RETENTION_SUCCESSFUL_LINK_DELETE_LEFT_ACCEPTED_RESULT_AND_CHANGED_SELECTION_HASH"
    );
}
