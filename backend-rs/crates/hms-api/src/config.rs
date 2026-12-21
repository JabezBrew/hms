use std::env;
use std::net::SocketAddr;
use std::time::Duration;

use anyhow::{bail, Context};
use hms_domain::deployment::DeploymentProfile;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OpsAuthMode {
    HmsPermission,
    CloudflareAccess,
    Hybrid,
}

impl OpsAuthMode {
    pub fn allows_hms_permission(self) -> bool {
        matches!(self, Self::HmsPermission | Self::Hybrid)
    }

    pub fn allows_cloudflare_access(self) -> bool {
        matches!(self, Self::CloudflareAccess | Self::Hybrid)
    }
}

#[derive(Clone, Debug, Default)]
pub struct CloudflareAccessConfig {
    pub team_domain: Option<String>,
    pub audience: Option<String>,
    pub allowed_emails: Vec<String>,
    pub test_secret: Option<String>,
}

impl CloudflareAccessConfig {
    pub fn certs_url(&self) -> Option<String> {
        self.team_domain
            .as_ref()
            .map(|team_domain| format!("{team_domain}/cdn-cgi/access/certs"))
    }
}

#[derive(Clone, Debug)]
pub struct OpsPrometheusConfig {
    pub enabled: bool,
    pub url: Option<String>,
    pub timeout: Duration,
}

impl Default for OpsPrometheusConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            url: None,
            timeout: Duration::from_millis(1500),
        }
    }
}

/// Independent per-process execution slots. Each lane may queue one more
/// request per slot while waiting for an active request to finish.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AdmissionConfig {
    pub critical_limit: usize,
    pub operational_limit: usize,
    pub queue_timeout: Duration,
}

impl Default for AdmissionConfig {
    fn default() -> Self {
        Self {
            critical_limit: 32,
            operational_limit: 6,
            queue_timeout: Duration::from_millis(175),
        }
    }
}

impl AdmissionConfig {
    const CRITICAL: &'static str = "HMS_ADMISSION_CRITICAL_LIMIT";
    const OPERATIONAL: &'static str = "HMS_ADMISSION_OPERATIONAL_LIMIT";
    const TIMEOUT: &'static str = "HMS_ADMISSION_QUEUE_TIMEOUT_MS";

    fn from_env(
        lookup: impl Fn(&'static str) -> Result<String, env::VarError>,
    ) -> anyhow::Result<Self> {
        let setting = |name| match lookup(name) {
            Ok(value) => parse_usize(&value, name).map(Some),
            Err(env::VarError::NotPresent) => Ok(None),
            Err(env::VarError::NotUnicode(_)) => bail!("{name} must be an integer"),
        };
        let defaults = Self::default();
        let limits = Self {
            critical_limit: setting(Self::CRITICAL)?.unwrap_or(defaults.critical_limit),
            operational_limit: setting(Self::OPERATIONAL)?.unwrap_or(defaults.operational_limit),
            queue_timeout: setting(Self::TIMEOUT)?
                .map(|ms| Duration::from_millis(ms as u64))
                .unwrap_or(defaults.queue_timeout),
        };
        limits.validate()?;
        Ok(limits)
    }

    pub(crate) fn validate(self) -> anyhow::Result<()> {
        // Cap retained requests as well as running work even on misconfiguration.
        for (name, limit) in [
            (Self::CRITICAL, self.critical_limit),
            (Self::OPERATIONAL, self.operational_limit),
        ] {
            if !(1..=1024).contains(&limit) {
                bail!("{name} must be between 1 and 1024");
            }
        }
        if !(Duration::from_millis(1)..=Duration::from_millis(250)).contains(&self.queue_timeout) {
            bail!("{} must be between 1 and 250 milliseconds", Self::TIMEOUT);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AccountSetupDeliveryMode {
    Disabled,
    Webhook,
    TestSink,
}

#[derive(Clone, Debug)]
pub struct AccountSetupDeliveryConfig {
    pub mode: AccountSetupDeliveryMode,
    pub webhook_url: Option<String>,
    pub public_app_url: Option<String>,
    pub timeout: Duration,
}

impl Default for AccountSetupDeliveryConfig {
    fn default() -> Self {
        Self {
            mode: AccountSetupDeliveryMode::Disabled,
            webhook_url: None,
            public_app_url: None,
            timeout: Duration::from_millis(1500),
        }
    }
}

/// Explicit operator configuration, not a proof of backend session affinity.
/// Migration routes must be direct/session-affine and target the intended DB.
#[derive(Clone)]
pub struct MigrationEndpointConfig(String);

impl MigrationEndpointConfig {
    pub fn new(value: String) -> anyhow::Result<Self> {
        if value.trim().is_empty() {
            bail!("The dedicated migration endpoint must not be empty.");
        }
        Ok(Self(value))
    }
}

impl std::fmt::Debug for MigrationEndpointConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("MigrationEndpointConfig([REDACTED])")
    }
}

/// Transaction mode requires the reviewed PgBouncer aliases. A hostname or
/// port alone cannot establish whether an endpoint preserves session state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DatabasePoolMode {
    Direct,
    Transaction,
}

const DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS: u32 = 3_000;
const DEFAULT_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS: u32 = 8_000;
const DEFAULT_BACKGROUND_DATABASE_MAX_CONNECTIONS: u32 = 3;

#[derive(Clone)]
pub struct Config {
    pub environment: String,
    pub listen_addr: SocketAddr,
    pub database_url: String,
    /// Dedicated PostgreSQL route for LISTEN, independent of both pooled
    /// application traffic and the migration connection.
    pub direct_database_url: Option<String>,
    pub migration_database_url: Option<MigrationEndpointConfig>,
    pub database_max_connections: u32,
    pub database_pool_mode: DatabasePoolMode,
    pub database_statement_timeout_ms: u32,
    pub background_database_statement_timeout_ms: u32,
    pub background_database_max_connections: u32,
    pub redis_addr: Option<String>,
    pub facility_code: String,
    pub jwt_secret: String,
    pub webauthn: hms_auth::WebAuthnConfig,
    pub access_token_ttl: Duration,
    pub refresh_token_ttl: Duration,
    pub session_idle_timeout: Duration,
    pub session_absolute_timeout: Duration,
    pub auth_cache_max_entries: usize,
    pub password_work_max_concurrency: usize,
    pub admission: AdmissionConfig,
    pub cookie_secure: bool,
    pub deployment_profile: DeploymentProfile,
    pub auto_migrate: bool,
    pub provision_baseline: bool,
    pub search_index_rebuild_on_start: bool,
    pub rum_enabled: bool,
    pub ops_auth_mode: OpsAuthMode,
    pub cloudflare_access: CloudflareAccessConfig,
    pub ops_prometheus: OpsPrometheusConfig,
    pub account_setup_delivery: AccountSetupDeliveryConfig,
    pub trusted_proxy_cidrs: hms_domain::network::NetworkRanges,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Connection strings may share credentials with the direct route.
        formatter
            .debug_struct("Config")
            .field("database_max_connections", &self.database_max_connections)
            .field(
                "direct_database_configured",
                &self.direct_database_url.is_some(),
            )
            .field("auto_migrate", &self.auto_migrate)
            .finish_non_exhaustive()
    }
}

