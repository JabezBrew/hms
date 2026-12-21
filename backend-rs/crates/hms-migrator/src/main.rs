use std::env;

use anyhow::{bail, Context};
use hms_db::provision::{
    provision_baseline, provision_demo_seed, provision_performance_seed, BaselineProvisioning,
    DemoSeedProfile, PerformanceSeedScale,
};
use hms_domain::deployment::DeploymentProfile;
use uuid::Uuid;
mod auth_factor;
mod network_policy;
mod schema_compatibility;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let command = env::args().nth(1);
    if let Some(command) = command.as_deref() {
        match command {
            "check-db" => return check_database_connectivity().await,
            "schema-compatibility" => return schema_compatibility::run().await,
            "provision-edge" => {
                return provision_edge().await.map_err(|_| {
                    anyhow::anyhow!("Hospital edge provisioning could not be confirmed.")
                })
            }
            "auth-readiness" | "bootstrap-factor" | "retire-factor" => {
                return auth_factor::run(command, env::args().skip(2)).await
            }
            "configure-network" => return network_policy::run(env::args().skip(2)).await,
            _ => bail!("unsupported hms-migrator command: {command}"),
        }
    }

    let (database_url, max_connections) = database_settings_from_env()?;
    let profile = env::var("HMS_DEPLOYMENT_PROFILE")
        .ok()
        .as_deref()
        .map(parse_profile)
        .transpose()?
        .unwrap_or(DeploymentProfile::Hospital);
    let performance_seed_scale = performance_seed_scale_from_env()?;
    let demo_seed_profile = demo_seed_profile_from_env()?;
    if demo_seed_profile == Some(DemoSeedProfile::Clinical)
        && (env::var("HMS_ENV").as_deref() != Ok("development")
            || performance_seed_scale.is_some()
            || profile != DeploymentProfile::Hospital)
    {
        bail!("clinical demo requires an isolated development hospital without performance data");
    }
    if demo_seed_profile == Some(DemoSeedProfile::Clinical) {
        // Check the effective SQLx host, including overrides, before any migration.
        let options = database_url
            .parse::<sqlx::postgres::PgConnectOptions>()
            .map_err(|_| anyhow::anyhow!("Invalid clinical demo database target"))?;
        if options.get_socket().is_some()
            || !matches!(options.get_host(), "127.0.0.1" | "::1" | "localhost")
        {
            bail!("clinical demo requires a loopback database");
        }
    }
    let pool = hms_db::pool::connect_with_max_connections(&database_url, max_connections).await?;

    hms_db::migrate::run(&pool).await?;
    hms_db::schema_compatibility::require_runtime_schema(&pool).await?;

    if demo_seed_profile == Some(DemoSeedProfile::Clinical)
        && sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT FROM facilities)")
            .fetch_one(&pool)
            .await?
    {
        bail!("clinical demo requires a fresh database");
    }

    let baseline = baseline_from_env(profile)?;
    let provision_baseline_requested = env::var("HMS_PROVISION_BASELINE")
        .ok()
        .as_deref()
        .map(|value| parse_bool(value, "HMS_PROVISION_BASELINE"))
        .transpose()?
        .unwrap_or(false);
    let search_rebuild_facility_id = search_rebuild_facility_scope(
        provision_baseline_requested,
        performance_seed_scale,
        demo_seed_profile,
        baseline.facility_id,
    );

    let environment = env::var("HMS_ENV").unwrap_or_else(|_| "development".to_owned());
    if performance_seed_is_forbidden(&environment, performance_seed_scale) {
        bail!("HMS_PERF_SEED_SCALE is not allowed when HMS_ENV=production");
    }
    if demo_seed_is_forbidden(&environment, demo_seed_profile) {
        bail!("demo data seeding is not allowed when HMS_ENV=production");
    }

    if provision_baseline_requested
        || performance_seed_scale.is_some()
        || demo_seed_profile.is_some()
    {
        provision_baseline(&pool, &baseline).await?;
    }

    if let Some(seed_scale) = performance_seed_scale {
        provision_performance_seed(&pool, &baseline, seed_scale.config()).await?;
    }
    if let Some(demo_profile) = demo_seed_profile {
        provision_demo_seed(&pool, &baseline, demo_profile).await?;
    }

    if env::var("HMS_SEARCH_INDEX_REBUILD")
        .ok()
        .as_deref()
        .map(|value| parse_bool(value, "HMS_SEARCH_INDEX_REBUILD"))
        .transpose()?
        .unwrap_or(true)
    {
        if let Some(facility_id) = search_rebuild_facility_id {
            hms_db::search::rebuild_search_index_for_facility(&pool, facility_id).await?;
        } else {
            hms_db::search::rebuild_search_index_for_all_facilities(&pool).await?;
        }
    }

    Ok(())
}

