use std::env;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use chrono::NaiveDate;
use hms_domain::deployment::DeploymentProfile;
use hms_domain::patients::{PatientRecord, Sex};
use hms_domain::ward::{AdmissionCaseListItem, BedListItem, WardListItem, WardSectionListItem};
use uuid::Uuid;
pub mod ward_lifecycle;

static SHARED_DATABASE: OnceLock<Mutex<Option<TestDatabase>>> = OnceLock::new();

pub fn test_database_url() -> anyhow::Result<String> {
    let mutex = SHARED_DATABASE.get_or_init(|| Mutex::new(None));
    let mut guard = mutex.lock().expect("test database mutex is not poisoned");
    if let Some(database) = guard.as_ref() {
        return Ok(database.database_url().to_owned());
    }

    let database = TestDatabase::create()?;
    let database_url = database.database_url().to_owned();
    *guard = Some(database);
    Ok(database_url)
}

pub struct TestDatabase {
    database_url: String,
    cleanup: TestDatabaseCleanup,
}

impl TestDatabase {
    pub fn create() -> anyhow::Result<Self> {
        if let Ok(url) = env::var("HMS_TEST_DATABASE_URL") {
            return Ok(Self {
                database_url: url,
                cleanup: TestDatabaseCleanup::None,
            });
        }

        create_local_database(None).map_err(|error| {
            anyhow::anyhow!(
                "cannot create an isolated HMS test database on Docker Postgres at \
                 127.0.0.1:5432; start `docker compose up -d postgres redis` and \
                 configure private test credentials: {error}"
            )
        })
    }

    pub fn database_url(&self) -> &str {
        &self.database_url
    }

    /// Only ordinary, current-schema Hospital fixtures may start from the run's snapshot.
    pub fn hospital_clone() -> anyhow::Result<Option<Self>> {
        let Some(run_id) = template_run()? else {
            return Ok(None);
        };
        anyhow::ensure!(
            env::var_os("HMS_TEST_DATABASE_URL").is_none(),
            "a pinned test database cannot be combined with hospital template clones"
        );
        create_local_database(Some(&hospital_template_name(run_id))).map(Some)
    }

    pub async fn provisioned(profile: DeploymentProfile) -> anyhow::Result<(Self, crate::PgPool)> {
        if profile == DeploymentProfile::Hospital {
            if let Some(database) = Self::hospital_clone()? {
                let pool = crate::connect(database.database_url()).await?;
                return Ok((database, pool));
            }
        }
        let database = Self::create()?;
        let pool = crate::connect(database.database_url()).await?;
        crate::migrate::run(&pool).await?;
        crate::provision::provision_baseline(
            &pool,
            &crate::provision::BaselineProvisioning::hms_local(profile),
        )
        .await?;
        Ok((database, pool))
    }
}

pub fn hospital_template_name(run_id: Uuid) -> String {
    format!("hms_v2_test_tpl_{}", run_id.simple())
}

fn template_run() -> anyhow::Result<Option<Uuid>> {
    env::var_os("HMS_TEST_HOSPITAL_TEMPLATE")
        .map(|id| {
            id.to_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or_else(|| anyhow::anyhow!("invalid hospital template run ID"))
        })
        .transpose()
}

pub struct TestDb {
    pool: crate::PgPool,
    facility_id: Uuid,
    owner_user_id: Uuid,
    _database: TestDatabase,
}

impl TestDb {
    pub async fn hospital() -> anyhow::Result<Self> {
        Self::with_profile(DeploymentProfile::Hospital).await
    }

    pub async fn with_profile(deployment_profile: DeploymentProfile) -> anyhow::Result<Self> {
        let (database, pool) = TestDatabase::provisioned(deployment_profile).await?;

        let facility_id = crate::facilities::facility_id_by_code(&pool, "HMS")
            .await?
            .ok_or_else(|| anyhow::anyhow!("test facility HMS was not provisioned"))?;
        let owner_user_id = Uuid::from_u128(crate::provision::OWNER_USER_ID);

        Ok(Self {
            pool,
            facility_id,
            owner_user_id,
            _database: database,
        })
    }