impl Config {
    /// A missing or unsuitable listener route selects the degraded sampler.
    /// Never infer session affinity from the application or migration URL.
    pub(crate) fn realtime_endpoint(&self) -> Option<&str> {
        self.direct_database_url
            .as_deref()
            .filter(|url| hms_db::realtime::is_direct_database_url(url))
    }

    /// No application/auth-pool fallback is permitted for optional migration.
    pub(crate) fn migration_endpoint(&self) -> anyhow::Result<Option<&str>> {
        if !self.auto_migrate {
            return Ok(None);
        }
        self.migration_database_url
            .as_ref()
            .map(|value| Some(value.0.as_str()))
            .ok_or_else(|| {
                anyhow::anyhow!(
                    "HMS_MIGRATION_DATABASE_URL is required when HMS_AUTO_MIGRATE=true."
                )
            })
    }

    pub fn from_env() -> anyhow::Result<Self> {
        let environment = env::var("HMS_ENV").unwrap_or_else(|_| "development".to_owned());
        let listen_addr = env::var("HMS_API_LISTEN_ADDR")
            .unwrap_or_else(|_| "127.0.0.1:8080".to_owned())
            .parse()
            .context("HMS_API_LISTEN_ADDR must be a socket address")?;
        let database_url = env::var("HMS_DATABASE_URL")
            .unwrap_or_else(|_| "postgres://postgres@127.0.0.1:5432/hms_v2".to_owned());
        let database_pools = DatabasePoolSettings::read(|name| env::var(name))?;
        let redis_addr = env::var("HMS_REDIS_ADDR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        let facility_code = env::var("HMS_FACILITY_CODE").unwrap_or_else(|_| "HMS".to_owned());
        let jwt_secret = env::var("HMS_JWT_SECRET").unwrap_or_else(|_| {
            "development-only-hms-v2-jwt-secret-change-before-production".to_owned()
        });
        let auth_cache_max_entries = match env::var("HMS_AUTH_CACHE_MAX_ENTRIES") {
            Ok(value) => parse_usize(&value, "HMS_AUTH_CACHE_MAX_ENTRIES")?,
            Err(_) => 16_384,
        };
        let session_idle_timeout = match env::var("HMS_SESSION_IDLE_TIMEOUT_SECONDS") {
            Ok(value) => {
                Duration::from_secs(parse_u64(&value, "HMS_SESSION_IDLE_TIMEOUT_SECONDS")?)
            }
            Err(_) => Duration::from_secs(30 * 60),
        };
        let session_absolute_timeout = match env::var("HMS_SESSION_ABSOLUTE_TIMEOUT_SECONDS") {
            Ok(value) => {
                Duration::from_secs(parse_u64(&value, "HMS_SESSION_ABSOLUTE_TIMEOUT_SECONDS")?)
            }
            Err(_) => Duration::from_secs(8 * 60 * 60),
        };
        if session_idle_timeout >= session_absolute_timeout {
            bail!(
                "HMS_SESSION_IDLE_TIMEOUT_SECONDS must be less than HMS_SESSION_ABSOLUTE_TIMEOUT_SECONDS"
            );
        }
        let password_work_max_concurrency = match env::var("HMS_PASSWORD_WORK_MAX_CONCURRENCY") {
            Ok(value) => parse_usize(&value, "HMS_PASSWORD_WORK_MAX_CONCURRENCY")?,
            Err(_) => 4,
        }
        .max(1);

        if environment == "production" && jwt_secret.contains("development-only") {
            bail!("HMS_JWT_SECRET must be set to a production secret");
        }
        if environment == "production" && database_url.contains("127.0.0.1") {
            bail!("HMS_DATABASE_URL must be set to a production database URL");
        }
        let cookie_secure = match env::var("HMS_COOKIE_SECURE") {
            Ok(value) => parse_bool(&value, "HMS_COOKIE_SECURE")?,
            Err(_) => environment == "production",
        };
        if environment == "production" && !cookie_secure {
            bail!("HMS_COOKIE_SECURE must stay enabled in production");
        }
        let deployment_profile = match env::var("HMS_DEPLOYMENT_PROFILE") {
            Ok(value) => parse_deployment_profile(&value)?,
            Err(_) => DeploymentProfile::Hospital,
        };
        let auto_migrate = match env::var("HMS_AUTO_MIGRATE") {
            Ok(value) => parse_bool(&value, "HMS_AUTO_MIGRATE")?,
            Err(_) => false,
        };
        let migration_database_url = env_optional("HMS_MIGRATION_DATABASE_URL")
            .map(MigrationEndpointConfig::new)
            .transpose()?;
        if auto_migrate && migration_database_url.is_none() {
            bail!("HMS_MIGRATION_DATABASE_URL is required when HMS_AUTO_MIGRATE=true.");
        }
        let provision_baseline = match env::var("HMS_PROVISION_BASELINE") {
            Ok(value) => parse_bool(&value, "HMS_PROVISION_BASELINE")?,
            Err(_) => false,
        };
        // API startup uses local fixtures. Only the migrator provisions a real facility.
        if provision_baseline && environment.eq_ignore_ascii_case("production") {
            bail!("Use hms-migrator for production setup and disable HMS_PROVISION_BASELINE on the API");
        }
        let search_index_rebuild_on_start = match env::var("HMS_SEARCH_INDEX_REBUILD_ON_START") {
            Ok(value) => parse_bool(&value, "HMS_SEARCH_INDEX_REBUILD_ON_START")?,
            Err(_) => false,
        };
        let rum_enabled = match env::var("HMS_RUM_ENABLED") {
            Ok(value) => parse_bool(&value, "HMS_RUM_ENABLED")?,
            Err(_) => false,
        };
        let ops_auth_mode = match env::var("HMS_OPS_AUTH_MODE") {
            Ok(value) => parse_ops_auth_mode(&value)?,
            Err(_) => OpsAuthMode::HmsPermission,
        };
        let cloudflare_access = CloudflareAccessConfig {
            team_domain: env_optional("HMS_CLOUDFLARE_ACCESS_TEAM_DOMAIN")
                .map(normalize_cloudflare_team_domain),
            audience: env_optional("HMS_CLOUDFLARE_ACCESS_AUD"),
            allowed_emails: env_optional("HMS_CLOUDFLARE_ACCESS_ALLOWED_EMAILS")
                .map(|value| parse_email_list(&value))
                .unwrap_or_default(),
            test_secret: env_optional("HMS_CLOUDFLARE_ACCESS_TEST_SECRET"),
        };
        validate_ops_auth(&environment, ops_auth_mode, &cloudflare_access)?;
        let ops_prometheus = OpsPrometheusConfig {
            enabled: match env::var("HMS_OPS_PROMETHEUS_ENABLED") {
                Ok(value) => parse_bool(&value, "HMS_OPS_PROMETHEUS_ENABLED")?,
                Err(_) => false,
            },
            url: env_optional("HMS_OPS_PROMETHEUS_URL"),
            timeout: match env::var("HMS_OPS_PROMETHEUS_TIMEOUT_MS") {
                Ok(value) => {
                    Duration::from_millis(parse_u64(&value, "HMS_OPS_PROMETHEUS_TIMEOUT_MS")?)
                }
                Err(_) => OpsPrometheusConfig::default().timeout,
            },
        };
        let account_setup_delivery = account_setup_delivery_config(&environment)?;
        let proxy_ranges: Vec<String> = env::var("HMS_TRUSTED_PROXY_CIDRS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect();
        let trusted_proxy_cidrs=hms_domain::network::NetworkRanges::parse(&proxy_ranges,true).map_err(|_|anyhow::anyhow!("HMS_TRUSTED_PROXY_CIDRS must contain at most 64 valid, non-universal explicit CIDRs"))?;

        let webauthn = webauthn_from_env(&environment)?;
        Ok(Self {
            environment,
            listen_addr,
            database_url,
            direct_database_url: env_optional("HMS_DIRECT_DATABASE_URL"),
            migration_database_url,
            database_max_connections: database_pools.max_connections,
            database_pool_mode: database_pools.mode,
            database_statement_timeout_ms: database_pools.statement_timeout_ms,
            background_database_statement_timeout_ms: database_pools
                .background_statement_timeout_ms,
            background_database_max_connections: database_pools.background_max_connections,
            redis_addr,
            facility_code,
            webauthn,
            jwt_secret,
            access_token_ttl: Duration::from_secs(10 * 60),
            refresh_token_ttl: Duration::from_secs(12 * 60 * 60),
            session_idle_timeout,
            session_absolute_timeout,
            auth_cache_max_entries,
            password_work_max_concurrency,
            admission: AdmissionConfig::from_env(env::var)?,
            cookie_secure,
            deployment_profile,
            auto_migrate,
            provision_baseline,
            search_index_rebuild_on_start,
            rum_enabled,
            ops_auth_mode,
            cloudflare_access,
            ops_prometheus,
            account_setup_delivery,
            trusted_proxy_cidrs,
        })
    }

    pub fn for_tests_with_database_url(database_url: String) -> Self {
        // The caller supplies the isolated Docker test database's explicit route.
        let migration_database_url = Some(
            MigrationEndpointConfig::new(database_url.clone())
                .expect("explicit isolated test migration endpoint"),
        );
        Self {
            environment: "test".to_owned(),
            listen_addr: "127.0.0.1:0".parse().expect("static test address parses"),
            database_url,
            direct_database_url: None,
            migration_database_url,
            database_max_connections: 10,
            database_pool_mode: DatabasePoolMode::Direct,
            database_statement_timeout_ms: DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS,
            background_database_statement_timeout_ms:
                DEFAULT_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS,
            background_database_max_connections: DEFAULT_BACKGROUND_DATABASE_MAX_CONNECTIONS,
            redis_addr: None,
            facility_code: "HMS".to_owned(),
            jwt_secret: "test-only-hms-v2-jwt-secret".to_owned(),
            webauthn: hms_auth::WebAuthnConfig::localhost_for_tests(),
            access_token_ttl: Duration::from_secs(10 * 60),
            refresh_token_ttl: Duration::from_secs(12 * 60 * 60),
            session_idle_timeout: Duration::from_secs(30 * 60),
            session_absolute_timeout: Duration::from_secs(8 * 60 * 60),
            auth_cache_max_entries: 16_384,
            password_work_max_concurrency: 8,
            admission: AdmissionConfig::default(),
            cookie_secure: false,
            deployment_profile: DeploymentProfile::Hospital,
            auto_migrate: true,
            provision_baseline: true,
            search_index_rebuild_on_start: true,
            rum_enabled: false,
            ops_auth_mode: OpsAuthMode::HmsPermission,
            cloudflare_access: CloudflareAccessConfig::default(),
            ops_prometheus: OpsPrometheusConfig::default(),
            account_setup_delivery: AccountSetupDeliveryConfig {
                mode: AccountSetupDeliveryMode::TestSink,
                public_app_url: Some("http://localhost".to_owned()),
                ..AccountSetupDeliveryConfig::default()
            },
            trusted_proxy_cidrs: Default::default(),
        }
    }
}

#[derive(Debug)]
struct DatabasePoolSettings {
    mode: DatabasePoolMode,
    max_connections: u32,
    statement_timeout_ms: u32,
    background_statement_timeout_ms: u32,
    background_max_connections: u32,
}

impl DatabasePoolSettings {
    fn read(get: impl Fn(&str) -> Result<String, env::VarError>) -> anyhow::Result<Self> {
        let optional = |name: &str| match get(name) {
            Ok(value) => Ok(Some(value)),
            Err(env::VarError::NotPresent) => Ok(None),
            Err(env::VarError::NotUnicode(_)) => bail!("{name} must be valid Unicode"),
        };
        let limit = |name: &str, default: u32, max: u32| {
            let Some(value) = optional(name)? else {
                return Ok(default);
            };
            let parsed = parse_u32(&value, name)?;
            if parsed > max {
                bail!("{name} must be at most {max}");
            }
            Ok(parsed)
        };
        let mode = match optional("HMS_DATABASE_POOL_MODE")?
            .as_deref()
            .map(str::trim)
        {
            None | Some("direct") => DatabasePoolMode::Direct,
            Some("transaction") => DatabasePoolMode::Transaction,
            _ => bail!("HMS_DATABASE_POOL_MODE must be direct or transaction"),
        };
        Ok(Self {
            mode,
            // SQLx eagerly allocates the idle queue for each pool.
            max_connections: limit("HMS_DATABASE_MAX_CONNECTIONS", 10, u16::MAX.into())?,
            // PostgreSQL's statement_timeout accepts signed 32-bit milliseconds.
            // Zero disables cancellation, so every configured limit is positive.
            statement_timeout_ms: limit(
                "HMS_DATABASE_STATEMENT_TIMEOUT_MS",
                DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS,
                i32::MAX as u32,
            )?,
            background_statement_timeout_ms: limit(
                "HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS",
                DEFAULT_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS,
                i32::MAX as u32,
            )?,
            background_max_connections: limit(
                "HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS",
                DEFAULT_BACKGROUND_DATABASE_MAX_CONNECTIONS,
                u16::MAX.into(),
            )?,
        })
    }
}

fn env_optional(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn parse_u32(value: &str, name: &str) -> anyhow::Result<u32> {
    let parsed = value
        .trim()
        .parse::<u32>()
        .with_context(|| format!("{name} must be an integer"))?;
    if parsed == 0 {
        bail!("{name} must be greater than zero");
    }
    Ok(parsed)
}

fn parse_u64(value: &str, name: &str) -> anyhow::Result<u64> {
    let parsed = value
        .trim()
        .parse::<u64>()
        .with_context(|| format!("{name} must be an integer"))?;
    if parsed == 0 {
        bail!("{name} must be greater than zero");
    }
    Ok(parsed)
}

fn parse_usize(value: &str, name: &str) -> anyhow::Result<usize> {
    let parsed = value
        .trim()
        .parse::<usize>()
        .with_context(|| format!("{name} must be an integer"))?;
    if parsed == 0 {
        bail!("{name} must be greater than zero");
    }
    Ok(parsed)
}

fn parse_bool(value: &str, name: &str) -> anyhow::Result<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => bail!("{name} must be a boolean"),
    }
}

fn parse_ops_auth_mode(value: &str) -> anyhow::Result<OpsAuthMode> {
    match value.trim().to_ascii_lowercase().as_str() {
        "hms" | "hms_permission" | "hms-permission" => Ok(OpsAuthMode::HmsPermission),
        "cloudflare" | "cloudflare_access" | "cloudflare-access" => {
            Ok(OpsAuthMode::CloudflareAccess)
        }
        "hybrid" => Ok(OpsAuthMode::Hybrid),
        _ => bail!("HMS_OPS_AUTH_MODE must be hms_permission, cloudflare_access, or hybrid"),
    }
}

fn normalize_cloudflare_team_domain(value: String) -> String {
    let trimmed = value.trim().trim_end_matches('/').to_owned();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(&trimmed);
    format!("https://{without_scheme}")
}

fn parse_email_list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(|email| email.trim().to_ascii_lowercase())
        .filter(|email| !email.is_empty())
        .collect()
}

