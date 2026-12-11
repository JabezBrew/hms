//! Authored repository/intrinsic regression cases. UNCOMPILED/UNRUN in this worker.
#[path = "laboratory_test_definitions/support.rs"]
mod support;
use hms_db::laboratory_catalog::{
    self as catalog, test_definitions as definitions, LabCatalogError,
};
use hms_domain::{laboratory_catalog::*, laboratory_test_definitions::*};
use serde_json::{json, Value};
use support::F;
use uuid::Uuid;
fn create(code: &str) -> LaboratoryTestDefinitionReviewedInput {
    LaboratoryTestDefinitionReviewedInput::Create {input:serde_json::from_value(json!({
        "client_request_id":Uuid::new_v4(),"code":code,"name":" Synthetic test ","category":null,
        "specimen_type":" serum ","result_unit":"mg/L","is_active":false,"reason":" Synthetic review "
    })).unwrap()}
}
fn correction(id: Uuid, version: &str, changes: Value) -> LaboratoryTestDefinitionReviewedInput {
    LaboratoryTestDefinitionReviewedInput::Correct {subject_id:id,input:serde_json::from_value(json!({
        "client_request_id":Uuid::new_v4(),"expected_version":version,"changes":changes,"reason":"Synthetic correction"
    })).unwrap()}
}
async fn state(f: &F, id: Uuid) -> LaboratoryTestDefinition {
    definitions::current(f.db.pool(), f.actor.clone(), id)
        .await
        .unwrap()
}
async fn run(
    f: &F,
    input: LaboratoryTestDefinitionReviewedInput,
) -> LaboratoryTestDefinitionCommandReceipt {
    definitions::command(f.db.pool(), f.actor.clone(), input)
        .await
        .unwrap()
}
#[tokio::test]
async fn explicit_inactive_creation_has_original_revision_and_owned_projection() {
    let f = F::new().await;
    let r = run(&f, create(" local_35 ")).await;
    let a = &r.revision.after;
    assert_eq!(a.code, "LOCAL_35");
    assert_eq!(a.name, "Synthetic test");
    assert_eq!(a.version, "1");
    assert!(!a.is_active && !a.is_system_default && !a.is_facility_modified && r.revision.changed);
    assert!(r.revision.before.is_none() && a.catalog_changed_at.is_none());
    let projection:(String,String)=sqlx::query_as("SELECT metadata->>'source_table',metadata->>'catalog_version' FROM search_documents WHERE facility_id=$1 AND resource_id=$2 AND resource_type='laboratory'")
        .bind(f.db.facility_id()).bind(a.id).fetch_one(f.db.pool()).await.unwrap();
    assert_eq!(projection.0, "lab_tests");
    assert_eq!(projection.1, "1");
    let own = definitions::receipt(f.db.pool(), f.actor.clone(), r.client_request_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_value(&own).unwrap(),
        serde_json::to_value(&r).unwrap()
    );
    let exact = definitions::revision(f.db.pool(), f.actor.clone(), a.id, r.revision.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(exact.after, *a);
}
#[tokio::test]
async fn partial_correction_clears_unit_and_keeps_untouched_raw_values_and_actor_policy() {
    let f = F::new().await;
    sqlx::query("WITH p AS(SELECT clock_timestamp() at) UPDATE lab_tests SET category='  retained raw  ',name=repeat('x',300),version=version+1,updated_at=p.at,catalog_changed_at=p.at FROM p WHERE id=$1")
        .bind(f.test).execute(f.db.pool()).await.unwrap();
    let before = state(&f, f.test).await;
    let r = run(
        &f,
        correction(f.test, &before.version, json!({"result_unit":null})),
    )
    .await;
    assert_eq!(r.revision.before.as_ref(), Some(&before));
    assert_eq!(r.revision.after.name, before.name);
    assert_eq!(r.revision.after.category, before.category);
    assert!(r.revision.after.result_unit.is_none());
    assert_eq!(
        r.revision.after.version,
        (before.version.parse::<i64>().unwrap() + 1).to_string()
    );
    let actor: Option<Uuid> =
        sqlx::query_scalar("SELECT catalog_changed_by_user_id FROM lab_tests WHERE id=$1")
            .bind(f.test)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert!(actor.is_none());
    assert_eq!(r.revision.recorded_by_user_id, f.actor.user_id);
}
#[tokio::test]
async fn same_intent_original_precedes_later_version_and_changed_intent_conflicts() {
    let f = F::new().await;
    let before = state(&f, f.test).await;
    let input = correction(f.test, &before.version, json!({"name":"First correction"}));
    let original = run(&f, input.clone()).await;
    run(
        &f,
        correction(
            f.test,
            &original.revision.after.version,
            json!({"name":"Later correction"}),
        ),
    )
    .await;
    assert_eq!(
        serde_json::to_value(run(&f, input.clone()).await).unwrap(),
        serde_json::to_value(&original).unwrap()
    );
    let mut changed = input;
    if let LaboratoryTestDefinitionReviewedInput::Correct { input, .. } = &mut changed {
        input.reason = "Changed review".into();
    }
    let error = definitions::command(f.db.pool(), f.actor.clone(), changed)
        .await
        .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::RequestConflict)
    );
}
#[tokio::test]
async fn stale_review_and_availability_namespace_collision_fail_before_new_evidence() {
    let f = F::new().await;
    let before = state(&f, f.test).await;
    let r = run(
        &f,
        correction(f.test, &before.version, json!({"name":"Revised"})),
    )
    .await;
    let stale = definitions::command(
        f.db.pool(),
        f.actor.clone(),
        correction(f.test, &before.version, json!({"name":"Stale"})),
    )
    .await
    .unwrap_err();
    assert_eq!(
        stale.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::VersionConflict)
    );
    let availability = LaboratoryCatalogReviewedInput {
        action: LaboratoryCatalogAction::SetAvailability,
        subject_kind: LabCatalogKind::Test,
        subject_id: f.test,
        client_request_id: r.client_request_id,
        expected_version: 1,
        is_active: false,
        reason: "Collision".into(),
    };
    let collision = catalog::command(f.db.pool(), f.actor.clone(), availability)
        .await
        .unwrap_err();
    assert_eq!(
        collision.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::RequestConflict)
    );
}
#[tokio::test]
async fn availability_original_also_owns_uuid_against_definition_creation() {
    let f = F::new().await;
    let old = state(&f, f.test).await;
    let key = Uuid::new_v4();
    catalog::command(
        f.db.pool(),
        f.actor.clone(),
        LaboratoryCatalogReviewedInput {
            action: LaboratoryCatalogAction::SetAvailability,
            subject_kind: LabCatalogKind::Test,
            subject_id: f.test,
            client_request_id: key,
            expected_version: old.version.parse().unwrap(),
            is_active: old.is_active,
            reason: "Original".into(),
        },
    )
    .await
    .unwrap();
    let mut input = create("COLLISION35");
    if let LaboratoryTestDefinitionReviewedInput::Create { input } = &mut input {
        input.client_request_id = key;
    }
    let error = definitions::command(f.db.pool(), f.actor.clone(), input)
        .await
        .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::RequestConflict)
    );
}
#[tokio::test]
async fn identical_correction_records_noop_without_source_or_search_churn() {
    let f = F::new().await;
    let before = state(&f, f.test).await;
    let search:Value=sqlx::query_scalar("SELECT to_jsonb(d) FROM search_documents d WHERE resource_id=$1 AND resource_type='laboratory'").bind(f.test).fetch_one(f.db.pool()).await.unwrap();
    let r = run(
        &f,
        correction(f.test, &before.version, json!({"name":before.name})),
    )
    .await;
    assert!(!r.revision.changed);
    assert_eq!(r.revision.after, before);
    assert_eq!(r.revision.before, Some(before));
    let after:Value=sqlx::query_scalar("SELECT to_jsonb(d) FROM search_documents d WHERE resource_id=$1 AND resource_type='laboratory'").bind(f.test).fetch_one(f.db.pool()).await.unwrap();
    assert_eq!(search, after);
}
#[tokio::test]
async fn retained_raw_alias_blocks_public_and_native_new_owner_without_rewriting() {
    let f = F::new().await;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,is_active) VALUES($1,$2,' alias35 ','Raw alias','blood',false)")
        .bind(id).bind(f.db.facility_id()).execute(f.db.pool()).await.unwrap();
    let error = definitions::command(f.db.pool(), f.actor.clone(), create("ALIAS35"))
        .await
        .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::CodeConflict)
    );
    assert!(sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,'aLiAs35','Duplicate','blood')")
        .bind(Uuid::new_v4()).bind(f.db.facility_id()).execute(f.db.pool()).await.is_err());
    assert_eq!(state(&f, id).await.code, " alias35 ");
}
#[tokio::test]
async fn sql_and_rust_claim_transform_are_locale_independent_ascii_only() {
    let f = F::new().await;
    for raw in ["  ab&i-35  ", "éıß aZ", "\tab\t", "  FBC  "] {
        let sql: String = sqlx::query_scalar("SELECT laboratory_test_code_key($1)")
            .bind(raw)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
        assert_eq!(sql, code_key(raw));
    }
}
#[tokio::test]
async fn duplicate_code_race_has_one_identity_and_explicit_original_retry() {
    let f = F::new().await;
    let a = create("RACE35");
    let b = create("race35");
    let (one, two) = tokio::join!(
        definitions::command(f.db.pool(), f.actor.clone(), a.clone()),
        definitions::command(f.db.pool(), f.actor.clone(), b.clone())
    );
    assert_ne!(one.is_ok(), two.is_ok());
    let (winner, original) = if let Ok(r) = one {
        (a, r)
    } else {
        (b, two.unwrap())
    };
    assert_eq!(run(&f, winner).await.command_id, original.command_id);
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM lab_tests WHERE facility_id=$1 AND code='RACE35'")
            .bind(f.db.facility_id())
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert_eq!(count, 1);
}
#[tokio::test]
async fn same_uuid_race_records_one_command_and_revision() {
    let f = F::new().await;
    let input = create("SAMEUUID35");
    let (one, two) = tokio::join!(
        definitions::command(f.db.pool(), f.actor.clone(), input.clone()),
        definitions::command(f.db.pool(), f.actor.clone(), input.clone())
    );
    assert!(one.is_ok() || two.is_ok());
    let expected = one.ok().or_else(|| two.ok()).unwrap();
    let retry = run(&f, input).await;
    assert_eq!(expected.command_id, retry.command_id);
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM laboratory_test_definition_revisions WHERE command_id=$1",
    )
    .bind(retry.command_id)
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(count, 1);
}
#[tokio::test]
async fn late_authority_failure_rolls_back_source_search_revision_receipt_and_audit() {
    let f = F::new().await;
    let session = f.actor.authorization.session_id;
    // Independent session writers are fenced by the retained row lock. Inject
    // revocation of the exact session inside this transaction to exercise the
    // final authorization check after the business rows have been staged.
    sqlx::raw_sql(
        r#"
        CREATE SEQUENCE synthetic35_revoke_seen;
        CREATE FUNCTION synthetic35_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            UPDATE refresh_sessions SET revoked_at=clock_timestamp()
            WHERE session_id=TG_ARGV[0]::uuid AND facility_id=NEW.facility_id
              AND user_id=NEW.actor_user_id AND revoked_at IS NULL;
            IF NOT FOUND THEN RAISE EXCEPTION 'synthetic35_expected_live_session'; END IF;
            PERFORM nextval('synthetic35_revoke_seen');
            RETURN NEW;
        END$$;
    "#,
    )
    .execute(f.db.pool())
    .await
    .unwrap();
    sqlx::query(&format!("CREATE TRIGGER synthetic35_revoke AFTER INSERT ON laboratory_test_definition_commands FOR EACH ROW EXECUTE FUNCTION synthetic35_revoke('{session}')"))
        .execute(f.db.pool()).await.unwrap();

    const GRAPH_DIGEST: &str = r#"
        SELECT encode(sha256(convert_to(jsonb_build_object(
            'source',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM lab_tests t WHERE t.facility_id=$1),
            'search',(SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM search_documents d WHERE d.facility_id=$1 AND d.metadata->>'source_table'='lab_tests'),
            'revision',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM laboratory_test_definition_revisions r WHERE r.facility_id=$1),
            'command',(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM laboratory_test_definition_commands c WHERE c.facility_id=$1),
            'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM audit_events a WHERE a.facility_id=$1 AND a.event_type LIKE 'laboratory.catalog.%')
        )::text,'UTF8')),'hex')
    "#;
    let before: String = sqlx::query_scalar(GRAPH_DIGEST)
        .bind(f.actor.facility_id)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    let input = create("LATE35");
    let key = input.key();
    let error = definitions::command(f.db.pool(), f.actor.clone(), input.clone())
        .await
        .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::Authority)
    );
    assert!(sqlx::query_scalar::<_, bool>("SELECT is_called FROM synthetic35_revoke_seen")
        .fetch_one(f.db.pool()).await.unwrap(), "nontransactional evidence proves that the exact session was revoked after command publication was staged");
    let after: String = sqlx::query_scalar(GRAPH_DIGEST)
        .bind(f.actor.facility_id)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(
        after, before,
        "source, projection, revision, original and audit roll back"
    );
    assert!(
        definitions::receipt(f.db.pool(), f.actor.clone(), key)
            .await
            .unwrap()
            .is_none(),
        "the rollback also restores the original unrevoked session"
    );
    sqlx::query(
        "ALTER TABLE laboratory_test_definition_commands DISABLE TRIGGER synthetic35_revoke",
    )
    .execute(f.db.pool())
    .await
    .unwrap();
    assert_eq!(run(&f, input).await.client_request_id, key);
}
#[tokio::test]
async fn current_and_history_need_no_fresh_confirmation_but_commands_and_originals_do() {
    let f = F::new().await;
    let r = run(&f, create("FRESH35")).await;
    let mut actor = f.actor.clone();
    actor.authorization.ordinary_reauth_required = false;
    actor.authorization.original_password_verified_at = None;
    assert!(definitions::current(f.db.pool(), actor.clone(), f.test)
        .await
        .is_ok());
    assert!(
        definitions::history(f.db.pool(), actor.clone(), f.test, None, 26)
            .await
            .is_ok()
    );
    assert!(definitions::revision(
        f.db.pool(),
        actor.clone(),
        r.revision.subject_id,
        r.revision.id
    )
    .await
    .is_ok());
    assert!(
        definitions::command(f.db.pool(), actor.clone(), create("DENIED35"))
            .await
            .is_err()
    );
    assert!(
        definitions::receipt(f.db.pool(), actor, r.client_request_id)
            .await
            .is_err()
    );
}
#[tokio::test]
async fn immutable_evidence_refuses_update_delete_truncate_and_wrong_target_read() {
    let f = F::new().await;
    let r = run(&f, create("IMMUTABLE35")).await;
    for table in [
        "laboratory_test_definition_commands",
        "laboratory_test_definition_revisions",
    ] {
        assert!(
            sqlx::query(&format!("UPDATE {table} SET recorded_at=recorded_at"))
                .execute(f.db.pool())
                .await
                .is_err()
        );
        assert!(sqlx::query(&format!("DELETE FROM {table}"))
            .execute(f.db.pool())
            .await
            .is_err());
        assert!(sqlx::query(&format!("TRUNCATE {table} CASCADE"))
            .execute(f.db.pool())
            .await
            .is_err());
    }
    assert!(
        definitions::revision(f.db.pool(), f.actor.clone(), f.test, r.revision.id)
            .await
            .unwrap()
            .is_none()
    );
    let rows = definitions::history(f.db.pool(), f.actor.clone(), r.revision.subject_id, None, 2)
        .await
        .unwrap();
    let value = serde_json::to_value(&rows[0]).unwrap();
    assert!(
        value.get("reason").is_none()
            && value.get("before").is_none()
            && value.get("after").is_none()
    );
}
#[tokio::test]
async fn correction_preserves_captured_binding_and_new_order_observes_new_definition() {
    let f = F::new().await;
    let order = |id| hms_db::laboratory::NewLabOrder {
        id,
        facility_id: f.db.facility_id(),
        patient_id: f.patient,
        encounter_id: None,
        visit_id: None,
        test_ids: vec![f.test],
        panel_ids: vec![],
        priority: hms_domain::laboratory::LabPriority::Routine,
        actor_user_id: f.db.owner_user_id(),
    };
    let old_order = Uuid::new_v4();
    hms_db::laboratory::create_order(f.db.pool(), order(old_order))
        .await
        .unwrap();
    let original: Value = sqlx::query_scalar(
        "SELECT to_jsonb(l) FROM lab_order_tests l WHERE order_id=$1 AND test_id=$2",
    )
    .bind(old_order)
    .bind(f.test)
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    let before = state(&f, f.test).await;
    let r = run(
        &f,
        correction(f.test, &before.version, json!({"name":"New current name"})),
    )
    .await;
    let new_order = Uuid::new_v4();
    hms_db::laboratory::create_order(f.db.pool(), order(new_order))
        .await
        .unwrap();
    let retained: Value = sqlx::query_scalar(
        "SELECT to_jsonb(l) FROM lab_order_tests l WHERE order_id=$1 AND test_id=$2",
    )
    .bind(old_order)
    .bind(f.test)
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(original, retained);
    let name: String = sqlx::query_scalar(
        "SELECT definition_name FROM lab_order_tests WHERE order_id=$1 AND test_id=$2",
    )
    .bind(new_order)
    .bind(f.test)
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(name, r.revision.after.name);
}
#[tokio::test]
async fn default_correction_remains_modified_and_default_rerun_preserves_full_row() {
    let f = F::new().await;
    let id = Uuid::from_u128(hms_db::provision::DEFAULT_LAB_TEST_FBC_ID);
    let before = state(&f, id).await;
    let r = run(
        &f,
        correction(id, &before.version, json!({"name":"Facility revised FBC"})),
    )
    .await;
    assert!(r.revision.after.is_system_default && r.revision.after.is_facility_modified);
    let original: Value = sqlx::query_scalar("SELECT to_jsonb(t) FROM lab_tests t WHERE id=$1")
        .bind(id)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    let baseline = hms_db::provision::BaselineProvisioning::hms_local(
        hms_domain::deployment::DeploymentProfile::Hospital,
    );
    hms_db::provision::provision_baseline(f.db.pool(), &baseline)
        .await
        .unwrap();
    let retained: Value = sqlx::query_scalar("SELECT to_jsonb(t) FROM lab_tests t WHERE id=$1")
        .bind(id)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(original, retained);
}
#[tokio::test]
async fn foreign_search_owner_rolls_back_entire_correction() {
    let f = F::new().await;
    let before = state(&f, f.test).await;
    sqlx::query("UPDATE search_documents SET metadata=jsonb_set(metadata,'{source_table}','\"lab_panels\"'::jsonb) WHERE resource_id=$1 AND resource_type='laboratory'").bind(f.test).execute(f.db.pool()).await.unwrap();
    let error = definitions::command(
        f.db.pool(),
        f.actor.clone(),
        correction(f.test, &before.version, json!({"name":"Refused"})),
    )
    .await
    .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::ProjectionConflict)
    );
    assert_eq!(state(&f, f.test).await, before);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM laboratory_test_definition_commands")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}
