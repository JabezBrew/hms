//! Static/unrun proposal. Exercise the actual normal binary, not the read-only probe.
use std::{
    borrow::Cow,
    collections::BTreeMap,
    process::{Child, Command, Output, Stdio},
    time::{Duration, Instant},
};
use uuid::Uuid;

struct OwnedChild(Option<Child>);
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if let Some(child) = self.0.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tokio::test]
async fn hostile033_normal_cli_refuses_before_pending034_or_requested_seed_writes() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    let historical = sqlx::migrate::Migrator {
        migrations: Cow::Owned(
            hms_db::migrate::MIGRATOR
                .iter()
                .filter(|migration| migration.version < 202611040034)
                .cloned()
                .collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    };
    historical.run(&pool).await.unwrap();
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(&pool)
            .await
            .unwrap(),
        202611030033
    );
    sqlx::query("ALTER TABLE lab_tests DISABLE TRIGGER laboratory_test_definition")
        .execute(&pool)
        .await
        .unwrap();
    let before = application_state(&pool).await;
    let history_before: (i64, i64) =
        sqlx::query_as("SELECT count(*)::bigint,max(version) FROM _sqlx_migrations")
            .fetch_one(&pool)
            .await
            .unwrap();
    let facility = Uuid::new_v4();
    let refused = normal_new_seed(database.database_url(), facility);
    let after = application_state(&pool).await;
    let history_after: (i64, i64) =
        sqlx::query_as("SELECT count(*)::bigint,max(version) FROM _sqlx_migrations")
            .fetch_one(&pool)
            .await
            .unwrap();
    let snapshot_columns:i64=sqlx::query_scalar("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='lab_order_tests' AND column_name LIKE 'definition_%'").fetch_one(&pool).await.unwrap();
    sqlx::query("ALTER TABLE lab_tests ENABLE TRIGGER laboratory_test_definition")
        .execute(&pool)
        .await
        .unwrap();
    assert!(!refused.status.success() && refused.stdout.is_empty());
    assert!(
        refused.stderr == b"Error: Database migration admission could not be confirmed.\n",
        "normal complete configuration must fail at intended pre-write admission"
    );
    assert!(
        before == after && history_before == history_after && snapshot_columns == 0,
        "pending034/history/projection/baseline/demo/performance writes cannot publish"
    );
    assert_eq!(history_after.1, 202611030033);
    // Same previously noncompleted request and complete environment, now valid.
    let accepted = normal_new_seed(database.database_url(), facility);
    assert!(
        accepted.status.success(),
        "restored legitimate033 CLI upgrade+seed succeeds"
    );
    let (current,receipts):(i64,i64)=sqlx::query_as("SELECT (SELECT max(version) FROM _sqlx_migrations),(SELECT count(*) FROM audit_events WHERE event_type='performance.seed.provisioned')").fetch_one(&pool).await.unwrap();
    let latest = hms_db::migrate::MIGRATOR
        .iter()
        .map(|entry| entry.version)
        .max()
        .unwrap();
    assert_eq!((current, receipts), (latest, 1));
    pool.close().await;
}

#[tokio::test]
async fn partial034_normal_cli_refuses_before_history_creation() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    sqlx::raw_sql("CREATE FUNCTION laboratory_ordered_definition_valid(text,bigint,timestamptz,text,text,text,text,text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true'")
        .execute(&pool).await.unwrap();
    let before:String=sqlx::query_scalar("SELECT md5(pg_get_functiondef('laboratory_ordered_definition_valid(text,bigint,timestamptz,text,text,text,text,text)'::regprocedure))").fetch_one(&pool).await.unwrap();
    let refused = normal_new_seed(database.database_url(), Uuid::new_v4());
    let after:String=sqlx::query_scalar("SELECT md5(pg_get_functiondef('laboratory_ordered_definition_valid(text,bigint,timestamptz,text,text,text,text,text)'::regprocedure))").fetch_one(&pool).await.unwrap();
    let (history,tables):(bool,i64)=sqlx::query_as("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL,(SELECT count(*) FROM information_schema.tables WHERE table_schema='public')").fetch_one(&pool).await.unwrap();
    assert!(!refused.status.success() && refused.stdout.is_empty());
    assert!(refused.stderr == b"Error: Database migration admission could not be confirmed.\n");
    assert!(
        !history && tables == 0 && before == after,
        "no history/DDL/seed writes on a partial additive layout"
    );
    pool.close().await;
}