async fn provision_edge() -> anyhow::Result<()> {
    // This explicit command must never fall through to the ordinary baseline.
    // Validate all seed controls before connecting, including the legacy demo
    // toggle even when an explicit, disabled profile takes precedence over it.
    let profile = match env::var("HMS_DEPLOYMENT_PROFILE")?.as_str() {
        "clinic" => DeploymentProfile::Clinic,
        "hospital" => DeploymentProfile::Hospital,
        _ => bail!("Invalid hospital edge provisioning profile"),
    };
    if env::args_os().len() != 2
        || env::var("HMS_ENV")? != "production"
        || env::var("HMS_PROVISION_BASELINE")? != "true"
        || env::var("HMS_FACILITY_CODE")?.trim().is_empty()
        || env::var("HMS_FACILITY_NAME")?.trim().is_empty()
        || performance_seed_scale_from_env()?.is_some()
        || demo_seed_profile_from_env()?.is_some()
        || (env::var_os("HMS_SEED_DEMO_DATA").is_some()
            && parse_bool(&env::var("HMS_SEED_DEMO_DATA")?, "HMS_SEED_DEMO_DATA")?)
    {
        bail!("Invalid hospital edge provisioning settings");
    }
    let baseline = baseline_from_env(profile)?;
    let (url, max) = database_settings_from_env()?;
    let pool = hms_db::pool::connect_with_max_connections(&url, max).await?;
    hms_db::provision::provision_empty_hospital_edge(&pool, &baseline).await
}

fn database_settings_from_env() -> anyhow::Result<(String, u32)> {
    let database_url = env::var("HMS_DATABASE_URL")
        .map_err(|_| anyhow::anyhow!("HMS_DATABASE_URL is required"))?;
    let max_connections = env::var("HMS_DATABASE_MAX_CONNECTIONS")
        .ok()
        .as_deref()
        .map(|value| parse_u32(value, "HMS_DATABASE_MAX_CONNECTIONS"))
        .transpose()?
        .unwrap_or(2);

    Ok((database_url, max_connections))
}

async fn check_database_connectivity() -> anyhow::Result<()> {
    let (database_url, max_connections) = database_settings_from_env()?;
    let target = database_target_summary(&database_url);
    let pool = hms_db::pool::connect_with_max_connections(&database_url, max_connections).await?;

    let _: i32 = sqlx::query_scalar("SELECT 1")
        .fetch_one(&pool)
        .await
        .context("database connectivity check query failed")?;

    println!("Database connectivity check passed: {target}");
    Ok(())
}

fn database_target_summary(database_url: &str) -> String {
    let without_scheme = database_url
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(database_url);
    let without_credentials = without_scheme
        .rsplit_once('@')
        .map(|(_, rest)| rest)
        .unwrap_or(without_scheme);
    let (authority, _) = without_credentials
        .split_once('/')
        .unwrap_or((without_credentials, ""));
    format!("target={authority}")
}