fn validate_ops_auth(
    environment: &str,
    mode: OpsAuthMode,
    cloudflare: &CloudflareAccessConfig,
) -> anyhow::Result<()> {
    if environment != "test" && cloudflare.test_secret.is_some() {
        bail!("HMS_CLOUDFLARE_ACCESS_TEST_SECRET is only allowed in tests");
    }

    if !mode.allows_cloudflare_access() {
        return Ok(());
    }

    if cloudflare.team_domain.is_none() {
        bail!("HMS_CLOUDFLARE_ACCESS_TEAM_DOMAIN is required for Cloudflare ops auth");
    }
    if cloudflare.audience.is_none() {
        bail!("HMS_CLOUDFLARE_ACCESS_AUD is required for Cloudflare ops auth");
    }
    if cloudflare.allowed_emails.is_empty() {
        bail!("HMS_CLOUDFLARE_ACCESS_ALLOWED_EMAILS is required for Cloudflare ops auth");
    }

    Ok(())
}

fn account_setup_delivery_config(environment: &str) -> anyhow::Result<AccountSetupDeliveryConfig> {
    let webhook_url = env_optional("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL");
    let public_app_url = env_optional("HMS_PUBLIC_APP_URL");
    let timeout = match env::var("HMS_ACCOUNT_SETUP_DELIVERY_TIMEOUT_MS") {
        Ok(value) => {
            Duration::from_millis(parse_u64(&value, "HMS_ACCOUNT_SETUP_DELIVERY_TIMEOUT_MS")?)
        }
        Err(_) => AccountSetupDeliveryConfig::default().timeout,
    };
    let explicit_mode = env_optional("HMS_ACCOUNT_SETUP_DELIVERY_MODE")
        .map(|value| parse_account_setup_delivery_mode(&value))
        .transpose()?;
    let mode = explicit_mode.unwrap_or_else(|| {
        if environment == "test" {
            AccountSetupDeliveryMode::TestSink
        } else if webhook_url.is_some() {
            AccountSetupDeliveryMode::Webhook
        } else {
            AccountSetupDeliveryMode::Disabled
        }
    });

    match mode {
        AccountSetupDeliveryMode::Disabled => {
            if environment == "production" {
                bail!("HMS_ACCOUNT_SETUP_DELIVERY_MODE must be webhook in production");
            }
        }
        AccountSetupDeliveryMode::TestSink => {
            if environment != "test" {
                bail!("HMS_ACCOUNT_SETUP_DELIVERY_MODE=test_sink is only allowed in tests");
            }
        }
        AccountSetupDeliveryMode::Webhook => {
            let webhook_url = webhook_url.as_deref().ok_or_else(|| {
                anyhow::anyhow!(
                    "HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL is required when staff setup delivery uses webhook mode"
                )
            })?;
            let public_app_url = public_app_url.as_deref().ok_or_else(|| {
                anyhow::anyhow!(
                    "HMS_PUBLIC_APP_URL is required when staff setup delivery uses webhook mode"
                )
            })?;
            validate_delivery_url(
                webhook_url,
                "HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL",
                environment,
            )?;
            validate_delivery_url(public_app_url, "HMS_PUBLIC_APP_URL", environment)?;
        }
    }

    Ok(AccountSetupDeliveryConfig {
        mode,
        webhook_url,
        public_app_url,
        timeout,
    })
}

