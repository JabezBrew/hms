//! Static proposal: actual repository/SQL interfaces, never a mirrored guard model.
use chrono::{DateTime, Utc};
use hms_db::{
    laboratory::{self, NewLabOrder, NewLabResult, NewSpecimen},
    test_support::TestDb,
};
use hms_domain::{
    deployment::DeploymentProfile,
    laboratory::{LabOrderedDefinitionState, LabPriority},
};
use serde_json::Value;
use std::borrow::Cow;
use uuid::Uuid;

struct F {
    db: TestDb,
    patient: Uuid,
    test: Uuid,
}
impl F {
    async fn new() -> Self {
        Self::from_db(TestDb::hospital().await.unwrap()).await
    }
    async fn historical() -> Self {
        let migrator = sqlx::migrate::Migrator {
            migrations: Cow::Owned(
                hms_db::migrate::MIGRATOR
                    .iter()
                    .filter(|m| m.version < 202611040034)
                    .cloned()
                    .collect(),
            ),
            ..sqlx::migrate::Migrator::DEFAULT
        };
        Self::from_db(
            TestDb::with_profile_and_migrator(DeploymentProfile::Hospital, &migrator)
                .await
                .unwrap(),
        )
        .await
    }
    async fn from_db(db: TestDb) -> Self {
        let patient = db
            .scenario("ordered-definition34")
            .registered_patient()
            .await
            .unwrap()
            .id;
        let test = Uuid::new_v4();
        // Legacy strings may be empty/spaced/long; observe exactly, no editor coercion.
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,category,specimen_type,result_unit) VALUES($1,$2,'  S34_%  ','  Synthetic original  ',NULL,' serum ',NULL)").bind(test).bind(db.facility_id()).execute(db.pool()).await.unwrap();
        Self { db, patient, test }
    }
    fn input(&self, id: Uuid) -> NewLabOrder {
        NewLabOrder {
            id,
            facility_id: self.db.facility_id(),
            patient_id: self.patient,
            encounter_id: None,
            visit_id: None,
            test_ids: vec![self.test],
            panel_ids: vec![],
            priority: LabPriority::Routine,
            actor_user_id: self.db.owner_user_id(),
        }
    }
    async fn order(&self) -> hms_domain::laboratory::LabOrderListItem {
        laboratory::create_order(self.db.pool(), self.input(Uuid::new_v4()))
            .await
            .unwrap()
    }
    async fn raw_order(&self, id: Uuid) {
        // Historical controls never invoke a new-column reader against033.
        sqlx::query("INSERT INTO lab_orders(id,facility_id,patient_id,priority,status,ordered_by_user_id,ordered_at) VALUES($1,$2,$3,'routine','ordered',$4,'2000-01-01T00:00:00Z')").bind(id).bind(self.db.facility_id()).bind(self.patient).bind(self.db.owner_user_id()).execute(self.db.pool()).await.unwrap();
    }
    async fn original(&self, order: Uuid) -> Value {
        sqlx::query_scalar(
            "SELECT to_jsonb(t) FROM lab_order_tests t WHERE order_id=$1 AND test_id=$2",
        )
        .bind(order)
        .bind(self.test)
        .fetch_one(self.db.pool())
        .await
        .unwrap()
    }
    async fn result(&self, order: Uuid) -> hms_domain::laboratory::LabResultListItem {
        let specimen = laboratory::create_specimen(
            self.db.pool(),
            NewSpecimen {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                order_id: order,
                patient_id: self.patient,
                specimen_type: "collected blood".into(),
                actor_user_id: self.db.owner_user_id(),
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
                test_id: self.test,
                value: "Synthetic observation".into(),
                unit: Some("actual entered unit".into()),
                actor_user_id: self.db.owner_user_id(),
            },
        )
        .await
        .unwrap()
    }
}
fn database_code(error: sqlx::Error) -> Option<String> {
    error
        .as_database_error()
        .and_then(|e| e.code())
        .map(|v| v.into_owned())
}