fn performance_seed_scale_from_env() -> anyhow::Result<Option<PerformanceSeedScale>> {
    env::var("HMS_PERF_SEED_SCALE")
        .ok()
        .as_deref()
        .map(PerformanceSeedScale::parse)
        .transpose()
        .map(Option::flatten)
}

fn demo_seed_profile_from_env() -> anyhow::Result<Option<DemoSeedProfile>> {
    if let Some(profile) = env::var("HMS_DEMO_SEED_PROFILE").ok() {
        return DemoSeedProfile::parse(&profile);
    }

    let seed_demo_data = env::var("HMS_SEED_DEMO_DATA")
        .ok()
        .as_deref()
        .map(|value| parse_bool(value, "HMS_SEED_DEMO_DATA"))
        .transpose()?
        .unwrap_or(false);
    let default = if env::var("HMS_ENV").as_deref() == Ok("development")
        && env::var("HMS_DEPLOYMENT_PROFILE")
            .unwrap_or_else(|_| "hospital".into())
            .trim()
            == "hospital"
    {
        DemoSeedProfile::Clinical
    } else {
        DemoSeedProfile::Smoke
    };
    Ok(seed_demo_data.then_some(default))
}

fn performance_seed_is_forbidden(
    environment: &str,
    seed_scale: Option<PerformanceSeedScale>,
) -> bool {
    seed_scale.is_some() && environment.eq_ignore_ascii_case("production")
}

fn demo_seed_is_forbidden(environment: &str, seed_profile: Option<DemoSeedProfile>) -> bool {
    seed_profile.is_some() && environment.eq_ignore_ascii_case("production")
}

fn search_rebuild_facility_scope(
    provision_baseline_requested: bool,
    seed_scale: Option<PerformanceSeedScale>,
    seed_profile: Option<DemoSeedProfile>,
    facility_id: Uuid,
) -> Option<Uuid> {
    (provision_baseline_requested || seed_scale.is_some() || seed_profile.is_some())
        .then_some(facility_id)
}

