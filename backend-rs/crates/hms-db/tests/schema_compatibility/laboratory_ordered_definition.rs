//! Faults are intentional isolated-schema mutations, restored before assertions.
use super::*;

async fn current() -> (hms_db::test_support::TestDatabase, hms_db::PgPool) {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    require_runtime_schema(&pool).await.unwrap();
    assert_eq!(
        committed_breaking_epoch(&pool).await.unwrap(),
        hms_db::schema_compatibility::REQUIRED_RUNTIME_SCHEMA_EPOCH
    );
    (database, pool)
}
async fn fault(pool: &hms_db::PgPool, mutation: &str, restore: &str) {
    sqlx::query(mutation).execute(pool).await.unwrap();
    let refused = require_runtime_schema(pool).await.is_err();
    sqlx::query(restore).execute(pool).await.unwrap();
    assert!(
        refused,
        "incomplete snapshot layout must refuse runtime admission"
    );
    require_runtime_schema(pool).await.unwrap();
}

#[tokio::test]
async fn ordered_definition034_history_columns_defaults_and_shape_fail_closed() {
    let (_database, pool) = current().await;
    let checksum = hms_db::migrate::MIGRATOR
        .iter()
        .find(|m| m.version == 202611040034)
        .unwrap()
        .checksum
        .as_ref();
    for mutation in [
        "UPDATE _sqlx_migrations SET success=false WHERE version=202611040034",
        "UPDATE _sqlx_migrations SET checksum=decode('00','hex') WHERE version=202611040034",
    ] {
        sqlx::query(mutation).execute(&pool).await.unwrap();
        let refused = require_runtime_schema(&pool).await.is_err();
        sqlx::query(
            "UPDATE _sqlx_migrations SET success=true,checksum=$1 WHERE version=202611040034",
        )
        .bind(checksum)
        .execute(&pool)
        .await
        .unwrap();
        assert!(refused);
        require_runtime_schema(&pool).await.unwrap();
    }
    fault(
        &pool,
        "ALTER TABLE lab_order_tests ALTER COLUMN definition_captured_at TYPE timestamptz(0)",
        "ALTER TABLE lab_order_tests ALTER COLUMN definition_captured_at TYPE timestamptz",
    )
    .await;
    for column in [
        "definition_snapshot_state",
        "definition_catalog_version",
        "definition_captured_at",
        "definition_code",
        "definition_name",
        "definition_category",
        "definition_specimen_type",
        "definition_result_unit",
    ] {
        fault(
            &pool,
            &format!("ALTER TABLE lab_order_tests RENAME COLUMN {column} TO missing034"),
            &format!("ALTER TABLE lab_order_tests RENAME COLUMN missing034 TO {column}"),
        )
        .await;
    }
    fault(
        &pool,
        "ALTER TABLE lab_order_tests ALTER COLUMN definition_snapshot_state DROP NOT NULL",
        "ALTER TABLE lab_order_tests ALTER COLUMN definition_snapshot_state SET NOT NULL",
    )
    .await;
    fault(&pool,"ALTER TABLE lab_order_tests ALTER COLUMN definition_snapshot_state SET DEFAULT 'captured'","ALTER TABLE lab_order_tests ALTER COLUMN definition_snapshot_state SET DEFAULT 'legacy_unknown'").await;
    fault(
        &pool,
        "ALTER TABLE lab_order_tests ALTER COLUMN definition_category SET DEFAULT ''",
        "ALTER TABLE lab_order_tests ALTER COLUMN definition_category DROP DEFAULT",
    )
    .await;
    fault(&pool,"ALTER TABLE lab_order_tests RENAME CONSTRAINT laboratory_ordered_definition_shape TO missing034_shape","ALTER TABLE lab_order_tests RENAME CONSTRAINT missing034_shape TO laboratory_ordered_definition_shape").await;
    let definition: String = sqlx::query_scalar("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='lab_order_tests'::regclass AND conname='laboratory_ordered_definition_shape'").fetch_one(&pool).await.unwrap();
    sqlx::query("ALTER TABLE lab_order_tests DROP CONSTRAINT laboratory_ordered_definition_shape")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("ALTER TABLE lab_order_tests ADD CONSTRAINT laboratory_ordered_definition_shape CHECK (true)").execute(&pool).await.unwrap();
    let refused = require_runtime_schema(&pool).await.is_err();
    sqlx::query("ALTER TABLE lab_order_tests DROP CONSTRAINT laboratory_ordered_definition_shape")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!("ALTER TABLE lab_order_tests ADD CONSTRAINT laboratory_ordered_definition_shape {definition}")).execute(&pool).await.unwrap();
    assert!(refused);
    require_runtime_schema(&pool).await.unwrap();
}

#[tokio::test]
async fn ordered_definition034_both_enabled_guard_identities_and_exact_bodies_are_required() {
    let (_database, pool) = current().await;
    for trigger in [
        "laboratory_ordered_definition_guard",
        "laboratory_ordered_definition_truncate_guard",
    ] {
        fault(
            &pool,
            &format!("ALTER TABLE lab_order_tests DISABLE TRIGGER {trigger}"),
            &format!("ALTER TABLE lab_order_tests ENABLE TRIGGER {trigger}"),
        )
        .await;
        fault(
            &pool,
            &format!("ALTER TRIGGER {trigger} ON lab_order_tests RENAME TO missing034_guard"),
            &format!("ALTER TRIGGER missing034_guard ON lab_order_tests RENAME TO {trigger}"),
        )
        .await;
    }
    for signature in [
        "laboratory_ordered_definition_guard()",
        "laboratory_ordered_definition_valid(text,bigint,timestamptz,text,text,text,text,text)",
    ] {
        fault(
            &pool,
            &format!("ALTER FUNCTION {signature} SECURITY DEFINER"),
            &format!("ALTER FUNCTION {signature} SECURITY INVOKER"),
        )
        .await;
    }
    let source = include_str!(
        "../../../../migrations/202611040034_laboratory_ordered_definition_snapshots.sql"
    );
    for part in source.split("CREATE FUNCTION ").skip(1) {
        let definition = part.split("$$;").next().unwrap();
        let header = definition.split("$$").next().unwrap();
        let original_body = definition.split("$$").nth(1).unwrap();
        let altered =
            format!("CREATE OR REPLACE FUNCTION {header}$$\n-- body mismatch\n{original_body}$$;");
        sqlx::query(&altered).execute(&pool).await.unwrap();
        let refused = require_runtime_schema(&pool).await.is_err();
        sqlx::query(&format!("CREATE OR REPLACE FUNCTION {definition}$$;"))
            .execute(&pool)
            .await
            .unwrap();
        assert!(refused);
        require_runtime_schema(&pool).await.unwrap();
    }
}