fn parse_account_setup_delivery_mode(value: &str) -> anyhow::Result<AccountSetupDeliveryMode> {
    match value.trim().to_ascii_lowercase().as_str() {
        "disabled" => Ok(AccountSetupDeliveryMode::Disabled),
        "webhook" => Ok(AccountSetupDeliveryMode::Webhook),
        "test_sink" => Ok(AccountSetupDeliveryMode::TestSink),
        _ => bail!("HMS_ACCOUNT_SETUP_DELIVERY_MODE must be disabled, webhook, or test_sink"),
    }
}

fn validate_delivery_url(value: &str, name: &str, environment: &str) -> anyhow::Result<()> {
    let url = reqwest::Url::parse(value).with_context(|| format!("{name} must be a URL"))?;
    if environment != "development" && environment != "test" && url.scheme() != "https" {
        bail!("{name} must use https outside development and tests");
    }
    Ok(())
}

fn parse_deployment_profile(value: &str) -> anyhow::Result<DeploymentProfile> {
    match value.trim() {
        "chps_compound" => Ok(DeploymentProfile::ChpsCompound),
        "health_center" => Ok(DeploymentProfile::HealthCenter),
        "clinic" => Ok(DeploymentProfile::Clinic),
        "hospital" => Ok(DeploymentProfile::Hospital),
        "district_hospital" => Ok(DeploymentProfile::DistrictHospital),
        "regional_hospital" => Ok(DeploymentProfile::RegionalHospital),
        "teaching_hospital" => Ok(DeploymentProfile::TeachingHospital),
        "hospital_network" => Ok(DeploymentProfile::HospitalNetwork),
        _ => bail!("HMS_DEPLOYMENT_PROFILE must be a supported deployment profile"),
    }
}