#[tokio::test]
async fn fresh_bindings_capture_exact_retained_source_and_real_clock_not_backdated_order() {
    let f = F::new().await;
    let order = Uuid::new_v4();
    f.raw_order(order).await;
    let before: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(order)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    let after: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    let read = laboratory::get_order_by_id(f.db.pool(), f.db.facility_id(), order)
        .await
        .unwrap()
        .unwrap();
    let observed = &read.order_tests[0].test.ordered_definition;
    assert_eq!(observed.state, LabOrderedDefinitionState::Captured);
    assert_eq!(observed.catalog_version.as_deref(), Some("1"));
    assert!(observed
        .captured_at
        .is_some_and(|at| at >= before && at <= after && at > read.ordered_at));
    assert!(
        observed.code.as_deref() == Some("  S34_%  ")
            && observed.name.as_deref() == Some("  Synthetic original  ")
            && observed.specimen_type.as_deref() == Some(" serum ")
    );
    assert!(observed.category.is_none() && observed.result_unit.is_none());
    let result = f.result(order).await;
    assert!(
        result.ordered_definition == *observed
            && result.unit.as_deref() == Some("actual entered unit")
    );
    let verifier = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    assert_ne!(verifier, f.db.owner_user_id());
    // The repository control uses a real local fixture user with stored grants;
    // it does not invent an HTTP authorization or privileged-factor proof.
    for permission in [
        hms_domain::deployment::PermissionCode::LaboratoryOrderManage,
        hms_domain::deployment::PermissionCode::LaboratoryResultVerify,
        hms_domain::deployment::PermissionCode::PatientDemographicsView,
    ] {
        sqlx::query("INSERT INTO user_permissions(user_id,permission_code) VALUES($1,$2) ON CONFLICT DO NOTHING")
            .bind(verifier).bind(hms_db::codec::encode(permission).unwrap()).execute(f.db.pool()).await.unwrap();
    }
    sqlx::query("INSERT INTO user_features(user_id,feature_key) VALUES($1,'laboratory') ON CONFLICT DO NOTHING")
        .bind(verifier).execute(f.db.pool()).await.unwrap();
    for visibility in ["demographics", "laboratory"] {
        sqlx::query("INSERT INTO user_patient_visibility(user_id,visibility) VALUES($1,$2) ON CONFLICT DO NOTHING")
            .bind(verifier).bind(visibility).execute(f.db.pool()).await.unwrap();
    }
    let actual_verifier: Uuid = sqlx::query_scalar("UPDATE users SET permission_version=permission_version+1,updated_at=now() WHERE facility_id=$1 AND id=$2 AND is_active RETURNING id")
        .bind(f.db.facility_id()).bind(verifier).fetch_one(f.db.pool()).await.unwrap();
    assert_eq!(actual_verifier, verifier);
    let verified = laboratory::verify_result(f.db.pool(), f.db.facility_id(), result.id, verifier)
        .await
        .unwrap()
        .unwrap();
    assert!(verified.ordered_definition == *observed && verified.unit == result.unit);
}

#[tokio::test]
async fn source_retained_first_blocks_rewrite_and_rewrite_first_refuses_new_binding() {
    let f = F::new().await;
    let first = Uuid::new_v4();
    f.raw_order(first).await;
    let mut publication = f.db.pool().begin().await.unwrap();
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(first)
        .bind(f.test)
        .execute(&mut *publication)
        .await
        .unwrap();
    let mut rewrite = f.db.pool().begin().await.unwrap();
    sqlx::query("SET LOCAL lock_timeout='100ms'")
        .execute(&mut *rewrite)
        .await
        .unwrap();
    let refused=sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp() at) UPDATE lab_tests SET name='Synthetic later',version=version+1,updated_at=point.at,catalog_changed_at=point.at,catalog_changed_by_user_id=NULL FROM point WHERE id=$1").bind(f.test).execute(&mut *rewrite).await.unwrap_err();
    assert_eq!(database_code(refused).as_deref(), Some("55P03"));
    rewrite.rollback().await.unwrap();
    publication.commit().await.unwrap();
    let second = Uuid::new_v4();
    f.raw_order(second).await;
    let mut rewrite = f.db.pool().begin().await.unwrap();
    sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp() at) UPDATE lab_tests SET name='Synthetic later',version=version+1,updated_at=point.at,catalog_changed_at=point.at,catalog_changed_by_user_id=NULL FROM point WHERE id=$1").bind(f.test).execute(&mut *rewrite).await.unwrap();
    let refused = sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(second)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap_err();
    assert_eq!(database_code(refused).as_deref(), Some("55P03"));
    rewrite.commit().await.unwrap();
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(second)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    let first = laboratory::get_order_by_id(f.db.pool(), f.db.facility_id(), first)
        .await
        .unwrap()
        .unwrap();
    let second = laboratory::get_order_by_id(f.db.pool(), f.db.facility_id(), second)
        .await
        .unwrap()
        .unwrap();
    assert!(
        first.order_tests[0].test.ordered_definition.name.as_deref()
            == Some("  Synthetic original  ")
    );
    assert!(
        second.order_tests[0]
            .test
            .ordered_definition
            .name
            .as_deref()
            == Some("Synthetic later")
            && second.order_tests[0]
                .test
                .ordered_definition
                .catalog_version
                .as_deref()
                == Some("2")
    );
}