fn baseline_from_env(profile: DeploymentProfile) -> anyhow::Result<BaselineProvisioning> {
    let environment = env::var("HMS_ENV").unwrap_or_else(|_| "development".to_owned());
    let production = environment == "production";
    let owner_email = env::var("HMS_BOOTSTRAP_ADMIN_EMAIL").ok();
    let owner_password = env::var("HMS_BOOTSTRAP_ADMIN_PASSWORD").ok();

    if production && owner_email.as_deref().unwrap_or("").trim().is_empty() {
        bail!("HMS_BOOTSTRAP_ADMIN_EMAIL is required when provisioning production");
    }
    if production && owner_password.as_deref().unwrap_or("").trim().is_empty() {
        bail!("HMS_BOOTSTRAP_ADMIN_PASSWORD is required when provisioning production");
    }

    Ok(BaselineProvisioning {
        facility_id: env::var("HMS_FACILITY_ID")
            .ok()
            .as_deref()
            .map(|value| Uuid::parse_str(value).context("HMS_FACILITY_ID must be a UUID"))
            .transpose()?
            .unwrap_or_else(|| Uuid::from_u128(hms_db::provision::FACILITY_ID)),
        facility_code: env::var("HMS_FACILITY_CODE").unwrap_or_else(|_| "HMS".to_owned()),
        facility_name: env::var("HMS_FACILITY_NAME")
            .unwrap_or_else(|_| "HMS Local Facility".to_owned()),
        deployment_profile: profile,
        owner_email: owner_email.unwrap_or_else(|| "owner@hms.local".to_owned()),
        owner_display_name: env::var("HMS_BOOTSTRAP_ADMIN_NAME")
            .unwrap_or_else(|_| "HMS Owner".to_owned()),
        owner_password: owner_password.unwrap_or_else(|| "ChangeMe123!".to_owned()),
        seed_demo_patients: false,
        ops_operator_emails: env::var("HMS_OPS_OPERATOR_EMAILS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect(),
    })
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

fn parse_bool(value: &str, name: &str) -> anyhow::Result<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => bail!("{name} must be a boolean"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn performance_seed_is_blocked_before_writes_in_production() {
        assert!(performance_seed_is_forbidden(
            "production",
            Some(PerformanceSeedScale::Small)
        ));
        assert!(performance_seed_is_forbidden(
            "PRODUCTION",
            Some(PerformanceSeedScale::Medium)
        ));
        assert!(!performance_seed_is_forbidden("development", None));
        assert!(!performance_seed_is_forbidden(
            "development",
            Some(PerformanceSeedScale::Large)
        ));
        assert!(!performance_seed_is_forbidden("production", None));
    }

    #[test]
    fn demo_seed_is_blocked_before_writes_in_production() {
        assert!(demo_seed_is_forbidden(
            "production",
            Some(DemoSeedProfile::Smoke)
        ));
        assert!(demo_seed_is_forbidden(
            "PRODUCTION",
            Some(DemoSeedProfile::Staging)
        ));
        assert!(!demo_seed_is_forbidden("development", None));
        assert!(!demo_seed_is_forbidden(
            "development",
            Some(DemoSeedProfile::Small)
        ));
        assert!(!demo_seed_is_forbidden(
            "development",
            Some(DemoSeedProfile::Medium)
        ));
        assert!(!demo_seed_is_forbidden(
            "development",
            Some(DemoSeedProfile::Large)
        ));
        assert!(!demo_seed_is_forbidden("production", None));
    }

    #[test]
    fn search_rebuild_scopes_to_seeded_facility_when_seed_or_baseline_runs() {
        let facility_id = Uuid::from_u128(hms_db::provision::FACILITY_ID);

        assert_eq!(
            search_rebuild_facility_scope(false, None, None, facility_id),
            None
        );
        assert_eq!(
            search_rebuild_facility_scope(true, None, None, facility_id),
            Some(facility_id)
        );
        assert_eq!(
            search_rebuild_facility_scope(
                false,
                Some(PerformanceSeedScale::Small),
                None,
                facility_id
            ),
            Some(facility_id)
        );
        assert_eq!(
            search_rebuild_facility_scope(false, None, Some(DemoSeedProfile::Large), facility_id),
            Some(facility_id)
        );
    }

    #[test]
    fn database_target_summary_never_includes_credentials() {
        let summary = database_target_summary(
            "postgres://hms:super-secret@10.216.13.2:5432/hms?sslmode=require",
        );

        assert_eq!(summary, "target=10.216.13.2:5432");
        assert!(!summary.contains("super-secret"));
        assert!(!summary.contains("hms:"));
        assert!(!summary.contains("database="));
    }

    #[test]
    fn database_target_summary_handles_urls_without_credentials() {
        let summary = database_target_summary("postgres://10.216.13.2:5432/hms");

        assert_eq!(summary, "target=10.216.13.2:5432");
    }
}

fn parse_profile(value: &str) -> anyhow::Result<DeploymentProfile> {
    match value.trim() {
        "chps_compound" => Ok(DeploymentProfile::ChpsCompound),
        "health_center" => Ok(DeploymentProfile::HealthCenter),
        "clinic" => Ok(DeploymentProfile::Clinic),
        "hospital" => Ok(DeploymentProfile::Hospital),
        "district_hospital" => Ok(DeploymentProfile::DistrictHospital),
        "regional_hospital" => Ok(DeploymentProfile::RegionalHospital),
        "teaching_hospital" => Ok(DeploymentProfile::TeachingHospital),
        "hospital_network" => Ok(DeploymentProfile::HospitalNetwork),
        _ => Err(anyhow::anyhow!(
            "HMS_DEPLOYMENT_PROFILE must be a supported deployment profile"
        )),
    }
}