fn webauthn_from_env(environment: &str) -> anyhow::Result<hms_auth::WebAuthnConfig> {
    let dev = matches!(environment, "development" | "test");
    let rp = env::var("HMS_WEBAUTHN_RP_ID")
        .ok()
        .or_else(|| dev.then(|| "localhost".to_owned()))
        .context("HMS_WEBAUTHN_RP_ID is required outside development and tests")?;
    let origin = env::var("HMS_WEBAUTHN_RP_ORIGIN")
        .ok()
        .or_else(|| dev.then(|| "http://localhost:8080".to_owned()))
        .context("HMS_WEBAUTHN_RP_ORIGIN is required outside development and tests")?;
    validate_webauthn_config(
        environment,
        rp,
        origin,
        env::var("HMS_WEBAUTHN_RP_NAME").unwrap_or_else(|_| "Ossal".to_owned()),
    )
}
fn validate_webauthn_config(
    environment: &str,
    rp: String,
    origin: String,
    name: String,
) -> anyhow::Result<hms_auth::WebAuthnConfig> {
    let dev = matches!(environment, "development" | "test");
    let url = reqwest::Url::parse(&origin)
        .map_err(|_| anyhow::anyhow!("HMS_WEBAUTHN_RP_ORIGIN must be an origin"))?;
    let host = url
        .host_str()
        .context("HMS_WEBAUTHN_RP_ORIGIN must have a host")?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || (!dev && url.scheme() != "https")
        || !matches!(url.scheme(), "http" | "https")
        || rp.is_empty()
        || rp.contains(['/', ':', '@', ' '])
        || !(host == rp || host.ends_with(&format!(".{rp}")))
    {
        bail!("WebAuthn requires a matching explicit RP ID and trusted origin")
    }
    let config = hms_auth::WebAuthnConfig {
        rp_id: rp,
        rp_origin: origin,
        rp_name: name,
        challenge_ttl: chrono::Duration::minutes(5),
    };
    if !hms_auth::webauthn_config_is_valid(&config) {
        bail!("WebAuthn RP configuration must be valid")
    }
    Ok(config)
}

