//! Exercise the packaged first-install command without inheriting any host settings.
use hms_db::provision::{LIMITED_USER_ID, OWNER_USER_ID};
use hms_db::test_support::TestDatabase;
use hms_domain::deployment::DeploymentProfile;
use std::process::Command;
use uuid::Uuid;

fn generated_password() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())[..48].to_owned()
}

fn edge(database: &TestDatabase, password: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_hms-migrator"));
    command
        .env_clear()
        .arg("provision-edge")
        .env("HMS_DATABASE_URL", database.database_url())
        .env("HMS_DATABASE_MAX_CONNECTIONS", "2")
        .env("HMS_ENV", "production")
        .env("HMS_PROVISION_BASELINE", "true")
        .env("HMS_DEPLOYMENT_PROFILE", "hospital")
        .env("HMS_FACILITY_CODE", "EDGE")
        .env("HMS_FACILITY_NAME", "Synthetic Edge")
        .env("HMS_BOOTSTRAP_ADMIN_EMAIL", "admin@edge.example.invalid")
        .env("HMS_BOOTSTRAP_ADMIN_PASSWORD", password)
        .env("HMS_SEED_DEMO_DATA", "false");
    command
}

fn refuse(command: &mut Command) {
    let result = command.output().unwrap();
    assert!(!result.status.success() && result.stdout.is_empty());
    assert!(result.stderr == b"Error: Hospital edge provisioning could not be confirmed.\n");
}

#[tokio::test]
async fn edge_requires_opt_in_and_an_empty_database_then_provisions_only_the_owner() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "first installation requires an isolated database"
    );
    let database = TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    let password = generated_password();
    for (key, value) in [
        ("HMS_ENV", "development"),
        ("HMS_PROVISION_BASELINE", "false"),
        ("HMS_DEPLOYMENT_PROFILE", "clinic"),
        ("HMS_BOOTSTRAP_ADMIN_EMAIL", ""),
        ("HMS_BOOTSTRAP_ADMIN_PASSWORD", ""),
        ("HMS_BOOTSTRAP_ADMIN_PASSWORD", &"0".repeat(48)),
        ("HMS_DEMO_SEED_PROFILE", "smoke"),
        ("HMS_PERF_SEED_SCALE", "medium"),
        ("HMS_OPS_OPERATOR_EMAILS", "admin@edge.example.invalid"),
    ] {
        refuse(edge(&database, &password).env(key, value));
    }
    refuse(edge(&database, &password).env_remove("HMS_PROVISION_BASELINE"));
    refuse(edge(&database, &password).arg("--extra"));
    refuse(
        edge(&database, &password)
            .env("HMS_DEMO_SEED_PROFILE", "none")
            .env("HMS_SEED_DEMO_DATA", "true"),
    );
    let mut other_bootstrap = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('hms.provision.edge'), 1)")
        .execute(&mut *other_bootstrap)
        .await
        .unwrap();
    refuse(&mut edge(&database, &password));
    other_bootstrap.rollback().await.unwrap();
    let untouched: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(untouched);

    let outcome = edge(&database, &password).output().unwrap();
    assert!(outcome.status.success() && outcome.stdout.is_empty() && outcome.stderr.is_empty());
    hms_db::schema_compatibility::require_runtime_schema(&pool)
        .await
        .unwrap();
    let facility = hms_db::facilities::facility_id_by_code(&pool, "EDGE")
        .await
        .unwrap()
        .unwrap();
    let hash: String = sqlx::query_scalar(
        "SELECT password_hash FROM users WHERE id = $1 AND facility_id = $2 AND is_active",
    )
    .bind(Uuid::from_u128(OWNER_USER_ID))
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(hms_auth::verify_password_hash(&hash, &password));
    let ready: bool = sqlx::query_scalar(
        r#"
        SELECT (SELECT count(*) FROM users) = 1
           AND NOT EXISTS (SELECT 1 FROM patients)
           AND EXISTS (SELECT 1 FROM search_documents WHERE facility_id = $1)
           AND (SELECT count(*) FROM audit_events WHERE facility_id = $1
                AND request_id = 'hospital_edge.provisioned'
                AND event_type = 'hospital_edge.provisioned'
                AND resource_type = 'facility' AND resource_id = $1 AND actor_user_id IS NULL) = 1
        "#,
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(ready);
    assert!(
        !hms_db::network::get_policy(&pool, facility)
            .await
            .unwrap()
            .configured
    );

    sqlx::query("UPDATE users SET is_active = false WHERE id = $1")
        .bind(Uuid::from_u128(OWNER_USER_ID))
        .execute(&pool)
        .await
        .unwrap();
    refuse(&mut edge(&database, &generated_password()));
    let preserved: bool =
        sqlx::query_scalar("SELECT NOT is_active AND password_hash = $1 FROM users WHERE id = $2")
            .bind(hash)
            .bind(Uuid::from_u128(OWNER_USER_ID))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(preserved);
    pool.close().await;
}

#[tokio::test]
async fn existing_fixture_database_is_rejected_without_deleting_or_disabling_anyone() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "provisioning checks require an isolated database"
    );
    let (database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .unwrap();
    refuse(&mut edge(&database, &generated_password()));
    let preserved: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_active)
           AND NOT EXISTS (SELECT 1 FROM audit_events WHERE event_type = 'hospital_edge.provisioned')
        "#,
    )
    .bind(Uuid::from_u128(LIMITED_USER_ID))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(preserved);
    pool.close().await;
}
