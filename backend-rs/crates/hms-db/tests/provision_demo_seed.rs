use hms_db::provision::{
    provision_baseline, provision_demo_seed, BaselineProvisioning, DemoSeedProfile,
};
use hms_domain::deployment::DeploymentProfile;
use hms_domain::ward::{
    HandoffStatus, MonitoringEventKind, NursingAlertSeverity, NursingAlertStatus,
    WardStockRequestStatus,
};
use sqlx::FromRow;

#[derive(Debug, FromRow, PartialEq)]
struct DemoCounts {
    patients: i64,
    contexts: i64,
    appointments: i64,
    visits: i64,
    encounters: i64,
    encounter_linked_notes: i64,
    admissions: i64,
    discharge_cases: i64,
    nursing_tasks: i64,
    medication_administrations: i64,
    treatment_sheets: i64,
    patient_vitals: i64,
    nursing_alerts: i64,
    monitoring_events: i64,
    fluid_balance_entries: i64,
    ward_stock_requests: i64,
    handoffs: i64,
    notes: i64,
    lab_orders: i64,
    lab_results: i64,
    invoices: i64,
    payments: i64,
    ward_rounds: i64,
}

#[tokio::test]
async fn smoke_demo_seed_covers_archetypes_and_refuses_to_replace_clinical_evidence() {
    let database =
        hms_db::test_support::TestDatabase::create().expect("test database is available");
    let pool = hms_db::connect(database.database_url())
        .await
        .expect("database connects");
    hms_db::migrate::run(&pool).await.expect("migrations apply");

    let baseline = BaselineProvisioning::hms_local(DeploymentProfile::Hospital);
    provision_baseline(&pool, &baseline)
        .await
        .expect("baseline provisions");

    provision_demo_seed(&pool, &baseline, DemoSeedProfile::Smoke)
        .await
        .expect("demo seed provisions");
    let first_counts = demo_counts(&pool, baseline.facility_id).await;
    for (code, indices) in [("FBC", 20), ("LFT", 9), ("U&E", 8)] {
        let (reports, valid): (i64, bool) = sqlx::query_as(
            "SELECT count(*), COALESCE(bool_and(r.unit IS NULL AND
                cardinality(string_to_array(r.value, ', '))=$3), false)
             FROM lab_results r JOIN lab_order_tests t ON t.order_id=r.order_id AND t.test_id=r.test_id
             WHERE r.facility_id=$1 AND t.definition_code=$2",
        )
        .bind(baseline.facility_id)
        .bind(code)
        .bind(indices)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(reports > 0 && valid, "invalid volume demo {code} reports");
    }
    let inconsistent: i64 = sqlx::query_scalar(
        "WITH courses AS (
            SELECT r.status, row_number() OVER (PARTITION BY r.patient_id ORDER BY r.prescribed_at DESC) AS n
            FROM prescriptions r JOIN patients p ON p.id = r.patient_id AND p.facility_id = r.facility_id
            WHERE p.facility_id=$1 AND p.patient_code LIKE 'DEMO-%'
         ) SELECT count(*) FROM courses
           WHERE status <> CASE WHEN n=1 THEN 'active' ELSE 'completed' END",
    ).bind(baseline.facility_id).fetch_one(&pool).await.unwrap();
    assert_eq!(
        inconsistent, 0,
        "only the newest synthetic order stays active"
    );

    let before_evidence = note_evidence_digest(&pool, baseline.facility_id).await;
    let denied = provision_demo_seed(&pool, &baseline, DemoSeedProfile::Smoke)
        .await
        .expect_err("retained clinical evidence requires an isolated fixture reset");
    assert_eq!(denied.to_string(), "demo_seed_existing_clinical_evidence");
    assert_eq!(
        note_evidence_digest(&pool, baseline.facility_id).await,
        before_evidence
    );
    let second_counts = demo_counts(&pool, baseline.facility_id).await;

    assert_eq!(first_counts, second_counts);
    assert_eq!(second_counts.patients, 50);
    assert_eq!(second_counts.contexts, 100);
    assert!(second_counts.appointments >= 30);
    assert_eq!(second_counts.appointments, second_counts.visits);
    assert!(second_counts.encounters >= second_counts.appointments);
    assert_eq!(second_counts.notes, second_counts.encounter_linked_notes);
    assert!(second_counts.admissions >= 5);
    assert!(second_counts.discharge_cases >= 1);
    assert!(second_counts.nursing_tasks >= 12);
    assert!(second_counts.medication_administrations >= 8);
    assert!(second_counts.treatment_sheets >= 4);
    assert!(second_counts.patient_vitals >= 30);
    assert!(second_counts.nursing_alerts >= 3);
    assert!(second_counts.monitoring_events >= 10);
    assert!(second_counts.fluid_balance_entries >= 15);
    assert!(second_counts.ward_stock_requests >= 5);
    assert!(second_counts.handoffs >= 5);
    assert!(second_counts.lab_results >= 50);
    assert!(second_counts.invoices >= second_counts.appointments);
    assert!(second_counts.ward_rounds >= 6);
    assert_eq!(
        unsupported_appointment_status_count(&pool, baseline.facility_id).await,
        0
    );
    let monitoring_events = hms_db::ward::list_monitoring_events(
        &pool,
        baseline.facility_id,
        None,
        second_counts.monitoring_events,
    )
    .await
    .expect("seeded monitoring events decode through production repository");
    assert!(monitoring_events
        .iter()
        .any(|event| matches!(event.event_kind, MonitoringEventKind::Observation)));
    assert!(monitoring_events
        .iter()
        .any(|event| matches!(event.event_kind, MonitoringEventKind::Rounding)));

    let handoffs =
        hms_db::ward::list_handoffs(&pool, baseline.facility_id, None, second_counts.handoffs)
            .await
            .expect("seeded handoffs decode through production repository");
    assert!(handoffs
        .iter()
        .any(|handoff| matches!(handoff.status, HandoffStatus::Draft)));
    assert!(handoffs
        .iter()
        .any(|handoff| matches!(handoff.status, HandoffStatus::Completed)));

    let nursing_alerts = hms_db::ward::list_nursing_alerts(
        &pool,
        baseline.facility_id,
        None,
        second_counts.nursing_alerts,
    )
    .await
    .expect("seeded nursing alerts decode through production repository");
    assert!(nursing_alerts
        .iter()
        .any(|alert| matches!(alert.severity, NursingAlertSeverity::High)));
    assert!(nursing_alerts
        .iter()
        .any(|alert| matches!(alert.severity, NursingAlertSeverity::Medium)));
    assert!(nursing_alerts
        .iter()
        .any(|alert| matches!(alert.status, NursingAlertStatus::Open)));
    assert!(nursing_alerts
        .iter()
        .any(|alert| matches!(alert.status, NursingAlertStatus::Acknowledged)));

    let ward_stock_requests = hms_db::ward::list_ward_stock_requests(
        &pool,
        baseline.facility_id,
        None,
        second_counts.ward_stock_requests,
    )
    .await
    .expect("seeded ward stock requests decode through production repository");
    assert!(ward_stock_requests
        .iter()
        .any(|request| matches!(request.status, WardStockRequestStatus::Approved)));
    assert!(ward_stock_requests
        .iter()
        .any(|request| matches!(request.status, WardStockRequestStatus::Fulfilled)));

    let archetype_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(DISTINCT replace(label, 'demo-seed: ', ''))
        FROM patient_contexts
        JOIN patients ON patients.id = patient_contexts.patient_id
        WHERE patients.facility_id = $1
          AND patients.patient_code LIKE 'DEMO-%'
          AND patient_contexts.context_kind = 'assigned'
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("archetype coverage query succeeds");
    assert_eq!(archetype_count, 9);

    let hospital_counts = demo_hospital_counts(&pool, baseline.facility_id).await;
    assert_eq!(hospital_counts.staff, 35);
    assert_eq!(hospital_counts.practitioners, 28);
    assert_eq!(hospital_counts.departments, 9);
    assert_eq!(hospital_counts.clinics, 6);
    assert_eq!(hospital_counts.wards, 9);
    assert_eq!(hospital_counts.beds, 183);
    assert!(hospital_counts.clinic_sessions >= 32);

    let visible_admitted_patient_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(*)
        FROM patients
        JOIN patient_contexts
          ON patient_contexts.patient_id = patients.id
         AND patient_contexts.facility_id = patients.facility_id
        JOIN staff_profiles
          ON staff_profiles.user_id = patient_contexts.user_id
         AND staff_profiles.facility_id = patients.facility_id
        JOIN practitioner_profiles
          ON practitioner_profiles.staff_id = staff_profiles.id
         AND practitioner_profiles.facility_id = patients.facility_id
        JOIN admission_cases
          ON admission_cases.patient_id = patients.id
         AND admission_cases.facility_id = patients.facility_id
        WHERE patients.facility_id = $1
          AND patients.patient_code LIKE 'DEMO-%'
          AND patient_contexts.context_kind = 'assigned'
          AND admission_cases.status IN ('admitted', 'discharge_pending')
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("visible admitted patient query succeeds");
    assert!(visible_admitted_patient_count >= 3);

    let rich_patient_id = sqlx::query_scalar::<_, uuid::Uuid>(
        r#"
        SELECT patients.id
        FROM patients
        JOIN admission_cases ON admission_cases.patient_id = patients.id
        WHERE patients.facility_id = $1
          AND patients.patient_code LIKE 'DEMO-%'
          AND admission_cases.status IN ('admitted', 'discharge_pending')
        ORDER BY patients.patient_code
        LIMIT 1
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("demo inpatient exists");
    let rich_patient = hms_db::patients::get_patient(&pool, baseline.facility_id, rich_patient_id)
        .await
        .expect("patient lookup succeeds")
        .expect("patient exists");
    let startup = hms_db::clinical::patient_chronicle_startup_for_patient(
        &pool,
        &rich_patient,
        10,
        25,
        None,
        hms_db::clinical::ChronicleTimelineFilters {
            include_unverified_lab_values: true,
            ..Default::default()
        },
    )
    .await
    .expect("chronicle startup loads");

    assert!(startup.active_admission.is_some());
    assert!(startup.encounters.len() > 1);
    let encounter_ids = startup
        .encounters
        .iter()
        .map(|encounter| encounter.id)
        .collect::<std::collections::HashSet<_>>();
    for entry in startup
        .timeline_entries
        .iter()
        .filter(|entry| entry.encounter_id.is_some())
    {
        assert!(encounter_ids.contains(&entry.encounter_id.unwrap()));
    }
    assert!(!startup.notes.is_empty());
    assert!(!startup.prescriptions.is_empty());
    assert!(!startup.chart_entries.is_empty());
    assert!(!startup.lab_results.is_empty());
    assert_eq!(startup.active_medications.len(), 1);
    assert_eq!(startup.active_medications[0].order_count, 1);
    assert!(!startup.active_medications[0].possible_overlap);
    assert!(startup
        .lab_results
        .iter()
        .any(|lab| !lab.previous.is_empty()));
    let tests = startup
        .lab_results
        .iter()
        .map(|lab| lab.test_id)
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(tests.len(), startup.lab_results.len());
    assert!(startup
        .timeline_entries
        .iter()
        .any(|entry| entry.entry_type == "ward_round"));
    assert!(startup
        .timeline_entries
        .iter()
        .any(|entry| entry.entry_type == "vitals"));
    assert!(startup
        .timeline_entries
        .iter()
        .any(|entry| entry.entry_type == "prescription"));
    assert!(startup
        .timeline_entries
        .iter()
        .any(|entry| entry.entry_type == "lab_result"));

    let outpatient_patient_id = sqlx::query_scalar::<_, uuid::Uuid>(
        r#"
        SELECT patients.id
        FROM patients
        WHERE patients.facility_id = $1
          AND patients.patient_code LIKE 'DEMO-%'
          AND NOT EXISTS (
              SELECT 1
              FROM admission_cases
              WHERE admission_cases.facility_id = patients.facility_id
                AND admission_cases.patient_id = patients.id
                AND admission_cases.status IN ('admitted', 'discharge_pending')
          )
        ORDER BY patients.patient_code
        LIMIT 1
        "#,
    )
    .bind(baseline.facility_id)
    .fetch_one(&pool)
    .await
    .expect("demo outpatient exists");
    let outpatient =
        hms_db::patients::get_patient(&pool, baseline.facility_id, outpatient_patient_id)
            .await
            .expect("outpatient lookup succeeds")
            .expect("outpatient exists");
    let outpatient_startup = hms_db::clinical::patient_chronicle_startup_for_patient(
        &pool,
        &outpatient,
        10,
        25,
        None,
        hms_db::clinical::ChronicleTimelineFilters {
            include_unverified_lab_values: true,
            ..Default::default()
        },
    )
    .await
    .expect("outpatient chronicle startup loads");
    assert!(outpatient_startup.active_admission.is_none());
    assert!(!outpatient_startup.notes.is_empty());
    assert!(!outpatient_startup.chart_entries.is_empty());
    assert!(!outpatient_startup.prescriptions.is_empty());
    assert!(!outpatient_startup.lab_results.is_empty());

    let linked_billing_path_exists = sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM invoices
            JOIN invoice_lines ON invoice_lines.invoice_id = invoices.id
            LEFT JOIN payments ON payments.invoice_id = invoices.id
            WHERE invoices.facility_id = $1
              AND invoices.patient_id = $2
              AND invoices.invoice_number LIKE 'DEMO-%'
              AND invoice_lines.description LIKE 'Synthetic %'
              AND payments.id IS NOT NULL
        )
        "#,
    )
    .bind(baseline.facility_id)
    .bind(rich_patient_id)
    .fetch_one(&pool)
    .await
    .expect("billing path query succeeds");
    assert!(linked_billing_path_exists);
    assert_demo_actor_links(&pool, baseline.facility_id).await;
}

