use hms_db::provision::{
    provision_baseline, provision_performance_seed, BaselineProvisioning, PerformanceSeedConfig,
};
use hms_domain::deployment::DeploymentProfile;
use std::collections::BTreeMap;

#[test]
fn migration_versions_are_unique() {
    let migrations_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../migrations");
    let mut versions: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for entry in std::fs::read_dir(&migrations_dir).expect("migrations directory is readable") {
        let entry = entry.expect("migration directory entry is readable");
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if !file_name.ends_with(".sql") {
            continue;
        }

        let Some((version, _description)) = file_name.split_once('_') else {
            continue;
        };
        if version.chars().all(|ch| ch.is_ascii_digit()) {
            versions
                .entry(version.to_owned())
                .or_default()
                .push(file_name);
        }
    }

    let duplicates: Vec<_> = versions
        .into_iter()
        .filter(|(_version, files)| files.len() > 1)
        .collect();
    assert!(
        duplicates.is_empty(),
        "duplicate migration versions found: {duplicates:?}"
    );
}

#[tokio::test]
async fn migrations_apply_to_fresh_database_and_seed_baseline() {
    let database =
        hms_db::test_support::TestDatabase::create().expect("test database is available");
    let pool = hms_db::connect(database.database_url())
        .await
        .expect("database connects");

    hms_db::migrate::run(&pool).await.expect("migrations apply");
    provision_baseline(
        &pool,
        &BaselineProvisioning::hms_local(DeploymentProfile::Hospital),
    )
    .await
    .expect("baseline provisions");

    let patient_count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM patients")
        .fetch_one(&pool)
        .await
        .expect("patient count query succeeds");
    let profile_count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM deployment_profiles")
        .fetch_one(&pool)
        .await
        .expect("profile count query succeeds");
    let chronicle_count =
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM patient_chronicle_read_models")
            .fetch_one(&pool)
            .await
            .expect("chronicle count query succeeds");
    for index_name in [
        "patients_registry_code_sort_idx",
        "patients_registry_status_code_sort_idx",
        "patients_registry_name_sort_idx",
        "patients_registry_status_name_sort_idx",
        "patients_registry_dob_sort_idx",
        "patients_registry_status_dob_sort_idx",
        "patients_registry_sex_sort_idx",
        "patients_registry_status_sex_sort_idx",
        "patients_registry_status_sort_idx",
        "clinical_notes_discharge_summary_signed_idx",
        "pharmacy_fulfillments_discharge_clearance_idx",
    ] {
        let exists = sqlx::query_scalar::<_, bool>("SELECT to_regclass($1) IS NOT NULL")
            .bind(index_name)
            .fetch_one(&pool)
            .await
            .expect("index existence query succeeds");
        assert!(exists, "patient registry sort index {index_name} exists");
    }

    assert!(profile_count >= 8);
    assert_eq!(patient_count, 2);
    assert_eq!(chronicle_count, 2);
}

#[tokio::test]
async fn baseline_without_demo_patients_skips_patient_insurance_seed_rows() {
    let database =
        hms_db::test_support::TestDatabase::create().expect("test database is available");
    let pool = hms_db::connect(database.database_url())
        .await
        .expect("database connects");
    let baseline = BaselineProvisioning {
        seed_demo_patients: false,
        ..BaselineProvisioning::hms_local(DeploymentProfile::Hospital)
    };

    hms_db::migrate::run(&pool).await.expect("migrations apply");
    provision_baseline(&pool, &baseline)
        .await
        .expect("baseline provisions without demo patients");

    let patient_count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM patients")
        .fetch_one(&pool)
        .await
        .expect("patient count query succeeds");
    let patient_insurance_count =
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM patient_insurances")
            .fetch_one(&pool)
            .await
            .expect("patient insurance count query succeeds");
    let insurance_plan_count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM insurance_plans")
        .fetch_one(&pool)
        .await
        .expect("insurance plan count query succeeds");

    assert_eq!(patient_count, 0);
    assert_eq!(patient_insurance_count, 0);
    assert!(insurance_plan_count >= 2);
}

