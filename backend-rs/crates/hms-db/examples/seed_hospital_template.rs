//! Prepare the run-owned database created by scripts/test-rust.py.
use hms_db::provision::{provision_baseline, BaselineProvisioning};
use hms_db::test_support::hospital_template_name;
use hms_domain::deployment::DeploymentProfile;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use uuid::Uuid;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let run_id = Uuid::parse_str(&std::env::var("HMS_TEST_HOSPITAL_TEMPLATE")?)?;
    let options = PgConnectOptions::new()
        .host("127.0.0.1")
        .port(5432)
        .username("postgres")
        .password(&std::env::var("PGPASSWORD")?)
        .database(&hospital_template_name(run_id));
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect_with(options)
        .await?;
    hms_db::migrate::run(&pool).await?;
    provision_baseline(
        &pool,
        &BaselineProvisioning::hms_local(DeploymentProfile::Hospital),
    )
    .await?;
    pool.close().await;
    Ok(())
}