    /// Build historical evidence under the supplied real migration set, before
    /// applying the current migrator. This never disables current guards.
    pub async fn with_profile_and_migrator(
        deployment_profile: DeploymentProfile,
        migrator: &sqlx::migrate::Migrator,
    ) -> anyhow::Result<Self> {
        let database = TestDatabase::create()?;
        let pool = crate::connect(database.database_url()).await?;
        migrator.run(&pool).await?;
        crate::provision::provision_baseline(
            &pool,
            &crate::provision::BaselineProvisioning::hms_local(deployment_profile),
        )
        .await?;
        let facility_id = crate::facilities::facility_id_by_code(&pool, "HMS")
            .await?
            .ok_or_else(|| anyhow::anyhow!("test facility HMS was not provisioned"))?;
        Ok(Self {
            pool,
            facility_id,
            owner_user_id: Uuid::from_u128(crate::provision::OWNER_USER_ID),
            _database: database,
        })
    }

    pub fn pool(&self) -> &crate::PgPool {
        &self.pool
    }

    pub fn facility_id(&self) -> Uuid {
        self.facility_id
    }

    pub fn owner_user_id(&self) -> Uuid {
        self.owner_user_id
    }

    pub fn scenario(&self, slug: impl Into<String>) -> ScenarioBuilder<'_> {
        ScenarioBuilder {
            db: self,
            slug: slug.into(),
        }
    }
}

pub struct ScenarioBuilder<'a> {
    db: &'a TestDb,
    slug: String,
}

pub struct WardBedScenario {
    pub ward: WardListItem,
    pub section: WardSectionListItem,
    pub bed: BedListItem,
}

pub struct AdmissionScenario {
    pub patient: PatientRecord,
    pub ward: WardListItem,
    pub section: WardSectionListItem,
    pub bed: BedListItem,
    pub admission: AdmissionCaseListItem,
}

impl ScenarioBuilder<'_> {
    pub async fn registered_patient(&self) -> anyhow::Result<PatientRecord> {
        let token = scenario_token(&self.slug);
        crate::patients::create_patient(
            self.db.pool(),
            crate::patients::NewPatient {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                created_by_user_id: self.db.owner_user_id(),
                request_id: None,
                patient_code: format!("P-{token}"),
                first_name: format!("Test{token}"),
                last_name: "Patient".to_owned(),
                date_of_birth: NaiveDate::from_ymd_opt(1990, 1, 1)
                    .expect("static test date is valid"),
                sex: Sex::Female,
                duplicate_override: None,
            },
        )
        .await
    }

    pub async fn ward_with_available_bed(&self) -> anyhow::Result<WardBedScenario> {
        let token = scenario_token(&self.slug);
        let ward = crate::ward::create_ward(
            self.db.pool(),
            crate::ward::NewWard {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                code: format!("W-{token}"),
                name: format!("Ward {token}"),
            },
        )
        .await?;
        let section = crate::ward::create_ward_section(
            self.db.pool(),
            crate::ward::NewWardSection {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                ward_id: ward.id,
                code: format!("S-{token}"),
                name: format!("Section {token}"),
                actor_user_id: self.db.owner_user_id(),
            },
        )
        .await?;
        let bed = crate::ward::create_bed(
            self.db.pool(),
            crate::ward::NewBed {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                ward_id: ward.id,
                section_id: Some(section.id),
                bed_code: format!("B-{token}"),
                actor_user_id: self.db.owner_user_id(),
            },
        )
        .await?;

        Ok(WardBedScenario { ward, section, bed })
    }

    pub async fn admission_case_with_available_bed(&self) -> anyhow::Result<AdmissionScenario> {
        let patient = self.registered_patient().await?;
        let WardBedScenario { ward, section, bed } = self.ward_with_available_bed().await?;
        let admission = crate::ward::create_admission_case(
            self.db.pool(),
            crate::ward::NewAdmissionCase {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                patient_id: patient.id,
                ward_id: ward.id,
                encounter_id: None,
                visit_id: None,
                actor_user_id: self.db.owner_user_id(),
            },
        )
        .await?;

        Ok(AdmissionScenario {
            patient,
            ward,
            section,
            bed,
            admission,
        })
    }
}

fn scenario_token(slug: &str) -> String {
    let prefix: String = slug
        .chars()
        .filter(|value| value.is_ascii_alphanumeric())
        .take(8)
        .collect::<String>()
        .to_ascii_uppercase();
    let prefix = if prefix.is_empty() {
        "SCENARIO".to_owned()
    } else {
        prefix
    };
    let id = Uuid::new_v4().simple().to_string();
    let suffix = id[..8].to_ascii_uppercase();
    format!("{prefix}{suffix}")
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        match &mut self.cleanup {
            TestDatabaseCleanup::Local {
                host,
                port,
                user,
                password,
                database,
            } => {
                let mut dropdb = command("dropdb");
                apply_pgpassword(&mut dropdb, password.as_deref());
                let _ = dropdb
                    .args(["-h", host, "-p", &port.to_string(), "-U", user, "-w"])
                    .args(["--if-exists", "--force", database])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            TestDatabaseCleanup::None => {}
        }
    }
}