#[tokio::test]
async fn performance_seed_is_synthetic_scoped_and_idempotent() {
    let database =
        hms_db::test_support::TestDatabase::create().expect("test database is available");
    let pool = hms_db::connect(database.database_url())
        .await
        .expect("database connects");
    let baseline = BaselineProvisioning::hms_local(DeploymentProfile::Hospital);
    let seed = PerformanceSeedConfig {
        patient_count: 12,
        chronicled_patient_count: 4,
        notes_per_chronicle_patient: 3,
        lab_order_count: 6,
        inventory_item_count: 5,
        admission_count: 3,
        invoice_count: 6,
    };

    hms_db::migrate::run(&pool).await.expect("migrations apply");
    provision_baseline(&pool, &baseline)
        .await
        .expect("baseline provisions");
    provision_performance_seed(&pool, &baseline, seed)
        .await
        .expect("performance seed provisions");
    let placement_before: serde_json::Value = sqlx::query_scalar("SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.id),'[]'::jsonb) FROM admission_placements e JOIN patients p ON p.id=e.patient_id WHERE e.facility_id=$1 AND p.patient_code ~ '^PERF-[0-9]{6}$'").bind(baseline.facility_id).fetch_one(&pool).await.unwrap();
    sqlx::query("UPDATE patients SET first_name='Synthetic edited name' WHERE facility_id=$1 AND patient_code='PERF-000001'").bind(baseline.facility_id).execute(&pool).await.unwrap();
    let user_note = uuid::Uuid::new_v4();
    let patient_id = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND patient_code='PERF-000001'",
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    hms_db::clinical::create_note(
        &pool,
        hms_db::clinical::NewClinicalNote {
            id: user_note,
            facility_id: baseline.facility_id,
            patient_id,
            encounter_id: None,
            note_type: hms_domain::clinical::ClinicalNoteType::DoctorNote,
            title: "Synthetic user-authored note".into(),
            body: "Synthetic preserved narrative".into(),
            actor_user_id: uuid::Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        },
    )
    .await
    .expect("later user note uses the persisted note and immutable version shape");
    provision_performance_seed(&pool, &baseline, seed)
        .await
        .expect("performance seed is idempotent");

    let placement_after: serde_json::Value = sqlx::query_scalar("SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.id),'[]'::jsonb) FROM admission_placements e JOIN patients p ON p.id=e.patient_id WHERE e.facility_id=$1 AND p.patient_code ~ '^PERF-[0-9]{6}$'").bind(baseline.facility_id).fetch_one(&pool).await.unwrap();
    assert!(
        placement_before == placement_after,
        "all immutable placement bytes survive reseeding"
    );
    let user_preserved: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM clinical_notes WHERE id=$1) AND EXISTS(SELECT 1 FROM patients WHERE facility_id=$2 AND patient_code='PERF-000001' AND first_name='Synthetic edited name')").bind(user_note).bind(baseline.facility_id).fetch_one(&pool).await.unwrap();
    assert!(
        user_preserved,
        "later synthetic user work remains unchanged"
    );
    let changed = PerformanceSeedConfig {
        patient_count: 13,
        ..seed
    };
    assert_eq!(
        provision_performance_seed(&pool, &baseline, changed)
            .await
            .unwrap_err()
            .to_string(),
        "performance_seed_configuration_changed_use_fresh_database"
    );
    let receipts: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_events WHERE facility_id=$1 AND event_type='performance.seed.provisioned'").bind(baseline.facility_id).fetch_one(&pool).await.unwrap();
    assert_eq!(receipts, 1);
    let perf_patient_count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM patients WHERE facility_id = $1 AND patient_code ~ '^PERF-[0-9]{6}$'",
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("perf patient count query succeeds");
    let perf_context_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(*)
        FROM patient_contexts
        WHERE facility_id = $1
          AND label = 'performance-seed'
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("perf context count query succeeds");
    let perf_note_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(*)
        FROM clinical_notes
        WHERE facility_id = $1
          AND title LIKE 'Performance note %'
          AND body = 'Synthetic clinical performance seed note. No patient-identifying content.'
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("perf note count query succeeds");
    let lab_order_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(*)
        FROM lab_orders
        WHERE facility_id = $1
          AND id::text LIKE '71000000-%'
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("lab order count query succeeds");
    let inventory_item_count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM inventory_items WHERE facility_id = $1 AND code ~ '^PERF-MED-[0-9]{6}$'",
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("inventory item count query succeeds");
    let admission_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(*)
        FROM admission_cases
        WHERE facility_id = $1
          AND id::text LIKE '52000000-%'
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("admission count query succeeds");
    let invoice_count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM invoices WHERE facility_id = $1 AND invoice_number ~ '^PERF-[0-9]{8}$'",
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("invoice count query succeeds");

    assert_eq!(perf_patient_count, i64::from(seed.patient_count));
    assert_eq!(perf_context_count, i64::from(seed.patient_count));
    assert_eq!(
        perf_note_count,
        i64::from(seed.chronicled_patient_count * seed.notes_per_chronicle_patient)
    );
    assert_eq!(lab_order_count, i64::from(seed.lab_order_count));
    assert_eq!(inventory_item_count, i64::from(seed.inventory_item_count));
    assert_eq!(admission_count, i64::from(seed.admission_count));
    assert_eq!(invoice_count, i64::from(seed.invoice_count));
}