#[tokio::test]
async fn intrinsic_new_inputs_partial_batch_and_invisible_duplicate_fail_atomically() {
    let f = F::new().await;
    let order = Uuid::new_v4();
    f.raw_order(order).await;
    assert!(sqlx::query(
        "INSERT INTO lab_order_tests(order_id,test_id,definition_name) VALUES($1,$2,'forged')"
    )
    .bind(order)
    .bind(f.test)
    .execute(f.db.pool())
    .await
    .is_err());
    let invalid = Uuid::new_v4();
    assert!(
        sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2),($1,$3)")
            .bind(order)
            .bind(f.test)
            .bind(invalid)
            .execute(f.db.pool())
            .await
            .is_err()
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_order_tests WHERE order_id=$1")
        .bind(order)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
    let mut first = f.db.pool().begin().await.unwrap();
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(order)
        .bind(f.test)
        .execute(&mut *first)
        .await
        .unwrap();
    let mut second = f.db.pool().begin().await.unwrap();
    sqlx::query("SET LOCAL statement_timeout='1000ms'")
        .execute(&mut *second)
        .await
        .unwrap();
    let error = sqlx::query(
        "INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    )
    .bind(order)
    .bind(f.test)
    .execute(&mut *second)
    .await
    .unwrap_err();
    assert_eq!(
        database_code(error).as_deref(),
        Some("55P03"),
        "try gate, not statement-timeout or unique-index wait"
    );
    second.rollback().await.unwrap();
    first.rollback().await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_order_tests WHERE order_id=$1")
        .bind(order)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(count, 0, "transaction rollback is allowed");
}

#[tokio::test]
async fn both_before_trigger_orders_preserve_inactive_hostile_conflict_noop_and_refuse_all_erasure()
{
    let f = F::new().await;
    for early in [false, true] {
        if early {
            sqlx::query("ALTER TRIGGER laboratory_ordered_definition_guard ON lab_order_tests RENAME TO aaa_snapshot34").execute(f.db.pool()).await.unwrap();
        }
        let order = f.order().await;
        let original = f.original(order.id).await;
        sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp() at) UPDATE lab_tests SET is_active=false,version=version+1,updated_at=point.at,catalog_changed_at=point.at FROM point WHERE id=$1").bind(f.test).execute(f.db.pool()).await.unwrap();
        sqlx::query("INSERT INTO lab_order_tests(order_id,test_id,definition_snapshot_state,definition_name) VALUES($1,$2,'captured','forged') ON CONFLICT(order_id,test_id) DO UPDATE SET definition_snapshot_state=EXCLUDED.definition_snapshot_state,definition_name=EXCLUDED.definition_name").bind(order.id).bind(f.test).execute(f.db.pool()).await.unwrap();
        assert!(
            original == f.original(order.id).await,
            "inactive exact existing tuple wins before hostile EXCLUDED/current eligibility"
        );
        for statement in [
            "DELETE FROM lab_order_tests WHERE order_id=$1",
            "UPDATE lab_order_tests SET definition_name='forged' WHERE order_id=$1",
            "DELETE FROM lab_orders WHERE id=$1",
        ] {
            assert!(sqlx::query(statement)
                .bind(order.id)
                .execute(f.db.pool())
                .await
                .is_err());
        }
        assert!(sqlx::query("TRUNCATE lab_order_tests")
            .execute(f.db.pool())
            .await
            .is_err());
        assert!(original == f.original(order.id).await);
        sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp() at) UPDATE lab_tests SET is_active=true,version=version+1,updated_at=point.at,catalog_changed_at=point.at FROM point WHERE id=$1").bind(f.test).execute(f.db.pool()).await.unwrap();
        if early {
            sqlx::query("ALTER TRIGGER aaa_snapshot34 ON lab_order_tests RENAME TO laboratory_ordered_definition_guard").execute(f.db.pool()).await.unwrap();
        }
        hms_db::schema_compatibility::require_runtime_schema(f.db.pool())
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn both_trigger_orders_refuse_eligible_identity_retarget_for_captured_and_unknown_links() {
    for legacy_unknown in [false, true] {
        let (f, order) = if legacy_unknown {
            let f = F::historical().await;
            let order = Uuid::new_v4();
            f.raw_order(order).await;
            sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
                .bind(order)
                .bind(f.test)
                .execute(f.db.pool())
                .await
                .unwrap();
            hms_db::migrate::run(f.db.pool()).await.unwrap();
            (f, order)
        } else {
            let f = F::new().await;
            let order = f.order().await.id;
            (f, order)
        };
        let destination_test = Uuid::new_v4();
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,is_active) VALUES($1,$2,$3,'Synthetic eligible retarget destination','serum',true)")
            .bind(destination_test).bind(f.db.facility_id()).bind(destination_test.to_string()).execute(f.db.pool()).await.unwrap();
        let destination_order = Uuid::new_v4();
        f.raw_order(destination_order).await;
        let original = f.original(order).await;
        let expected_state = if legacy_unknown {
            "legacy_unknown"
        } else {
            "captured"
        };
        assert!(original["definition_snapshot_state"] == expected_state);

        for early in [false, true] {
            if early {
                sqlx::query("ALTER TRIGGER laboratory_ordered_definition_guard ON lab_order_tests RENAME TO aaa_snapshot34")
                    .execute(f.db.pool()).await.unwrap();
            }
            let eligible: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_tests WHERE id=$1 AND facility_id=$3 AND is_active) AND EXISTS(SELECT 1 FROM lab_tests WHERE id=$2 AND facility_id=$3 AND is_active) AND EXISTS(SELECT 1 FROM lab_orders WHERE id=$4 AND facility_id=$3 AND patient_id=$6) AND EXISTS(SELECT 1 FROM lab_orders WHERE id=$5 AND facility_id=$3 AND patient_id=$6) AND NOT EXISTS(SELECT 1 FROM lab_order_tests WHERE (order_id=$4 AND test_id=$2) OR (order_id=$5 AND test_id=$1))")
                .bind(f.test).bind(destination_test).bind(f.db.facility_id()).bind(order).bind(destination_order).bind(f.patient).fetch_one(f.db.pool()).await.unwrap();
            assert!(eligible, "both actual local active sources/parents exist and destination identities have no conflicts");
            // Genuine INSERT positive controls run the retained current source
            // protocol for EACH destination, with both triggers enabled. Rollback
            // removes only uncommitted observations, leaving no conflict excuse.
            let mut positive = f.db.pool().begin().await.unwrap();
            for (parent, test) in [(order, destination_test), (destination_order, f.test)] {
                sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
                    .bind(parent)
                    .bind(test)
                    .execute(&mut *positive)
                    .await
                    .unwrap();
                let captured: bool = sqlx::query_scalar("SELECT definition_snapshot_state='captured' AND definition_catalog_version>0 AND isfinite(definition_captured_at) FROM lab_order_tests WHERE order_id=$1 AND test_id=$2")
                    .bind(parent).bind(test).fetch_one(&mut *positive).await.unwrap();
                assert!(
                    captured,
                    "destination genuinely passes intrinsic active/local publication"
                );
            }
            positive.rollback().await.unwrap();

            for (sql, destination) in [
                (
                    "UPDATE lab_order_tests SET test_id=$3 WHERE order_id=$1 AND test_id=$2",
                    destination_test,
                ),
                (
                    "UPDATE lab_order_tests SET order_id=$3 WHERE order_id=$1 AND test_id=$2",
                    destination_order,
                ),
            ] {
                let error = sqlx::query(sql)
                    .bind(order)
                    .bind(f.test)
                    .bind(destination)
                    .execute(f.db.pool())
                    .await
                    .unwrap_err();
                let database = error
                    .as_database_error()
                    .expect("actual intrinsic database refusal");
                assert!(database.code().as_deref() == Some("P0001")
                    && database.message() == "laboratory_ordered_definition_immutable",
                    "intended034 identity refusal, never source eligibility/FK/unique-conflict refusal");
                assert!(
                    original == f.original(order).await,
                    "EACH refused key change retains the exact original unknown/snapshot tuple"
                );
                let destinations_absent: bool = sqlx::query_scalar("SELECT NOT EXISTS(SELECT 1 FROM lab_order_tests WHERE (order_id=$1 AND test_id=$2) OR (order_id=$3 AND test_id=$4))")
                    .bind(order).bind(destination_test).bind(destination_order).bind(f.test).fetch_one(f.db.pool()).await.unwrap();
                assert!(
                    destinations_absent,
                    "each refused update publishes no replacement identity"
                );
            }
            if early {
                sqlx::query("ALTER TRIGGER aaa_snapshot34 ON lab_order_tests RENAME TO laboratory_ordered_definition_guard")
                    .execute(f.db.pool()).await.unwrap();
            }
            hms_db::schema_compatibility::require_runtime_schema(f.db.pool())
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
async fn real033_upgrade_preserves_unknown_old_rows_and_never_promotes_on_later_result() {
    let f = F::historical().await;
    let order = Uuid::new_v4();
    f.raw_order(order).await;
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(order)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    let before = f.original(order).await;
    hms_db::migrate::run(f.db.pool()).await.unwrap();
    let after:Value=sqlx::query_scalar("SELECT to_jsonb(t)-ARRAY['definition_snapshot_state','definition_catalog_version','definition_captured_at','definition_code','definition_name','definition_category','definition_specimen_type','definition_result_unit'] FROM lab_order_tests t WHERE order_id=$1 AND test_id=$2").bind(order).bind(f.test).fetch_one(f.db.pool()).await.unwrap();
    assert!(
        before == after,
        "old link columns exact across real migration"
    );
    let read = laboratory::get_order_by_id(f.db.pool(), f.db.facility_id(), order)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        read.order_tests[0].test.ordered_definition.state,
        LabOrderedDefinitionState::LegacyUnknown
    );
    let source = f.original(order).await;
    sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp() at) UPDATE lab_tests SET is_active=false,version=version+1,updated_at=point.at,catalog_changed_at=point.at FROM point WHERE id=$1").bind(f.test).execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id,definition_snapshot_state,definition_name) VALUES($1,$2,'captured','forged') ON CONFLICT(order_id,test_id) DO UPDATE SET definition_snapshot_state=EXCLUDED.definition_snapshot_state,definition_name=EXCLUDED.definition_name").bind(order).bind(f.test).execute(f.db.pool()).await.unwrap();
    let result = f.result(order).await;
    assert_eq!(
        result.ordered_definition.state,
        LabOrderedDefinitionState::LegacyUnknown
    );
    let unknown = serde_json::to_value(&result.ordered_definition).unwrap();
    assert!(
        unknown.as_object().unwrap().len() == 8
            && unknown
                .as_object()
                .unwrap()
                .iter()
                .filter(|(k, _)| k.as_str() != "state")
                .all(|(_, v)| v.is_null())
    );
    for statement in ["DELETE FROM lab_order_tests WHERE order_id=$1", "UPDATE lab_order_tests SET definition_snapshot_state='captured',definition_catalog_version=1,definition_captured_at=clock_timestamp(),definition_code='x',definition_name='x',definition_specimen_type='x' WHERE order_id=$1", "DELETE FROM lab_orders WHERE id=$1"] {
        assert!(sqlx::query(statement).bind(order).execute(f.db.pool()).await.is_err());
    }
    assert!(sqlx::query("TRUNCATE lab_order_tests")
        .execute(f.db.pool())
        .await
        .is_err());
    assert!(
        source == f.original(order).await,
        "late completion/no-op/erasure attempts never backfill history"
    );
}