#[cfg(test)]
mod admission_config_tests {
    use super::*;

    #[test]
    fn missing_settings_use_the_same_defaults_in_runtime_and_test_routers() {
        let runtime = AdmissionConfig::from_env(|_| Err(env::VarError::NotPresent)).unwrap();
        let test = Config::for_tests_with_database_url("synthetic".to_owned());
        assert_eq!(runtime, test.admission);
        assert_eq!(runtime.critical_limit, 32);
        assert_eq!(runtime.operational_limit, 6);
        assert_eq!(runtime.queue_timeout, Duration::from_millis(175));
    }

    #[test]
    fn independent_limits_accept_inclusive_bounds() {
        let limits = AdmissionConfig::from_env(|name| match name {
            "HMS_ADMISSION_CRITICAL_LIMIT" => Ok("1024".into()),
            "HMS_ADMISSION_OPERATIONAL_LIMIT" => Ok("1".into()),
            "HMS_ADMISSION_QUEUE_TIMEOUT_MS" => Ok("250".into()),
            _ => Err(env::VarError::NotPresent),
        })
        .unwrap();
        assert_eq!(limits.critical_limit, 1024);
        assert_eq!(limits.operational_limit, 1);
        assert_eq!(limits.queue_timeout, Duration::from_millis(250));
    }