#[tokio::test]
async fn staging_demo_seed_is_bounded_and_refuses_to_replace_clinical_evidence() {
    let database =
        hms_db::test_support::TestDatabase::create().expect("test database is available");
    let pool = hms_db::connect(database.database_url())
        .await
        .expect("database connects");
    hms_db::migrate::run(&pool).await.expect("migrations apply");

    let baseline = BaselineProvisioning::hms_local(DeploymentProfile::Hospital);
    provision_baseline(&pool, &baseline)
        .await
        .expect("baseline provisions");

    let sentinel_ward_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000100);
    let sentinel_clinic_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000101);
    let sentinel_session_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000102);
    let sentinel_org_unit_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000103);
    let sentinel_user_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000104);
    let sentinel_location_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000105);
    let sentinel_batch_id = uuid::Uuid::from_u128(0xe0000000000000000000000000000106);
    sqlx::query("INSERT INTO storage_locations(id,facility_id,code,name,location_type,temperature_zone) VALUES($1,$2,'DEMO-RETAINED-STOCK','Synthetic retained non-seed location','store','ambient')")
        .bind(sentinel_location_id).bind(baseline.facility_id).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO stock_batches(id,facility_id,item_id,location_id,batch_number,quantity_on_hand) VALUES($1,$2,$3,$4,'SYNTHETIC-RETAINED-DEMO-STOCK',7)")
        .bind(sentinel_batch_id).bind(baseline.facility_id)
        .bind(uuid::Uuid::from_u128(hms_db::provision::DEFAULT_INVENTORY_ITEM_PARACETAMOL_ID))
        .bind(sentinel_location_id).execute(&pool).await.unwrap();
    let retained_stock = |location_id, batch_id| {
        sqlx::query_scalar::<_, serde_json::Value>("SELECT jsonb_build_object('location',(SELECT to_jsonb(l) FROM storage_locations l WHERE id=$1),'batch',(SELECT to_jsonb(b) FROM stock_batches b WHERE id=$2))")
        .bind(location_id).bind(batch_id)
    };
    let before_stock = retained_stock(sentinel_location_id, sentinel_batch_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        sqlx::query("DELETE FROM storage_locations WHERE id=$1")
            .bind(sentinel_location_id)
            .execute(&pool)
            .await
            .is_err(),
        "demo cleanup cannot delete retained location identity"
    );
    sqlx::query(
        r#"
        INSERT INTO wards (id, facility_id, code, name, status)
        VALUES ($1, $2, 'demo-other', 'Non-seed Demo Ward', 'active')
        "#,
    )
    .bind(sentinel_ward_id)
    .bind(baseline.facility_id)
    .execute(&pool)
    .await
    .expect("sentinel non-seed demo ward inserts");
    sqlx::query(
        r#"
        INSERT INTO clinics (id, facility_id, code, name)
        VALUES ($1, $2, 'demo-other', 'Non-seed Demo Clinic')
        "#,
    )
    .bind(sentinel_clinic_id)
    .bind(baseline.facility_id)
    .execute(&pool)
    .await
    .expect("sentinel non-seed demo clinic inserts");
    sqlx::query(
        r#"
        INSERT INTO clinic_sessions (
            id,
            facility_id,
            clinic_id,
            owner_type,
            name,
            mode,
            starts_at,
            ends_at,
            capacity
        )
        VALUES ($1, $2, $3, 'clinic', 'Demo Non-seed Session', 'fixed_slot', now(), now() + interval '1 hour', 1)
        "#,
    )
    .bind(sentinel_session_id)
    .bind(baseline.facility_id)
    .bind(sentinel_clinic_id)
    .execute(&pool)
    .await
    .expect("sentinel non-seed demo session inserts");
    sqlx::query(
        r#"
        INSERT INTO organization_units (id, facility_id, code, name, unit_type)
        VALUES ($1, $2, 'DEMO-OTHER', 'Non-seed Demo Unit', 'department')
        "#,
    )
    .bind(sentinel_org_unit_id)
    .bind(baseline.facility_id)
    .execute(&pool)
    .await
    .expect("sentinel non-seed demo org unit inserts");
    sqlx::query(
        r#"
        INSERT INTO users (
            id,
            facility_id,
            email,
            display_name,
            password_hash,
            password_change_required,
            is_active
        )
        VALUES ($1, $2, 'seed.staff.other.9999@hms.local', 'Non-seed Staff-like User', 'disabled', TRUE, FALSE)
        "#,
    )
    .bind(sentinel_user_id)
    .bind(baseline.facility_id)
    .execute(&pool)
    .await
    .expect("sentinel staff-like user inserts");

    provision_demo_seed(&pool, &baseline, DemoSeedProfile::Staging)
        .await
        .expect("staging demo seed provisions");
    let first_counts = demo_counts(&pool, baseline.facility_id).await;
    assert_eq!(
        retained_stock(sentinel_location_id, sentinel_batch_id)
            .fetch_one(&pool)
            .await
            .unwrap(),
        before_stock,
        "first demo provisioning preserves unrelated exact location and stock evidence"
    );
    let before_evidence = note_evidence_digest(&pool, baseline.facility_id).await;
    let denied = provision_demo_seed(&pool, &baseline, DemoSeedProfile::Staging)
        .await
        .expect_err("retained clinical evidence requires an isolated fixture reset");
    assert_eq!(denied.to_string(), "demo_seed_existing_clinical_evidence");
    assert_eq!(
        note_evidence_digest(&pool, baseline.facility_id).await,
        before_evidence
    );
    let second_counts = demo_counts(&pool, baseline.facility_id).await;
    assert_eq!(
        retained_stock(sentinel_location_id, sentinel_batch_id)
            .fetch_one(&pool)
            .await
            .unwrap(),
        before_stock,
        "refused repeat demo provisioning preserves unrelated location and stock evidence"
    );

    assert_eq!(first_counts, second_counts);
    assert_eq!(second_counts.patients, 150);
    assert!(second_counts.appointments > 500);
    assert!(second_counts.encounters >= second_counts.appointments);
    assert_eq!(second_counts.notes, second_counts.encounter_linked_notes);
    assert!(second_counts.patient_vitals >= 6 * second_counts.admissions);
    assert!(second_counts.fluid_balance_entries >= 3 * second_counts.admissions);
    assert!(second_counts.ward_stock_requests >= second_counts.admissions);
    assert!(second_counts.handoffs >= second_counts.admissions);
    assert!(second_counts.ward_rounds >= 20);
    assert!(
        sentinel_ward_exists(&pool, baseline.facility_id, sentinel_ward_id).await,
        "demo seed cleanup must not delete non-seed demo-prefixed wards"
    );
    assert!(
        sentinel_setup_exists(
            &pool,
            baseline.facility_id,
            sentinel_clinic_id,
            sentinel_session_id,
            sentinel_org_unit_id,
            sentinel_user_id,
        )
        .await,
        "demo seed cleanup must not delete non-seed demo-prefixed setup"
    );
    assert_eq!(
        unsupported_appointment_status_count(&pool, baseline.facility_id).await,
        0
    );
}