#[tokio::test]
async fn performance_seed_refuses_unreceipted_namespace_and_preserves_existing_patient() {
    let db = hms_db::test_support::TestDb::hospital().await.unwrap();
    let baseline = BaselineProvisioning::hms_local(DeploymentProfile::Hospital);
    let existing = db
        .scenario("unreceipted-performance")
        .registered_patient()
        .await
        .unwrap();
    sqlx::query("UPDATE patients SET patient_code='PERF-000001' WHERE id=$1")
        .bind(existing.id)
        .execute(db.pool())
        .await
        .unwrap();
    let config = PerformanceSeedConfig {
        patient_count: 2,
        chronicled_patient_count: 0,
        notes_per_chronicle_patient: 0,
        lab_order_count: 0,
        inventory_item_count: 0,
        admission_count: 0,
        invoice_count: 0,
    };
    assert_eq!(
        provision_performance_seed(db.pool(), &baseline, config)
            .await
            .unwrap_err()
            .to_string(),
        "performance_seed_existing_synthetic_evidence_use_fresh_database"
    );
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM patients WHERE id=$1 AND patient_code='PERF-000001'",
    )
    .bind(existing.id)
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(count, 1);
}
#[tokio::test]
async fn performance_seed_concurrent_same_config_has_one_receipt_and_bounded_lock_wait() {
    let db = hms_db::test_support::TestDb::hospital().await.unwrap();
    let baseline = BaselineProvisioning::hms_local(DeploymentProfile::Hospital);
    let config = PerformanceSeedConfig {
        patient_count: 2,
        chronicled_patient_count: 0,
        notes_per_chronicle_patient: 0,
        lab_order_count: 0,
        inventory_item_count: 0,
        admission_count: 1,
        invoice_count: 0,
    };
    let mut held = db.pool().begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('hms.performance_seed.reserved_namespace',0))").execute(&mut *held).await.unwrap();
    let failed = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        provision_performance_seed(db.pool(), &baseline, config),
    )
    .await
    .expect("actual seed lock wait is bounded");
    assert!(failed.is_err(), "competing seed must respect lock_timeout");
    let holder: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *held)
        .await
        .unwrap();
    let pool = db.pool().clone();
    let canceled_baseline = baseline.clone();
    let canceled =
        tokio::spawn(
            async move { provision_performance_seed(&pool, &canceled_baseline, config).await },
        );
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let blocked: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)))").bind(holder).fetch_one(db.pool()).await.unwrap();
            if blocked { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.expect("actual seed waits for the held publication lock");
    canceled.abort();
    assert!(canceled.await.unwrap_err().is_cancelled());
    held.rollback().await.unwrap();
    let (first, second) = tokio::join!(
        provision_performance_seed(db.pool(), &baseline, config),
        provision_performance_seed(db.pool(), &baseline, config)
    );
    first.unwrap();
    second.unwrap();
    let counts: (i64,i64) = sqlx::query_as("SELECT (SELECT count(*) FROM audit_events WHERE facility_id=$1 AND event_type='performance.seed.provisioned'),(SELECT count(*) FROM patients WHERE facility_id=$1 AND patient_code ~ '^PERF-[0-9]{6}$')").bind(baseline.facility_id).fetch_one(db.pool()).await.unwrap();
    assert_eq!(counts, (1, 2));
}

#[tokio::test]
async fn workspace_role_upgrade_only_maps_known_clinical_profiles() {
    use hms_db::schema_compatibility::{require_runtime_schema, WORKSPACE_ROLE_BREAKING_EPOCH};
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    let predecessor = sqlx::migrate::Migrator {
        migrations: std::borrow::Cow::Owned(
            hms_db::migrate::MIGRATOR
                .iter()
                .filter(|migration| migration.version < WORKSPACE_ROLE_BREAKING_EPOCH)
                .cloned()
                .collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    };
    predecessor.run(&pool).await.unwrap();
    assert!(require_runtime_schema(&pool).await.is_err());
    sqlx::raw_sql(
        "INSERT INTO deployment_profiles (code, label) VALUES ('clinic', 'Clinic') ON CONFLICT DO NOTHING;
         INSERT INTO facilities (id, code, name, deployment_profile)
            VALUES (gen_random_uuid(), 'TEST', 'Synthetic', 'clinic');
         INSERT INTO users (id, facility_id, email, display_name, password_hash)
            SELECT gen_random_uuid(), id, n || '@example.invalid', n::text, 'disabled'
            FROM facilities CROSS JOIN generate_series(1,4) n WHERE code = 'TEST';
         INSERT INTO staff_profiles (id, facility_id, user_id, employee_id, department, position, hire_date)
            SELECT gen_random_uuid(), facility_id, id, display_name, 'Clinical',
                   CASE display_name WHEN '1' THEN '  Registered Nurse ' WHEN '2' THEN 'Doctor'
                   WHEN '3' THEN 'Nurse assistant' ELSE 'Nurse' END, current_date FROM users;
         INSERT INTO practitioner_profiles (id, facility_id, staff_id, license_number, specialization, qualification)
            SELECT gen_random_uuid(), facility_id, id, employee_id, 'Synthetic', 'Synthetic'
            FROM staff_profiles WHERE employee_id <> '4';",
    )
    .execute(&pool)
    .await
    .unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    require_runtime_schema(&pool).await.unwrap();
    let roles: Vec<Option<String>> =
        sqlx::query_scalar("SELECT workspace_role FROM staff_profiles ORDER BY employee_id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        roles,
        [Some("nurse".into()), Some("doctor".into()), None, None]
    );
    sqlx::query("ALTER TABLE staff_profiles DROP CONSTRAINT staff_profiles_workspace_role_check")
        .execute(&pool)
        .await
        .unwrap();
    assert!(require_runtime_schema(&pool).await.is_err());
}
