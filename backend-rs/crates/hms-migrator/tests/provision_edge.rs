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
    verify_first_install("hospital", true).await;
}

#[tokio::test]
async fn outpatient_edge_requires_the_same_guards_and_omits_inpatient_access() {
    verify_first_install("clinic", false).await;
}

async fn verify_first_install(profile: &str, inpatient: bool) {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "first installation requires an isolated database"
    );
    let database = TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    let password = generated_password();
    let setup = || {
        let mut command = edge(&database, &password);
        command.env("HMS_DEPLOYMENT_PROFILE", profile);
        command
    };
    for (key, value) in [
        ("HMS_ENV", "development"),
        ("HMS_PROVISION_BASELINE", "false"),
        ("HMS_DEPLOYMENT_PROFILE", "hospital_network"),
        ("HMS_DEPLOYMENT_PROFILE", "outpatient"),
        ("HMS_DEPLOYMENT_PROFILE", "hospital "),
        ("HMS_BOOTSTRAP_ADMIN_EMAIL", ""),
        ("HMS_BOOTSTRAP_ADMIN_PASSWORD", ""),
        ("HMS_BOOTSTRAP_ADMIN_PASSWORD", &"0".repeat(48)),
        ("HMS_DEMO_SEED_PROFILE", "smoke"),
        ("HMS_PERF_SEED_SCALE", "medium"),
        ("HMS_OPS_OPERATOR_EMAILS", "admin@edge.example.invalid"),
    ] {
        refuse(setup().env(key, value));
    }
    refuse(setup().env_remove("HMS_PROVISION_BASELINE"));
    refuse(setup().env_remove("HMS_DEPLOYMENT_PROFILE"));
    refuse(setup().arg("--extra"));
    refuse(
        setup()
            .env("HMS_DEMO_SEED_PROFILE", "none")
            .env("HMS_SEED_DEMO_DATA", "true"),
    );
    let mut other_bootstrap = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('hms.provision.edge'), 1)")
        .execute(&mut *other_bootstrap)
        .await
        .unwrap();
    refuse(&mut setup());
    other_bootstrap.rollback().await.unwrap();
    let untouched: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(untouched);

    let outcome = setup().output().unwrap();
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
           AND EXISTS (SELECT 1 FROM facilities WHERE id = $1 AND is_active AND deployment_profile = $2)
           AND EXISTS (SELECT 1 FROM clinics WHERE facility_id = $1 AND is_active)
           AND NOT EXISTS (SELECT 1 FROM wards)
           AND NOT EXISTS (SELECT 1 FROM beds)
           AND (SELECT count(*) FROM user_features WHERE user_id = $3
                AND feature_key IN ('patients','appointments','encounters','admin')) = 4
           AND (SELECT count(*) FROM user_features WHERE user_id = $3
                AND feature_key IN ('admissions','wards','nursing')) = $4
           AND EXISTS (SELECT 1 FROM search_documents WHERE facility_id = $1)
           AND (SELECT count(*) FROM audit_events WHERE facility_id = $1
                AND request_id = 'hospital_edge.provisioned'
                AND event_type = 'hospital_edge.provisioned'
                AND resource_type = 'facility' AND resource_id = $1 AND actor_user_id IS NULL) = 1
        "#,
    )
    .bind(facility)
    .bind(profile)
    .bind(Uuid::from_u128(OWNER_USER_ID))
    .bind(if inpatient { 3_i64 } else { 0 })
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
    // Neither a repeat setup nor changing the starting choice can take over an existing site.
    for requested in ["clinic", "hospital"] {
        refuse(edge(&database, &generated_password()).env("HMS_DEPLOYMENT_PROFILE", requested));
    }
    let preserved: bool = sqlx::query_scalar(
        "SELECT NOT u.is_active AND u.password_hash = $1 AND f.deployment_profile = $3
         FROM users u JOIN facilities f ON u.facility_id = f.id WHERE u.id = $2",
    )
    .bind(hash)
    .bind(Uuid::from_u128(OWNER_USER_ID))
    .bind(profile)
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

fn configure_network(database: &TestDatabase, request_id: Uuid, replayed: bool) {
    use std::io::Write;
    use std::process::Stdio;

    let mut child = Command::new(env!("CARGO_BIN_EXE_hms-migrator"))
        .env_clear()
        .env("HMS_DATABASE_URL", database.database_url())
        .args([
            "configure-network",
            "--facility-code",
            "EDGE",
            "--onsite-cidr",
            "192.168.42.0/24",
            "--offsite-mode",
            "deny",
            "--expected-version",
            "0",
            "--request-id",
            &request_id.to_string(),
            "--reason-stdin",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"Synthetic recovery drill\n")
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "network policy failed");
    let message = String::from_utf8_lossy(&output.stdout);
    assert!(
        message.contains("version 1 confirmed")
            && message.contains(&format!("replayed={replayed}"))
    );
}