    #[test]
    fn direct_configuration_must_also_fit_the_queue_and_slot_bounds() {
        let mut limits = AdmissionConfig {
            queue_timeout: Duration::from_millis(1),
            ..AdmissionConfig::default()
        };
        assert!(limits.validate().is_ok());
        limits.queue_timeout = Duration::ZERO;
        assert!(limits.validate().is_err());
        limits.queue_timeout = Duration::from_millis(175);
        limits.critical_limit = 0;
        assert!(limits.validate().is_err());
        limits.critical_limit = usize::MAX;
        assert!(limits.validate().is_err());
    }

    #[test]
    fn malformed_or_excessive_settings_fail_without_echoing_values() {
        for (name, excessive) in [
            (AdmissionConfig::CRITICAL, "1025"),
            (AdmissionConfig::OPERATIONAL, "1025"),
            (AdmissionConfig::TIMEOUT, "251"),
        ] {
            for value in [
                "",
                "0",
                "-1",
                "synthetic",
                "18446744073709551616",
                excessive,
            ] {
                let error = AdmissionConfig::from_env(|key| {
                    if key == name {
                        Ok(value.to_owned())
                    } else {
                        Err(env::VarError::NotPresent)
                    }
                })
                .unwrap_err();
                assert!(error.to_string().contains(name));
                assert!(!format!("{error:#}").contains("synthetic"));
            }
        }
        let error =
            AdmissionConfig::from_env(|_| Err(env::VarError::NotUnicode("synthetic".into())))
                .unwrap_err();
        assert!(!format!("{error:#}").contains("synthetic"));
    }
}

#[cfg(test)]
mod webauthn_config_tests {
    use super::*;
    #[test]
    fn production_requires_exact_trusted_origin_and_compatible_rp() {
        for (rp, origin) in [
            ("hms.example", "http://hms.example"),
            ("other.example", "https://hms.example"),
            ("hms.example", "https://user:secret@hms.example"),
            ("hms.example", "https://hms.example/path"),
            ("hms.example", "https://hms.example/?secret=value"),
            ("hms.example", "https://hms.example/#fragment"),
            ("", "https://hms.example"),
        ] {
            assert!(validate_webauthn_config(
                "production",
                rp.to_owned(),
                origin.to_owned(),
                "HMS".to_owned()
            )
            .is_err());
        }
        let valid = validate_webauthn_config(
            "production",
            "hms.example".to_owned(),
            "https://app.hms.example".to_owned(),
            "HMS".to_owned(),
        )
        .unwrap();
        assert_eq!(valid.rp_id, "hms.example");
        assert!(validate_webauthn_config(
            "test",
            "localhost".to_owned(),
            "http://localhost:8080".to_owned(),
            "HMS".to_owned()
        )
        .is_ok());
    }
}

#[cfg(test)]
mod database_pool_tests {
    use super::*;

    fn settings(values: &[(&str, &str)]) -> anyhow::Result<DatabasePoolSettings> {
        DatabasePoolSettings::read(|name| {
            values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
                .ok_or(env::VarError::NotPresent)
        })
    }