#[tokio::test]
async fn missing_or_wrong_patient_historical_link_is_unknown_without_hiding_result() {
    let f = F::historical().await;
    let order = Uuid::new_v4();
    f.raw_order(order).await;
    let specimen = Uuid::new_v4();
    let result = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_specimens(id,facility_id,order_id,patient_id,specimen_type,status,collected_by_user_id) VALUES($1,$2,$3,$4,'blood','collected',$5)").bind(specimen).bind(f.db.facility_id()).bind(order).bind(f.patient).bind(f.db.owner_user_id()).execute(f.db.pool()).await.unwrap();
    // A genuine old imported result with no link is legal historical evidence;
    // do not disable the new guard to manufacture it after migration.
    sqlx::query("INSERT INTO lab_results(id,facility_id,order_id,specimen_id,patient_id,test_id,value,status,entered_by_user_id) VALUES($1,$2,$3,$4,$5,$6,'Synthetic imported','entered',$7)").bind(result).bind(f.db.facility_id()).bind(order).bind(specimen).bind(f.patient).bind(f.test).bind(f.db.owner_user_id()).execute(f.db.pool()).await.unwrap();
    hms_db::migrate::run(f.db.pool()).await.unwrap();
    let read = laboratory::get_result_by_id(f.db.pool(), f.db.facility_id(), result)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        read.ordered_definition.state,
        LabOrderedDefinitionState::LegacyUnknown
    );
    let different =
        f.db.scenario("ordered-definition34-other")
            .registered_patient()
            .await
            .unwrap()
            .id;
    sqlx::query("UPDATE lab_orders SET patient_id=$2 WHERE id=$1")
        .bind(order)
        .bind(different)
        .execute(f.db.pool())
        .await
        .unwrap();
    // Capture on that different patient's order must not be borrowed by result.
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(order)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    let read = laboratory::get_result_by_id(f.db.pool(), f.db.facility_id(), result)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        read.ordered_definition.state,
        LabOrderedDefinitionState::LegacyUnknown
    );
}