async fn demo_counts(pool: &hms_db::PgPool, facility_id: uuid::Uuid) -> DemoCounts {
    sqlx::query_as::<_, DemoCounts>(
        r#"
        WITH demo_patients AS (
            SELECT id
            FROM patients
            WHERE facility_id = $1
              AND patient_code LIKE 'DEMO-%'
        ),
        demo_invoices AS (
            SELECT id
            FROM invoices
            WHERE facility_id = $1
              AND invoice_number LIKE 'DEMO-%'
        )
        SELECT
          (SELECT count(*) FROM demo_patients) AS patients,
          (SELECT count(*) FROM patient_contexts WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS contexts,
          (SELECT count(*) FROM appointments WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS appointments,
          (SELECT count(*) FROM visits WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS visits,
          (SELECT count(*) FROM encounters WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS encounters,
          (SELECT count(*) FROM clinical_notes WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients) AND encounter_id IS NOT NULL) AS encounter_linked_notes,
          (SELECT count(*) FROM admission_cases WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS admissions,
          (SELECT count(*) FROM discharge_cases WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS discharge_cases,
          (SELECT count(*) FROM nursing_tasks WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS nursing_tasks,
          (SELECT count(*) FROM medication_administrations WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS medication_administrations,
          (SELECT count(*) FROM treatment_sheets WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS treatment_sheets,
          (SELECT count(*) FROM patient_vitals WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS patient_vitals,
          (SELECT count(*) FROM nursing_alerts WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS nursing_alerts,
          (SELECT count(*) FROM monitoring_events WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS monitoring_events,
          (SELECT count(*) FROM fluid_balance_entries WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS fluid_balance_entries,
          (SELECT count(*) FROM ward_stock_requests WHERE facility_id = $1 AND ward_id IN (SELECT id FROM wards WHERE facility_id = $1 AND code LIKE 'demo-%')) AS ward_stock_requests,
          (SELECT count(*) FROM handoffs WHERE facility_id = $1 AND ward_id IN (SELECT id FROM wards WHERE facility_id = $1 AND code LIKE 'demo-%')) AS handoffs,
          (SELECT count(*) FROM clinical_notes WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS notes,
          (SELECT count(*) FROM lab_orders WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS lab_orders,
          (SELECT count(*) FROM lab_results WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS lab_results,
          (SELECT count(*) FROM demo_invoices) AS invoices,
          (SELECT count(*) FROM payments WHERE facility_id = $1 AND invoice_id IN (SELECT id FROM demo_invoices)) AS payments,
          (SELECT count(*) FROM ward_rounds WHERE facility_id = $1 AND patient_id IN (SELECT id FROM demo_patients)) AS ward_rounds
        "#,
    )
    .bind(facility_id)
    .fetch_one(pool)
    .await
    .expect("demo counts query succeeds")
}

#[derive(Debug, FromRow)]
struct DemoHospitalCounts {
    staff: i64,
    practitioners: i64,
    departments: i64,
    clinics: i64,
    clinic_sessions: i64,
    wards: i64,
    beds: i64,
}

async fn demo_hospital_counts(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
) -> DemoHospitalCounts {
    sqlx::query_as::<_, DemoHospitalCounts>(
        r#"
        SELECT
          (SELECT count(*) FROM staff_profiles WHERE facility_id = $1 AND employee_id LIKE '%-SEED-%') AS staff,
          (SELECT count(*) FROM practitioner_profiles WHERE facility_id = $1 AND fhir_practitioner_id LIKE 'Practitioner/seed-%') AS practitioners,
          (SELECT count(*) FROM organization_units WHERE facility_id = $1 AND code LIKE 'DEMO-%') AS departments,
          (SELECT count(*) FROM clinics WHERE facility_id = $1 AND code LIKE 'demo-%') AS clinics,
          (SELECT count(*) FROM clinic_sessions WHERE facility_id = $1 AND name LIKE 'Demo %') AS clinic_sessions,
          (SELECT count(*) FROM wards WHERE facility_id = $1 AND code LIKE 'demo-%') AS wards,
          (SELECT count(*) FROM beds WHERE facility_id = $1 AND ward_id IN (SELECT id FROM wards WHERE facility_id = $1 AND code LIKE 'demo-%')) AS beds
        "#,
    )
    .bind(facility_id)
    .fetch_one(pool)
    .await
    .expect("demo hospital counts query succeeds")
}

async fn assert_demo_actor_links(pool: &hms_db::PgPool, facility_id: uuid::Uuid) {
    let owner_user_id = uuid::Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let role_counts = sqlx::query_as::<_, DemoActorRoleCounts>(
        r#"
        WITH demo_patients AS (
            SELECT id
            FROM patients
            WHERE facility_id = $1
              AND patient_code LIKE 'DEMO-%'
        ),
        staff_roles AS (
            SELECT users.id AS user_id,
                   staff_profiles.department,
                   staff_profiles.position
            FROM users
            JOIN staff_profiles ON staff_profiles.user_id = users.id
            WHERE users.facility_id = $1
              AND users.email LIKE 'seed.staff.%'
        )
        SELECT
          (
            SELECT count(*)
            FROM appointments
            JOIN staff_roles ON staff_roles.user_id = appointments.practitioner_user_id
            WHERE appointments.facility_id = $1
              AND appointments.patient_id IN (SELECT id FROM demo_patients)
              AND appointments.clinic_session_id IS NOT NULL
              AND staff_roles.position LIKE 'Consultant%'
          ) AS doctor_appointments,
          (
            SELECT count(*)
            FROM visits
            JOIN staff_roles ON staff_roles.user_id = visits.created_by_user_id
            WHERE visits.facility_id = $1
              AND visits.patient_id IN (SELECT id FROM demo_patients)
              AND staff_roles.position = 'Front Desk Officer'
          ) AS receptionist_visits,
          (
            SELECT count(*)
            FROM chart_entries
            JOIN staff_roles ON staff_roles.user_id = chart_entries.created_by_user_id
            WHERE chart_entries.facility_id = $1
              AND chart_entries.patient_id IN (SELECT id FROM demo_patients)
              AND staff_roles.position IN ('Registered Nurse', 'Midwife', 'Emergency Nurse')
          ) AS nurse_chart_entries,
          (
            SELECT count(*)
            FROM lab_results
            JOIN staff_roles ON staff_roles.user_id = lab_results.entered_by_user_id
            WHERE lab_results.facility_id = $1
              AND lab_results.patient_id IN (SELECT id FROM demo_patients)
              AND staff_roles.position = 'Med. Lab. Scientist'
          ) AS lab_result_entries,
          (
            SELECT count(*)
            FROM invoices
            JOIN staff_roles ON staff_roles.user_id = invoices.issued_by_user_id
            WHERE invoices.facility_id = $1
              AND invoices.patient_id IN (SELECT id FROM demo_patients)
              AND staff_roles.position = 'Front Desk Officer'
          ) AS receptionist_invoices,
          (
            SELECT count(*)
            FROM ward_stock_requests
            JOIN staff_roles ON staff_roles.user_id = ward_stock_requests.fulfilled_by_user_id
            WHERE ward_stock_requests.facility_id = $1
              AND staff_roles.position = 'Clinical Pharmacist'
          ) AS pharmacist_stock_fulfillments,
          (
            SELECT count(*)
            FROM appointments
            WHERE appointments.facility_id = $1
              AND appointments.patient_id IN (SELECT id FROM demo_patients)
              AND appointments.practitioner_user_id = $2
          ) AS owner_appointments
        "#,
    )
    .bind(facility_id)
    .bind(owner_user_id)
    .fetch_one(pool)
    .await
    .expect("demo actor role query succeeds");

    assert!(role_counts.doctor_appointments > 0);
    assert!(role_counts.receptionist_visits > 0);
    assert!(role_counts.nurse_chart_entries > 0);
    assert!(role_counts.lab_result_entries > 0);
    assert!(role_counts.receptionist_invoices > 0);
    assert!(role_counts.pharmacist_stock_fulfillments > 0);
    assert_eq!(role_counts.owner_appointments, 0);
}

#[derive(Debug, FromRow)]
struct DemoActorRoleCounts {
    doctor_appointments: i64,
    receptionist_visits: i64,
    nurse_chart_entries: i64,
    lab_result_entries: i64,
    receptionist_invoices: i64,
    pharmacist_stock_fulfillments: i64,
    owner_appointments: i64,
}

async fn sentinel_ward_exists(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    ward_id: uuid::Uuid,
) -> bool {
    sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM wards
            WHERE facility_id = $1
              AND id = $2
              AND code = 'demo-other'
        )
        "#,
    )
    .bind(facility_id)
    .bind(ward_id)
    .fetch_one(pool)
    .await
    .expect("sentinel ward query succeeds")
}

async fn sentinel_setup_exists(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    clinic_id: uuid::Uuid,
    session_id: uuid::Uuid,
    org_unit_id: uuid::Uuid,
    user_id: uuid::Uuid,
) -> bool {
    sqlx::query_scalar::<_, bool>(
        r#"
        SELECT
          EXISTS (
              SELECT 1
              FROM clinics
              WHERE facility_id = $1
                AND id = $2
                AND code = 'demo-other'
          )
          AND EXISTS (
              SELECT 1
              FROM clinic_sessions
              WHERE facility_id = $1
                AND id = $3
                AND name = 'Demo Non-seed Session'
          )
          AND EXISTS (
              SELECT 1
              FROM organization_units
              WHERE facility_id = $1
                AND id = $4
                AND code = 'DEMO-OTHER'
          )
          AND EXISTS (
              SELECT 1
              FROM users
              WHERE facility_id = $1
                AND id = $5
                AND email = 'seed.staff.other.9999@hms.local'
          )
        "#,
    )
    .bind(facility_id)
    .bind(clinic_id)
    .bind(session_id)
    .bind(org_unit_id)
    .bind(user_id)
    .fetch_one(pool)
    .await
    .expect("sentinel setup query succeeds")
}

async fn unsupported_appointment_status_count(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
) -> i64 {
    sqlx::query_scalar::<_, i64>(
        r#"
        SELECT count(*)
        FROM appointments
        WHERE facility_id = $1
          AND status NOT IN ('scheduled', 'checked_in', 'completed', 'cancelled')
        "#,
    )
    .bind(facility_id)
    .fetch_one(pool)
    .await
    .expect("appointment status compatibility query succeeds")
}

async fn note_evidence_digest(pool: &hms_db::PgPool, facility: uuid::Uuid) -> String {
    sqlx::query_scalar("SELECT md5(concat((SELECT COALESCE(jsonb_agg(to_jsonb(n) ORDER BY n.id),'[]'::jsonb)::text FROM clinical_notes n WHERE n.facility_id=$1),(SELECT COALESCE(jsonb_agg(to_jsonb(v) ORDER BY v.id),'[]'::jsonb)::text FROM clinical_note_versions v WHERE v.facility_id=$1)))").bind(facility).fetch_one(pool).await.unwrap()
}