    #[test]
    fn default_limits_also_apply_to_isolated_databases() {
        let defaults = settings(&[]).unwrap();
        assert_eq!(defaults.mode, DatabasePoolMode::Direct);
        assert_eq!(defaults.max_connections, 10);
        assert_eq!(defaults.background_max_connections, 3);
        assert_eq!(defaults.statement_timeout_ms, 3_000);
        assert_eq!(defaults.background_statement_timeout_ms, 8_000);

        let test = Config::for_tests_with_database_url("synthetic application route".into());
        assert_eq!(test.database_pool_mode, defaults.mode);
        assert_eq!(test.database_max_connections, defaults.max_connections);
        assert_eq!(
            test.background_database_max_connections,
            defaults.background_max_connections
        );
        assert_eq!(
            test.database_statement_timeout_ms,
            defaults.statement_timeout_ms
        );
        assert_eq!(
            test.background_database_statement_timeout_ms,
            defaults.background_statement_timeout_ms
        );
    }

    #[test]
    fn independent_pool_limits_and_explicit_transaction_mode() {
        let limits = settings(&[
            ("HMS_DATABASE_POOL_MODE", "transaction"),
            ("HMS_DATABASE_MAX_CONNECTIONS", "12"),
            ("HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS", " 1 "),
            ("HMS_DATABASE_STATEMENT_TIMEOUT_MS", "1"),
            ("HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS", "2147483647"),
        ])
        .unwrap();
        assert_eq!(limits.mode, DatabasePoolMode::Transaction);
        assert_eq!(limits.max_connections, 12);
        assert_eq!(limits.background_max_connections, 1);
        assert_eq!(limits.statement_timeout_ms, 1);
        assert_eq!(limits.background_statement_timeout_ms, i32::MAX as u32);
    }

    #[test]
    fn both_connection_limits_accept_the_largest_supported_queue() {
        let limits = settings(&[
            ("HMS_DATABASE_MAX_CONNECTIONS", "65535"),
            ("HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS", "65535"),
        ])
        .unwrap();
        assert_eq!(limits.max_connections, u32::from(u16::MAX));
        assert_eq!(limits.background_max_connections, u32::from(u16::MAX));
    }

    #[test]
    fn invalid_limits_fail_without_echoing_environment_values() {
        for (name, overflow) in [
            ("HMS_DATABASE_STATEMENT_TIMEOUT_MS", "2147483648"),
            ("HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS", "2147483648"),
            ("HMS_DATABASE_MAX_CONNECTIONS", "65536"),
            ("HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS", "65536"),
            ("HMS_DATABASE_POOL_MODE", "unknown"),
        ] {
            for value in ["", "0", "-1", "synthetic invalid value", overflow] {
                let error = settings(&[(name, value)]).unwrap_err().to_string();
                assert!(error.contains(name));
                assert!(!error.contains("synthetic"));
            }
        }
        let error =
            DatabasePoolSettings::read(|_| Err(env::VarError::NotUnicode("synthetic".into())))
                .unwrap_err();
        assert!(!format!("{error:#}").contains("synthetic"));
    }
}

#[cfg(test)]
mod realtime_endpoint_tests {
    use super::*;

    #[test]
    fn only_an_explicit_direct_route_can_enable_the_listener() {
        let mut config = Config::for_tests_with_database_url("postgres://db:5432/test".to_owned());
        assert!(config.migration_endpoint().unwrap().is_some());
        assert!(config.realtime_endpoint().is_none());
        for value in ["", "not a URL", "postgres://pgbouncer:6432/test"] {
            config.direct_database_url = Some(value.to_owned());
            assert!(config.realtime_endpoint().is_none());
        }
        config.direct_database_url = Some(config.database_url.clone());
        assert!(config.realtime_endpoint().is_some());
    }

    #[test]
    fn debugging_configuration_omits_all_database_routes_and_secrets() {
        let mut config =
            Config::for_tests_with_database_url("synthetic application route".to_owned());
        config.direct_database_url = Some("synthetic listener route".to_owned());
        let debug = format!("{config:?}");
        assert!(!debug.contains("synthetic"));
        assert!(!debug.contains(&config.jwt_secret));
    }
}

#[cfg(test)]
mod migration_endpoint_tests {
    use super::*;

    #[test]
    fn migration_route_is_explicit_optional_and_never_inferred_from_app_url() {
        let mut config =
            Config::for_tests_with_database_url("synthetic application route".to_owned());
        config.migration_database_url = None;
        assert!(config.migration_endpoint().is_err());
        config.auto_migrate = false;
        assert_eq!(config.migration_endpoint().unwrap(), None);
        config.migration_database_url =
            Some(MigrationEndpointConfig::new("synthetic dedicated route".to_owned()).unwrap());
        assert_eq!(config.migration_endpoint().unwrap(), None);
        config.auto_migrate = true;
        assert_eq!(
            config.migration_endpoint().unwrap(),
            Some("synthetic dedicated route")
        );
    }

    #[test]
    fn migration_endpoint_debug_never_exposes_its_value() {
        let endpoint =
            MigrationEndpointConfig::new("synthetic credential-bearing endpoint".to_owned())
                .unwrap();
        assert_eq!(
            format!("{endpoint:?}"),
            "MigrationEndpointConfig([REDACTED])"
        );
        assert!(MigrationEndpointConfig::new("  ".to_owned()).is_err());
    }
}