// Use the local Compose server's own tools. Only a generated fixture name goes
// into Docker's environment. Never pass a connection URL on the command line.
fn local_postgres(database: &TestDatabase) -> Command {
    let name = database.database_url().rsplit('/').next().unwrap();
    assert!(name.starts_with("hms_v2_test_") && !name.starts_with("hms_v2_test_tpl_"));
    let mut command = Command::new("docker");
    command
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap())
        .env("PGDATABASE", name)
        .args([
            "--host",
            "unix:///var/run/docker.sock",
            "exec",
            "-i",
            "--env",
            "PGDATABASE",
            "hms-postgres",
            "sh",
            "-ec",
        ])
        .stderr(std::process::Stdio::null());
    command
}

fn transfer_database(source: &TestDatabase, destination: &TestDatabase) {
    use std::process::Stdio;

    assert!(source.database_url() != destination.database_url());
    // A private pipe keeps the synthetic archive off disk. Both producers and
    // consumers must succeed before we accept any recovered state.
    let mut dump = local_postgres(source)
        .arg(
            r#"export PGUSER="$POSTGRES_USER"
                 exec pg_dump -Fc --no-owner --no-acl --no-password --lock-wait-timeout=3s"#,
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let restore = local_postgres(destination)
        .arg(r#"export PGUSER="$POSTGRES_USER"
                 exec pg_restore --exit-on-error --single-transaction --no-owner --no-acl --no-password -d "$PGDATABASE""#)
        .stdin(dump.stdout.take().unwrap())
        .stdout(Stdio::null())
        .status();
    assert!(dump.wait().unwrap().success(), "fixture dump failed");
    assert!(restore.unwrap().success(), "fixture restore failed");
}

#[tokio::test]
#[ignore = "requires the repository's local Docker Compose PostgreSQL container"]
async fn edge_database_restore_preserves_authority_and_synthetic_registration() {
    verify_restore("hospital").await;
}

#[tokio::test]
#[ignore = "requires the repository's local Docker Compose PostgreSQL container"]
async fn outpatient_edge_restore_preserves_clinic_profile_authority_and_synthetic_registration() {
    verify_restore("clinic").await;
}

async fn verify_restore(profile: &str) {
    use hms_db::patients::{create_patient, get_patient, NewPatient};
    use hms_domain::{network::NetworkOffsiteMode, patients::Sex};

    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "requires isolated databases"
    );
    let source = TestDatabase::create().unwrap();
    let destination = TestDatabase::create().unwrap();
    let password = generated_password();
    assert!(
        edge(&source, &password)
            .env("HMS_DEPLOYMENT_PROFILE", profile)
            .output()
            .unwrap()
            .status
            .success(),
        "provision-edge failed"
    );
    let operation = Uuid::new_v4();
    configure_network(&source, operation, false);
    let pool = hms_db::connect(source.database_url()).await.unwrap();
    let facility = hms_db::facilities::facility_id_by_code(&pool, "EDGE")
        .await
        .unwrap()
        .unwrap();
    let owner = Uuid::from_u128(OWNER_USER_ID);
    let patient = create_patient(
        &pool,
        NewPatient {
            id: Uuid::new_v4(),
            facility_id: facility,
            created_by_user_id: owner,
            request_id: None,
            patient_code: "EDGE-DRILL".into(),
            first_name: "Synthetic".into(),
            last_name: "Recovery".into(),
            date_of_birth: "1990-01-01".parse().unwrap(),
            sex: Sex::Unknown,
            duplicate_override: None,
        },
    )
    .await
    .unwrap_or_else(|_| panic!("synthetic registration failed"));
    pool.close().await;
    transfer_database(&source, &destination);
    drop(source);

    let restored = hms_db::connect(destination.database_url()).await.unwrap();
    hms_db::schema_compatibility::require_runtime_schema(&restored)
        .await
        .unwrap();
    let hash: String = sqlx::query_scalar(
        r#"SELECT u.password_hash FROM users u JOIN facilities f ON f.id = u.facility_id
            WHERE f.id = $1 AND f.code = 'EDGE' AND f.is_active AND f.deployment_profile = $3
              AND u.id = $2 AND u.is_active AND (SELECT count(*) FROM users) = 1
              AND (SELECT count(*) FROM facilities) = 1
              AND (SELECT count(*) FROM audit_events WHERE facility_id = $1
                   AND request_id = 'hospital_edge.provisioned' AND event_type = 'hospital_edge.provisioned'
                   AND resource_type = 'facility' AND resource_id = $1 AND actor_user_id IS NULL) = 1"#,
    )
    .bind(facility)
    .bind(owner)
    .bind(profile)
    .fetch_one(&restored)
    .await
    .unwrap_or_else(|_| panic!("missing owner or setup evidence"));
    assert!(hms_auth::verify_password_hash(&hash, &password));
    let policy = hms_db::network::get_policy(&restored, facility)
        .await
        .unwrap();
    assert!(
        policy.configured
            && policy.version == 1
            && policy.offsite_mode == NetworkOffsiteMode::Deny
            && policy.onsite_cidrs == ["192.168.42.0/24"]
    );
    let recovered = get_patient(&restored, facility, patient.id)
        .await
        .unwrap()
        .expect("missing registration");
    assert!(serde_json::to_value(patient).unwrap() == serde_json::to_value(recovered).unwrap());
    // Verify the immutable receipt survived too. No reconfiguration is
    // required to read the original policy or registration.
    configure_network(&destination, operation, true);
    restored.close().await;
}
