//! Actual startup boundary, without HTTP mocks, fake affinity or global env edits.
use hms_api::{
    config::{Config, MigrationEndpointConfig},
    state::AppState,
};
use hms_db::migrate::MigrationAdmissionRejected;
use std::borrow::Cow;

async fn predecessor(pool: &hms_db::PgPool) {
    let migrations = sqlx::migrate::Migrator {
        migrations: Cow::Owned(
            hms_db::migrate::MIGRATOR
                .iter()
                .filter(|migration| migration.version < 202611040034)
                .cloned()
                .collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    };
    migrations.run(pool).await.unwrap();
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(pool)
            .await
            .unwrap(),
        202611030033
    );
}

async fn predecessor_facts(pool: &hms_db::PgPool) -> (i64, i64, i64, i64, i64, i64, i64) {
    sqlx::query_as("SELECT (SELECT count(*) FROM _sqlx_migrations),(SELECT max(version) FROM _sqlx_migrations),(SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='lab_order_tests' AND column_name LIKE 'definition_%'),(SELECT count(*) FROM facilities),(SELECT count(*) FROM users),(SELECT count(*) FROM audit_events),(SELECT count(*) FROM search_documents)")
        .fetch_one(pool).await.unwrap()
}

#[tokio::test]
async fn optional_auto_migration_requires_explicit_endpoint_before_any_connection() {
    // Deliberately unparsable application endpoint proves configuration refusal
    // happens before even attempting to connect/parse an application pool URL.
    let mut config = Config::for_tests_with_database_url("not a PostgreSQL URL".to_owned());
    config.migration_database_url = None;
    let result = AppState::new(config).await;
    let error = match result {
        Ok(_) => panic!("auto migration must require its explicit endpoint"),
        Err(error) => error,
    };
    assert!(
        error.to_string() == "HMS_MIGRATION_DATABASE_URL is required when HMS_AUTO_MIGRATE=true."
    );
}

#[tokio::test]
async fn invalid_explicit_endpoint_never_falls_back_to_the_application_pool() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
    config.migration_database_url =
        Some(MigrationEndpointConfig::new("not a PostgreSQL URL".to_owned()).unwrap());
    let result = AppState::new(config).await;
    let error = match result {
        Ok(_) => panic!("invalid dedicated endpoint must not use the app pool"),
        Err(error) => error,
    };
    assert!(error.to_string() == "Dedicated migration connection is unavailable.");
    let tables: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        tables, 0,
        "no history/migration/provisioning writes through application fallback"
    );
    let state = AppState::new(Config::for_tests_with_database_url(
        database.database_url().to_owned(),
    ))
    .await;
    assert!(
        state.is_ok(),
        "explicit isolated direct endpoint paired fresh startup succeeds"
    );
    drop(state);
    pool.close().await;
}

#[tokio::test]
async fn hostile033_startup_refuses_before_migrations_baseline_and_search_publication() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&pool).await;
    sqlx::query("ALTER TABLE lab_tests DISABLE TRIGGER laboratory_test_definition")
        .execute(&pool)
        .await
        .unwrap();
    let before = predecessor_facts(&pool).await;
    assert_eq!(
        (before.1, before.2, before.3, before.4, before.5, before.6),
        (202611030033, 0, 0, 0, 0, 0)
    );
    let config = Config::for_tests_with_database_url(database.database_url().to_owned());
    assert!(
        config.auto_migrate && config.provision_baseline && config.search_index_rebuild_on_start
    );
    let result = AppState::new(config).await;
    let after = predecessor_facts(&pool).await;
    sqlx::query("ALTER TABLE lab_tests ENABLE TRIGGER laboratory_test_definition")
        .execute(&pool)
        .await
        .unwrap();
    let error = match result {
        Ok(_) => panic!("faulted predecessor cannot admit startup"),
        Err(error) => error,
    };
    assert_eq!(
        error.downcast_ref::<MigrationAdmissionRejected>(),
        Some(&MigrationAdmissionRejected::LayoutUnavailable)
    );
    assert_eq!(
        before, after,
        "new034 DDL/history and requested baseline/search work cannot publish"
    );
    let accepted = AppState::new(Config::for_tests_with_database_url(
        database.database_url().to_owned(),
    ))
    .await;
    assert!(
        accepted.is_ok(),
        "restored legitimate033 upgrade and requested baseline work succeed"
    );
    let ready = predecessor_facts(&pool).await;
    let latest = hms_db::migrate::MIGRATOR
        .iter()
        .map(|entry| entry.version)
        .max()
        .unwrap();
    assert_eq!(ready.1, latest);
    assert_eq!(ready.2, 8);
    assert!(
        ready.3 > 0 && ready.4 > 0,
        "paired control really provisions the requested baseline"
    );
    drop(accepted);
    pool.close().await;
}

#[tokio::test]
async fn auto_migration_disabled_uses_the_existing_read_only_runtime_gate() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&pool).await;
    let before = predecessor_facts(&pool).await;
    let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
    config.auto_migrate = false;
    config.migration_database_url = None;
    let result = AppState::new(config).await;
    let error = match result {
        Ok(_) => panic!("older schema cannot admit the new runtime"),
        Err(error) => error,
    };
    assert!(error.to_string() == "required runtime schema is unavailable");
    assert_eq!(
        before,
        predecessor_facts(&pool).await,
        "disabled optional migration never upgrades"
    );
    hms_db::migrate::run(&pool).await.unwrap();
    let mut current = Config::for_tests_with_database_url(database.database_url().to_owned());
    current.auto_migrate = false;
    current.migration_database_url = None;
    let accepted = AppState::new(current).await;
    assert!(
        accepted.is_ok(),
        "current schema supports auto=false without a migration endpoint"
    );
    drop(accepted);
    pool.close().await;
}