enum TestDatabaseCleanup {
    Local {
        host: String,
        port: u16,
        user: String,
        password: Option<String>,
        database: String,
    },
    None,
}

fn create_local_database(template: Option<&str>) -> anyhow::Result<TestDatabase> {
    let host = "127.0.0.1".to_owned();
    let port = 5432;
    let mut last_error = None;
    let run_id = template_run()?;

    for credentials in local_postgres_credentials() {
        let unique = Uuid::new_v4();
        let database = match run_id {
            // Fit the complete run ID and a per-test suffix in Postgres's 63-byte identifier.
            Some(run_id) => format!(
                "hms_v2_test_{}_{:016x}",
                run_id.simple(),
                unique.as_u128() as u64
            ),
            None => format!("hms_v2_test_{}", unique.simple()),
        };
        let mut createdb = command("createdb");
        if let Some(template) = template {
            createdb.args(["--template", template]);
        }
        apply_pgpassword(&mut createdb, credentials.password.as_deref());
        let create_result = createdb
            .args(["-h", &host, "-p", &port.to_string()])
            .args(["-U", &credentials.user, "-w", &database])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output();

        match create_result {
            Ok(output) if output.status.success() => {
                return Ok(TestDatabase {
                    database_url: local_database_url(
                        &credentials.user,
                        credentials.password.as_deref(),
                        &host,
                        port,
                        &database,
                    ),
                    cleanup: TestDatabaseCleanup::Local {
                        host,
                        port,
                        user: credentials.user,
                        password: credentials.password,
                        database,
                    },
                });
            }
            Ok(output) => {
                last_error = Some(anyhow::anyhow!(
                    "createdb failed using {} auth ({})",
                    credentials.auth_label(),
                    output.status
                ));
            }
            Err(error) => {
                last_error = Some(error.into());
            }
        }
    }

    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("no local postgres users available")))
}

struct LocalPostgresCredentials {
    user: String,
    password: Option<String>,
}

impl LocalPostgresCredentials {
    fn auth_label(&self) -> &'static str {
        if self.password.is_some() {
            "password"
        } else {
            "passwordless"
        }
    }
}

fn local_postgres_credentials() -> Vec<LocalPostgresCredentials> {
    let mut credentials = Vec::new();
    let passwords = local_postgres_passwords();

    for user in local_postgres_users() {
        credentials.push(LocalPostgresCredentials {
            user: user.clone(),
            password: None,
        });
        for password in &passwords {
            credentials.push(LocalPostgresCredentials {
                user: user.clone(),
                password: Some(password.clone()),
            });
        }
        if user == "postgres" && !passwords.iter().any(|password| password == "postgres") {
            credentials.push(LocalPostgresCredentials {
                user,
                password: Some("postgres".to_owned()),
            });
        }
    }

    credentials
}

fn local_postgres_users() -> Vec<String> {
    let mut users = vec!["postgres".to_owned()];
    if let Ok(user) = env::var("USER") {
        if !user.is_empty() && user != "postgres" {
            users.push(user);
        }
    }
    users
}

fn local_postgres_passwords() -> Vec<String> {
    let mut passwords = Vec::new();
    for name in ["HMS_TEST_DATABASE_PASSWORD", "PGPASSWORD"] {
        if let Ok(password) = env::var(name) {
            if !password.is_empty() && !passwords.contains(&password) {
                passwords.push(password);
            }
        }
    }
    passwords
}

fn local_database_url(
    user: &str,
    password: Option<&str>,
    host: &str,
    port: u16,
    database: &str,
) -> String {
    let user = percent_encode_url_component(user);
    let auth = match password {
        Some(password) => format!("{user}:{}", percent_encode_url_component(password)),
        None => user,
    };
    format!("postgres://{auth}@{host}:{port}/{database}")
}

fn percent_encode_url_component(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char);
            }
            _ => {
                encoded.push('%');
                encoded.push(HEX[(byte >> 4) as usize] as char);
                encoded.push(HEX[(byte & 0x0f) as usize] as char);
            }
        }
    }
    encoded
}

fn apply_pgpassword(command: &mut Command, password: Option<&str>) {
    command.env("PGCONNECT_TIMEOUT", "2");
    if let Some(password) = password {
        command.env("PGPASSWORD", password);
    } else {
        command.env_remove("PGPASSWORD");
    }
}

const HEX: &[u8; 16] = b"0123456789ABCDEF";

fn command(name: &str) -> Command {
    Command::new(name)
}