#[tokio::test]
async fn revoked_feature_or_missing_manager_permission_cannot_publish() {
    let f = F::new().await;
    sqlx::query("DELETE FROM user_features WHERE user_id=$1 AND feature_key='laboratory'")
        .bind(f.actor.user_id)
        .execute(f.db.pool())
        .await
        .unwrap();
    assert!(
        definitions::command(f.db.pool(), f.actor.clone(), create("FEATURE35"))
            .await
            .is_err()
    );
    assert!(definitions::current(f.db.pool(), f.actor.clone(), f.test)
        .await
        .is_err());
    sqlx::query("INSERT INTO user_features(user_id,feature_key) VALUES($1,'laboratory')")
        .bind(f.actor.user_id)
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query("DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='laboratory.catalog.manage'").bind(f.actor.user_id).execute(f.db.pool()).await.unwrap();
    assert!(
        definitions::command(f.db.pool(), f.actor.clone(), create("PERMISSION35"))
            .await
            .is_err()
    );
}
#[tokio::test]
async fn max_i64_source_version_is_exact_and_allows_only_noop() {
    let f = F::new().await;
    sqlx::query("ALTER TABLE lab_tests DISABLE TRIGGER laboratory_test_definition")
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE lab_tests SET version=9223372036854775807 WHERE id=$1")
        .bind(f.test)
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query("ALTER TABLE lab_tests ENABLE TRIGGER laboratory_test_definition")
        .execute(f.db.pool())
        .await
        .unwrap();
    let before = state(&f, f.test).await;
    assert_eq!(before.version, "9223372036854775807");
    let error = definitions::command(
        f.db.pool(),
        f.actor.clone(),
        correction(f.test, &before.version, json!({"name":"Overflow"})),
    )
    .await
    .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::VersionExhausted)
    );
    let noop = run(
        &f,
        correction(f.test, &before.version, json!({"name":before.name})),
    )
    .await;
    assert!(!noop.revision.changed);
    assert_eq!(noop.revision.after, before);
}
#[tokio::test]
async fn foreign_target_is_not_exposed_or_correctable_and_facility_code_claims_are_independent() {
    let f = F::new().await;
    let foreign = Uuid::new_v4();
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) VALUES($1,'LAB35_FOREIGN','Synthetic foreign facility','hospital')").bind(foreign).execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,'SCOPED35','Foreign source','blood')").bind(id).bind(foreign).execute(f.db.pool()).await.unwrap();
    let error = definitions::current(f.db.pool(), f.actor.clone(), id)
        .await
        .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::NotFound)
    );
    let error = definitions::command(
        f.db.pool(),
        f.actor.clone(),
        correction(id, "1", json!({"name":"Wrong facility"})),
    )
    .await
    .unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::NotFound)
    );
    assert_ne!(run(&f, create("SCOPED35")).await.revision.subject_id, id);
}
#[tokio::test]
async fn missing_only_defaults_preserve_raw_inactive_custom_alias_owner() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    let baseline = hms_db::provision::BaselineProvisioning::hms_local(
        hms_domain::deployment::DeploymentProfile::Hospital,
    );
    // Migrations create the empty profile catalogue. Pre-seed only the
    // prerequisite profile and the exact facility identity used by the real
    // provisioner, leaving its laboratory defaults absent.
    sqlx::query("INSERT INTO deployment_profiles(code,label) VALUES('hospital','Synthetic hospital profile')")
        .execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO facilities(id,code,name,deployment_profile) VALUES($1,$2,$3,'hospital')",
    )
    .bind(baseline.facility_id)
    .bind(&baseline.facility_code)
    .bind(&baseline.facility_name)
    .execute(&pool)
    .await
    .unwrap();
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,is_active) VALUES($1,$2,' fbc ','Custom raw FBC','raw specimen',false)").bind(id).bind(baseline.facility_id).execute(&pool).await.unwrap();
    let before: Value = sqlx::query_scalar("SELECT to_jsonb(t) FROM lab_tests t WHERE id=$1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    for _ in 0..2 {
        hms_db::provision::provision_baseline(&pool, &baseline)
            .await
            .unwrap();
    }
    let after: Value = sqlx::query_scalar("SELECT to_jsonb(t) FROM lab_tests t WHERE id=$1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM lab_tests WHERE facility_id=$1 AND laboratory_test_code_key(code) COLLATE \"C\"='FBC'").bind(baseline.facility_id).fetch_one(&pool).await.unwrap();
    assert_eq!(count, 1);
}
