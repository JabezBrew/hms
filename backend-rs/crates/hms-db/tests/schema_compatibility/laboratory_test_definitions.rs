//! Authored isolated layout faults; no database workload executed by this worker.
use super::*;
async fn current() -> (hms_db::test_support::TestDatabase, hms_db::PgPool) {
    let db = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(db.database_url()).await.unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    require_runtime_schema(&pool).await.unwrap();
    assert_eq!(
        committed_breaking_epoch(&pool).await.unwrap(),
        hms_db::schema_compatibility::REQUIRED_RUNTIME_SCHEMA_EPOCH
    );
    (db, pool)
}
#[tokio::test]
async fn definition035_requires_exact_committed_checksum_and_history() {
    let (_db, pool) = current().await;
    let checksum = hms_db::migrate::MIGRATOR
        .iter()
        .find(|m| m.version == 202611050035)
        .unwrap()
        .checksum
        .as_ref();
    for mutation in [
        "UPDATE _sqlx_migrations SET success=false WHERE version=202611050035",
        "UPDATE _sqlx_migrations SET checksum=decode('00','hex') WHERE version=202611050035",
    ] {
        sqlx::query(mutation).execute(&pool).await.unwrap();
        assert!(require_runtime_schema(&pool).await.is_err());
        sqlx::query(
            "UPDATE _sqlx_migrations SET success=true,checksum=$1 WHERE version=202611050035",
        )
        .bind(checksum)
        .execute(&pool)
        .await
        .unwrap();
        require_runtime_schema(&pool).await.unwrap();
    }
}
#[tokio::test]
async fn definition035_disabled_immutable_namespace_and_complete_guards_refuse_admission() {
    let (_db, pool) = current().await;
    for (table, trigger) in [
        ("lab_tests", "laboratory_test_code_claim"),
        (
            "laboratory_catalog_commands",
            "laboratory_availability_definition_namespace",
        ),
        (
            "laboratory_test_definition_commands",
            "laboratory_definition_availability_namespace",
        ),
        (
            "laboratory_test_definition_commands",
            "laboratory_definition_command_immutable",
        ),
        (
            "laboratory_test_definition_commands",
            "laboratory_definition_command_complete",
        ),
        (
            "laboratory_test_definition_commands",
            "laboratory_definition_command_truncate",
        ),
        (
            "laboratory_test_definition_revisions",
            "laboratory_definition_revision_immutable",
        ),
        (
            "laboratory_test_definition_revisions",
            "laboratory_definition_revision_truncate",
        ),
    ] {
        sqlx::query(&format!("ALTER TABLE {table} DISABLE TRIGGER {trigger}"))
            .execute(&pool)
            .await
            .unwrap();
        assert!(require_runtime_schema(&pool).await.is_err());
        sqlx::query(&format!("ALTER TABLE {table} ENABLE TRIGGER {trigger}"))
            .execute(&pool)
            .await
            .unwrap();
        require_runtime_schema(&pool).await.unwrap();
    }
}
#[tokio::test]
async fn definition035_body_tampering_is_rejected_and_exact_original_restores() {
    let (_db, pool) = current().await;
    let original: String = sqlx::query_scalar(
        "SELECT pg_get_functiondef('laboratory_test_code_key(text)'::regprocedure)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("CREATE OR REPLACE FUNCTION laboratory_test_code_key(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$SELECT upper(value)$$").execute(&pool).await.unwrap();
    assert!(require_runtime_schema(&pool).await.is_err());
    sqlx::query(&original).execute(&pool).await.unwrap();
    require_runtime_schema(&pool).await.unwrap();
}
#[tokio::test]
async fn definition035_constraint_renaming_and_column_default_refuse_admission() {
    let (_db, pool) = current().await;
    sqlx::query("ALTER TABLE laboratory_test_definition_commands RENAME CONSTRAINT laboratory_definition_request_key TO wrong_definition_key").execute(&pool).await.unwrap();
    assert!(require_runtime_schema(&pool).await.is_err());
    sqlx::query("ALTER TABLE laboratory_test_definition_commands RENAME CONSTRAINT wrong_definition_key TO laboratory_definition_request_key").execute(&pool).await.unwrap();
    require_runtime_schema(&pool).await.unwrap();
    sqlx::query(
        "ALTER TABLE laboratory_test_definition_revisions ALTER COLUMN action SET DEFAULT 'create'",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert!(require_runtime_schema(&pool).await.is_err());
    sqlx::query(
        "ALTER TABLE laboratory_test_definition_revisions ALTER COLUMN action DROP DEFAULT",
    )
    .execute(&pool)
    .await
    .unwrap();
    require_runtime_schema(&pool).await.unwrap();
}
#[tokio::test]
async fn definition035_partial_layout_without_recorded_migration_is_not_034() {
    let db = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(db.database_url()).await.unwrap();
    historical(&pool, 202611050035).await;
    assert_eq!(committed_breaking_epoch(&pool).await.unwrap(), 202611040034);
    sqlx::query("CREATE FUNCTION laboratory_definition_text(jsonb,integer,integer,boolean) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$SELECT true$$").execute(&pool).await.unwrap();
    assert!(committed_breaking_epoch(&pool).await.is_err());
}
#[tokio::test]
async fn definition035_migration_preserves_preexisting_raw_alias_collisions() {
    let db = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(db.database_url()).await.unwrap();
    historical(&pool, 202611050035).await;
    sqlx::query("INSERT INTO deployment_profiles(code,label) VALUES('hospital','Synthetic hospital profile')")
        .execute(&pool).await.unwrap();
    let facility = uuid::Uuid::new_v4();
    sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) VALUES($1,'RAW35','Synthetic raw aliases','hospital')").bind(facility).execute(&pool).await.unwrap();
    for code in ["raw35", " RAW35 "] {
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,is_active) VALUES($1,$2,$3,'Retained raw definition','blood',false)").bind(uuid::Uuid::new_v4()).bind(facility).bind(code).execute(&pool).await.unwrap();
    }
    let before: serde_json::Value = sqlx::query_scalar(
        "SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM lab_tests t WHERE facility_id=$1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    require_runtime_schema(&pool).await.unwrap();
    // Later catalog migrations add optional fields. Compare every original
    // value and verify that the upgrades leave the authored fields unknown.
    let (after, invented_catalog_values): (serde_json::Value, i64) = sqlx::query_as(
        "SELECT jsonb_agg(to_jsonb(t) - 'turnaround_hours' - 'authored_catalog_values' ORDER BY id),
                count(*) FILTER (WHERE turnaround_hours IS NOT NULL OR authored_catalog_values IS NOT NULL)
         FROM lab_tests t WHERE facility_id=$1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(before, after);
    assert_eq!(invented_catalog_values, 0);
    let refused = sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,'RaW35','Refused third alias','blood')")
        .bind(uuid::Uuid::new_v4()).bind(facility).execute(&pool).await.unwrap_err();
    assert_eq!(
        refused.as_database_error().unwrap().message(),
        "laboratory_test_code_conflict"
    );
}