#[tokio::test]
async fn worklists_both_chronicle_queries_and_normal_omni_rebuild_search_recorded_definition() {
    let f = F::new().await;
    let order = f.order().await;
    let result = f.result(order.id).await;
    let original = result.ordered_definition.clone();
    sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp() at) UPDATE lab_tests SET name='Synthetic replacement current',specimen_type='plasma',category='Current only',result_unit='current-unit',version=version+1,updated_at=point.at,catalog_changed_at=point.at,catalog_changed_by_user_id=NULL FROM point WHERE id=$1").bind(f.test).execute(f.db.pool()).await.unwrap();
    let patient = hms_db::patients::get_patient(f.db.pool(), f.db.facility_id(), f.patient)
        .await
        .unwrap()
        .unwrap();
    for search in ["Synthetic original", "S34_"] {
        let orders = laboratory::list_orders(
            f.db.pool(),
            f.db.facility_id(),
            None,
            100,
            laboratory::LabOrderListFilters {
                search: Some(search.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let results = laboratory::list_results(
            f.db.pool(),
            f.db.facility_id(),
            None,
            100,
            laboratory::LabResultListFilters {
                search: Some(search.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(
            orders.iter().any(|r| r.id == order.id) && results.iter().any(|r| r.id == result.id)
        );
        let filters = hms_db::clinical::ChronicleTimelineFilters {
            include_unverified_lab_values: true,
            entry_type: Some("lab_result".into()),
            search: Some(search.into()),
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
            f.patient,
            None,
            20,
            filters,
        )
        .await
        .unwrap();
        assert!(startup
            .lab_results
            .iter()
            .any(|r| r.id == result.id && r.ordered_definition == original));
        for entries in [&startup.timeline_entries, &paged] {
            let entry = entries
                .iter()
                .find(|e| e.entry_id == result.id)
                .expect("actual recorded search result");
            assert!(
                entry.title == "  Synthetic original  "
                    && entry.data["test_name"] == "  Synthetic original  "
            );
            assert!(
                serde_json::from_value::<hms_domain::laboratory::LabOrderedDefinition>(
                    entry.data["ordered_definition"].clone()
                )
                .ok()
                .as_ref()
                    == Some(&original)
                    && entry.data["unit"] == "actual entered unit"
            );
        }
    }
    let results = laboratory::list_results(
        f.db.pool(),
        f.db.facility_id(),
        None,
        100,
        laboratory::LabResultListFilters {
            search: Some("Synthetic replacement current".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(
        !results.iter().any(|r| r.id == result.id),
        "captured result discovery cannot borrow later current name"
    );
    hms_db::search::rebuild_search_index_for_facility(f.db.pool(), f.db.facility_id())
        .await
        .unwrap();
    let (title,text,privacy,permission):(String,String,bool,String)=sqlx::query_as("SELECT title,search_text,requires_patient_demographics,permission_code FROM search_documents WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$2 AND metadata->>'source_table'='lab_results'").bind(f.db.facility_id()).bind(result.id).fetch_one(f.db.pool()).await.unwrap();
    assert!(
        title == "  Synthetic original   result"
            && text.contains("S34_")
            && text.contains("Synthetic original")
            && !text.contains("replacement current")
    );
    assert!(privacy && permission == "laboratory.result.verify");
    let before = f.original(order.id).await;
    laboratory::cancel_order(
        f.db.pool(),
        f.db.facility_id(),
        order.id,
        f.db.owner_user_id(),
        Some("Synthetic cancellation".into()),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(
        before == f.original(order.id).await,
        "normal cancellation retains the binding"
    );
}

#[tokio::test]
async fn actual_upgrade_result_projection_repair_preserves_document_uuid_metadata_and_clinical_rows(
) {
    let f = F::historical().await;
    let order = Uuid::new_v4();
    f.raw_order(order).await;
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(order)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    let specimen = Uuid::new_v4();
    let result = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_specimens(id,facility_id,order_id,patient_id,specimen_type,status) VALUES($1,$2,$3,$4,'blood','collected')").bind(specimen).bind(f.db.facility_id()).bind(order).bind(f.patient).execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO lab_results(id,facility_id,order_id,specimen_id,patient_id,test_id,value,status) VALUES($1,$2,$3,$4,$5,$6,'Synthetic imported','entered')").bind(result).bind(f.db.facility_id()).bind(order).bind(specimen).bind(f.patient).bind(f.test).execute(f.db.pool()).await.unwrap();
    // Real raw033 projection fixture; the future rebuild reader requires034 columns.
    sqlx::query("INSERT INTO search_documents(id,facility_id,resource_type,resource_id,patient_id,title,route_path,permission_code,search_text,metadata,requires_patient_demographics) VALUES($1,$2,'laboratory',$3,$4,'Original projection','/laboratory/results','laboratory.result.verify','Synthetic original',jsonb_build_object('source_table','lab_results','test_id',$5::uuid),true)").bind(Uuid::new_v4()).bind(f.db.facility_id()).bind(result).bind(f.patient).bind(f.test).execute(f.db.pool()).await.unwrap();
    sqlx::query("UPDATE search_documents SET title='Stale projection',metadata=metadata||'{\"unrelated_marker\":\"keep\"}'::jsonb WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$2").bind(f.db.facility_id()).bind(result).execute(f.db.pool()).await.unwrap();
    let document:Uuid=sqlx::query_scalar("SELECT id FROM search_documents WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$2").bind(f.db.facility_id()).bind(result).fetch_one(f.db.pool()).await.unwrap();
    let fingerprint = r#"
        SELECT md5(jsonb_build_object(
            'order', (SELECT to_jsonb(o) - ARRAY['clinical_notes','selected_panels'] FROM lab_orders o WHERE id = $1),
            'specimen', (SELECT to_jsonb(s) FROM lab_specimens s WHERE id = $2),
            'result', (SELECT to_jsonb(r) FROM lab_results r WHERE id = $3)
        )::text)
    "#;
    let clinical: String = sqlx::query_scalar(fingerprint)
        .bind(order)
        .bind(specimen)
        .bind(result)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    hms_db::migrate::run(f.db.pool()).await.unwrap();
    let (id,title,marker,privacy):(Uuid,String,String,bool)=sqlx::query_as("SELECT id,title,metadata->>'unrelated_marker',requires_patient_demographics FROM search_documents WHERE facility_id=$1 AND resource_type='laboratory' AND resource_id=$2").bind(f.db.facility_id()).bind(result).fetch_one(f.db.pool()).await.unwrap();
    assert!(
        id == document && title == "  Synthetic original   result" && marker == "keep" && privacy
    );
    let after: String = sqlx::query_scalar(fingerprint)
        .bind(order)
        .bind(specimen)
        .bind(result)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    let (notes, panels): (Option<String>, Option<Value>) =
        sqlx::query_as("SELECT clinical_notes, selected_panels FROM lab_orders WHERE id = $1")
            .bind(order)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert!(
        notes.is_none() && panels.is_none(),
        "the additive fields do not invent historical text or panel selections"
    );
    assert!(
        clinical == after,
        "migration repairs producer projection, not original clinical observations"
    );
}

#[tokio::test]
async fn new_capture_retains_empty_long_spaced_and_nullable_source_values_exactly() {
    let f = F::new().await;
    let text = "  Synthetic legacy λ_  ".repeat(200);
    for nullable in [true, false] {
        let test = Uuid::new_v4();
        let unit = (!nullable).then_some("");
        let category = (!nullable).then_some(text.as_str());
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,category,specimen_type,result_unit) VALUES($1,$2,$3,'',$4,'',$5)")
            .bind(test).bind(f.db.facility_id()).bind(test.to_string()).bind(category).bind(unit).execute(f.db.pool()).await.unwrap();
        let mut input = f.input(Uuid::new_v4());
        input.test_ids = vec![test];
        let order = laboratory::create_order(f.db.pool(), input).await.unwrap();
        let observed = &order.order_tests[0].test.ordered_definition;
        assert!(
            observed.name.as_deref() == Some("")
                && observed.specimen_type.as_deref() == Some("")
                && observed.category.as_deref() == category
                && observed.result_unit.as_deref() == unit
        );
        assert!(
            order.order_tests[0].test.name.is_empty()
                && order.order_tests[0].test.specimen_type.is_empty()
                && order.order_tests[0].test.unit.as_deref() == unit
        );
    }
}

#[tokio::test]
async fn actual_shape_predicate_refuses_null_mixed_and_nonfinite_observations() {
    let f = F::new().await;
    let controls:Vec<bool>=sqlx::query_scalar("SELECT ARRAY[
        laboratory_ordered_definition_valid('legacy_unknown',NULL,NULL,NULL,NULL,NULL,NULL,NULL),
        laboratory_ordered_definition_valid('captured',1,clock_timestamp(),'','',NULL,'',NULL),
        NOT laboratory_ordered_definition_valid(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
        NOT laboratory_ordered_definition_valid('other',NULL,NULL,NULL,NULL,NULL,NULL,NULL),
        NOT laboratory_ordered_definition_valid('legacy_unknown',1,NULL,NULL,NULL,NULL,NULL,NULL),
        NOT laboratory_ordered_definition_valid('captured',0,clock_timestamp(),'x','x',NULL,'x',NULL),
        NOT laboratory_ordered_definition_valid('captured',1,'infinity','x','x',NULL,'x',NULL),
        NOT laboratory_ordered_definition_valid('captured',1,clock_timestamp(),NULL,'x',NULL,'x',NULL),
        NOT laboratory_ordered_definition_valid('captured',1,clock_timestamp(),'x',NULL,NULL,'x',NULL),
        NOT laboratory_ordered_definition_valid('captured',1,clock_timestamp(),'x','x',NULL,NULL,NULL)
    ]").fetch_one(f.db.pool()).await.unwrap();
    assert!(controls.len() == 10 && controls.into_iter().all(|valid| valid));
}

#[tokio::test]
async fn upgrade_refuses_wrong_producer_document_owner_and_rolls_back_new_layout() {
    let f = F::historical().await;
    let order = Uuid::new_v4();
    f.raw_order(order).await;
    sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
        .bind(order)
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    let specimen = Uuid::new_v4();
    let result = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_specimens(id,facility_id,order_id,patient_id,specimen_type,status) VALUES($1,$2,$3,$4,'blood','collected')").bind(specimen).bind(f.db.facility_id()).bind(order).bind(f.patient).execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO lab_results(id,facility_id,order_id,specimen_id,patient_id,test_id,value,status) VALUES($1,$2,$3,$4,$5,$6,'Synthetic imported','entered')").bind(result).bind(f.db.facility_id()).bind(order).bind(specimen).bind(f.patient).bind(f.test).execute(f.db.pool()).await.unwrap();
    let document = Uuid::new_v4();
    sqlx::query("INSERT INTO search_documents(id,facility_id,resource_type,resource_id,patient_id,title,route_path,permission_code,search_text,metadata) VALUES($1,$2,'laboratory',$3,$4,'Other owner','/laboratory','laboratory.order.manage','Synthetic other owner','{\"source_table\":\"lab_orders\",\"unrelated_marker\":\"preserve\"}')")
        .bind(document).bind(f.db.facility_id()).bind(result).bind(f.patient).execute(f.db.pool()).await.unwrap();
    let before = f.original(order).await;
    let document_before: Value =
        sqlx::query_scalar("SELECT to_jsonb(d) FROM search_documents d WHERE id=$1")
            .bind(document)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert!(
        hms_db::migrate::run(f.db.pool()).await.is_err(),
        "foreign source must not be silently overwritten"
    );
    assert!(
        before == f.original(order).await,
        "failed migration leaves old tuple/layout intact"
    );
    let after: Value = sqlx::query_scalar("SELECT to_jsonb(d) FROM search_documents d WHERE id=$1")
        .bind(document)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert!(document_before == after);
    let columns:i64=sqlx::query_scalar("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='lab_order_tests' AND column_name='definition_snapshot_state'").fetch_one(f.db.pool()).await.unwrap();
    assert_eq!(
        columns, 0,
        "new schema and document repair publish atomically"
    );
}