fn normal_new_seed(url: &str, facility: Uuid) -> Output {
    let child = Command::new(env!("CARGO_BIN_EXE_hms-migrator"))
        .env_clear()
        .env("HMS_DATABASE_URL", url)
        .env("HMS_DATABASE_MAX_CONNECTIONS", "2")
        .env("HMS_ENV", "development")
        .env("HMS_DEPLOYMENT_PROFILE", "hospital")
        .env("HMS_FACILITY_ID", facility.to_string())
        .env("HMS_FACILITY_CODE", "S34_CLI")
        .env("HMS_FACILITY_NAME", "Synthetic schema34 fixture")
        .env("HMS_BOOTSTRAP_ADMIN_EMAIL", "s34-owner@example.invalid")
        .env("HMS_BOOTSTRAP_ADMIN_NAME", "Synthetic schema34 operator")
        .env(
            "HMS_BOOTSTRAP_ADMIN_PASSWORD",
            "Synthetic-schema34-fixture!",
        )
        .env("HMS_PROVISION_BASELINE", "true")
        .env("HMS_PERF_SEED_SCALE", "small")
        .env("HMS_SEED_DEMO_DATA", "false")
        .env("HMS_SEARCH_INDEX_REBUILD", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("start exact normal migrator binary");
    let mut owned = OwnedChild(Some(child));
    let started = Instant::now();
    loop {
        if owned
            .0
            .as_mut()
            .unwrap()
            .try_wait()
            .expect("inspect owned CLI")
            .is_some()
        {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(180),
            "normal seed CLI exceeded bounded deadline"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    owned
        .0
        .take()
        .unwrap()
        .wait_with_output()
        .expect("reap completed CLI and capture output")
}

// Only scalar fingerprints/counts cross the database boundary. No row bodies or
// synthetic patient labels are returned or printed by this conservation witness.
async fn application_state(pool: &hms_db::PgPool) -> BTreeMap<String, (i64, String)> {
    let tables: Vec<String> = sqlx::query_scalar("SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN('r','p') AND c.relname <> '_sqlx_migrations' ORDER BY c.relname")
        .fetch_all(pool).await.unwrap();
    let mut state = BTreeMap::new();
    for table in tables {
        let escaped = table.replace('"', "\"\"");
        let sql = format!("SELECT count(*)::bigint,md5(COALESCE(string_agg(md5(to_jsonb(state_row)::text),'' ORDER BY md5(to_jsonb(state_row)::text)),'')) FROM public.\"{escaped}\" state_row");
        let facts: (i64, String) = sqlx::query_as(&sql).fetch_one(pool).await.unwrap();
        state.insert(table, facts);
    }
    state
}

#[tokio::test]
async fn recorded034_without_capture_guard_refuses_new_seed_before_any_application_write() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    hms_db::schema_compatibility::require_runtime_schema(&pool)
        .await
        .unwrap();
    let (recorded, completed): (bool, i64) = sqlx::query_as("SELECT EXISTS(SELECT 1 FROM _sqlx_migrations WHERE version=202611040034 AND success),(SELECT count(*) FROM audit_events WHERE event_type='performance.seed.provisioned')")
        .fetch_one(&pool).await.unwrap();
    assert!(
        recorded && completed == 0,
        "this is a NEW seed request on a recorded current schema"
    );
    let facility = Uuid::new_v4();
    let before = application_state(&pool).await;
    sqlx::query("ALTER TABLE lab_order_tests DISABLE TRIGGER laboratory_ordered_definition_guard")
        .execute(&pool)
        .await
        .unwrap();
    let refused = normal_new_seed(database.database_url(), facility);
    let after = application_state(&pool).await;
    // Restore intentionally faulted layout before any behavioral assertion.
    sqlx::query("ALTER TABLE lab_order_tests ENABLE TRIGGER laboratory_ordered_definition_guard")
        .execute(&pool)
        .await
        .unwrap();
    assert!(!refused.status.success() && refused.stdout.is_empty());
    assert!(
        refused.stderr == b"Error: Database migration admission could not be confirmed.\n",
        "intended live-layout rejection, never missing configuration or original-receipt success"
    );
    assert!(
        before == after,
        "no baseline, seed, projection or audit row is published or changed"
    );
    hms_db::schema_compatibility::require_runtime_schema(&pool)
        .await
        .unwrap();
    // Same complete clean environment, same previously noncompleted request.
    // Success must genuinely publish new captured links and a first receipt.
    let accepted = normal_new_seed(database.database_url(), facility);
    assert!(
        accepted.status.success(),
        "valid-layout paired normal CLI/seed control succeeds"
    );
    let (patients, links, captured, unknown, receipts, documents): (i64,i64,i64,i64,i64,i64) = sqlx::query_as("SELECT (SELECT count(*) FROM patients WHERE facility_id=$1),(SELECT count(*) FROM lab_order_tests t JOIN lab_orders o ON o.id=t.order_id WHERE o.facility_id=$1),(SELECT count(*) FROM lab_order_tests t JOIN lab_orders o ON o.id=t.order_id WHERE o.facility_id=$1 AND t.definition_snapshot_state='captured'),(SELECT count(*) FROM lab_order_tests t JOIN lab_orders o ON o.id=t.order_id WHERE o.facility_id=$1 AND t.definition_snapshot_state='legacy_unknown'),(SELECT count(*) FROM audit_events WHERE facility_id=$1 AND event_type='performance.seed.provisioned'),(SELECT count(*) FROM search_documents WHERE facility_id=$1)")
        .bind(facility).fetch_one(&pool).await.unwrap();
    let expected = hms_db::provision::PerformanceSeedScale::Small.config();
    assert!(patients >= i64::from(expected.patient_count) && links == i64::from(expected.lab_order_count)
        && captured == links && links > 0 && unknown == 0 && receipts == 1 && documents > 0,
        "positive control proves new clinical capture, completed original and real search publication");
}
