use hms_db::test_support::TestDatabase;
use std::process::Command;
use uuid::Uuid;

#[tokio::test]
async fn clinical_demo_is_fresh_only_and_keeps_linked_events_without_network_policy() {
    assert!(std::env::var_os("HMS_TEST_DATABASE_URL").is_none());
    let db = TestDatabase::create().unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_hms-migrator"));
    command
        .env_clear()
        .env("HMS_DATABASE_URL", db.database_url())
        .env("HMS_BOOTSTRAP_ADMIN_PASSWORD", Uuid::new_v4().to_string())
        .env("HMS_BOOTSTRAP_ADMIN_EMAIL", "owner@example.invalid")
        .env("HMS_ENV", "development")
        .env("HMS_DEMO_SEED_PROFILE", "clinical");
    let result = command.output().unwrap();
    assert!(result.status.success(), "clinical demo must provision");
    let pool = hms_db::connect(db.database_url()).await.unwrap();
    command
        .env_remove("HMS_DEMO_SEED_PROFILE")
        .env("HMS_SEED_DEMO_DATA", "true");
    let result = command.output().unwrap();
    assert!(!result.status.success());
    assert!(
        String::from_utf8_lossy(&result.stderr).contains("clinical demo requires a fresh database")
    );
    let facility = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .unwrap()
        .unwrap();
    let policy = hms_db::network::get_policy(&pool, facility).await.unwrap();
    assert!(!policy.configured);
    assert_eq!(policy.version, 0);
    assert!(policy.onsite_cidrs.is_empty());
    // All three reports are comparable across baseline, admission and repeat.
    // An aggregate panel unit would mislabel its mixed-unit components.
    for (code, indices) in [("FBC", 20), ("LFT", 9), ("U&E", 8)] {
        let series: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM (
                SELECT r.patient_id, r.test_id FROM lab_results r
                JOIN lab_order_tests t ON t.order_id=r.order_id AND t.test_id=r.test_id
                JOIN lab_orders o ON o.id=r.order_id
                WHERE t.definition_code=$1 AND r.unit IS NULL AND r.status='verified'
                  AND cardinality(string_to_array(r.value, ', '))=$2
                GROUP BY r.patient_id, r.test_id HAVING count(DISTINCT r.value)=3
                  AND count(DISTINCT r.specimen_id)=3 AND count(DISTINCT r.verified_at)=3
                  AND count(DISTINCT o.encounter_id)=2
            ) AS reports",
        )
        .bind(code)
        .bind(indices)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(series, 1, "missing serial {code} reports");
    }
    for (sql,expected) in [
        ("SELECT count(*) FROM facility_network_policy_versions",0),
        ("SELECT count(*) FROM facility_network_policy_commands",0),
        ("SELECT count(*) FROM patients",5),
        ("SELECT count(*) FROM receipts r JOIN payments p ON p.id=r.payment_id JOIN invoices i ON i.id=p.invoice_id JOIN encounters e ON e.id=i.encounter_id AND e.visit_id=i.visit_id WHERE r.amount_minor=p.amount_minor AND p.amount_minor=i.gross_amount_minor",8),
        ("SELECT count(*) FROM patient_vitals",16),
        ("SELECT count(*) FROM chart_entries WHERE encounter_id IS NOT NULL",140),
        ("SELECT count(*) FROM nursing_tasks WHERE status='open'",2),
        ("SELECT count(DISTINCT display_name) FROM users JOIN staff_profiles s ON s.user_id=users.id WHERE is_active",35),
        ("SELECT count(*) FROM admission_placements WHERE ended_at IS NULL AND origin='activation'",2),
        ("SELECT count(*) FROM encounters",10),
        ("SELECT count(*) FROM clinical_notes n JOIN clinical_note_versions v ON v.note_id=n.id AND v.body=n.body AND v.created_by_user_id=n.created_by_user_id JOIN encounters e ON e.id=n.encounter_id AND e.patient_id=n.patient_id WHERE n.created_at BETWEEN e.started_at AND COALESCE(e.ended_at,now())",34),
        ("SELECT count(*) FROM lab_orders WHERE status='ordered'",1),
        ("SELECT count(*) FROM lab_results r JOIN lab_orders o ON o.id=r.order_id JOIN lab_specimens s ON s.id=r.specimen_id AND s.order_id=o.id JOIN lab_order_tests t ON t.order_id=o.id AND t.test_id=r.test_id WHERE o.ordered_at<s.collected_at AND s.collected_at<r.entered_at AND r.entered_at<r.verified_at AND r.verified_at<=now() AND r.entered_by_user_id<>r.verified_by_user_id AND t.definition_code IS NOT NULL",24),
        ("SELECT count(*) FROM medication_administrations a JOIN prescriptions p ON p.id=a.prescription_id AND p.patient_id=a.patient_id WHERE a.administered_at>=p.prescribed_at AND a.administered_at<=now()",6),
    ] {
        let actual:i64=sqlx::query_scalar(sql).fetch_one(&pool).await.unwrap();
        assert_eq!(actual,expected,"{sql}");
    }
}

#[test]
fn clinical_seed_rejects_non_development_before_connecting() {
    for env in ["production", "staging", ""] {
        let result = Command::new(env!("CARGO_BIN_EXE_hms-migrator"))
            .env_clear()
            .env("HMS_DATABASE_URL", "invalid")
            .env("HMS_DEMO_SEED_PROFILE", "clinical")
            .env("HMS_ENV", env)
            .output()
            .unwrap();
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr)
            .contains("clinical demo requires an isolated development hospital"));
    }
}

#[test]
fn clinical_seed_rejects_remote_database_before_connecting() {
    for url in [
        "postgres://192.0.2.1/fixture",
        "postgres://127.0.0.1/fixture?host=192.0.2.1",
    ] {
        let result = Command::new(env!("CARGO_BIN_EXE_hms-migrator"))
            .env_clear()
            .env("HMS_DATABASE_URL", url)
            .env("HMS_SEED_DEMO_DATA", "true")
            .env("HMS_ENV", "development")
            .output()
            .unwrap();
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr)
            .contains("clinical demo requires a loopback database"));
    }
}
