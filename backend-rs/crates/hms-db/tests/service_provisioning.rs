use hms_db::{
    provision::{provision_baseline, BaselineProvisioning},
    test_support::TestDatabase,
    PgPool,
};
use hms_domain::deployment::DeploymentProfile;

async fn setup(
    profile: DeploymentProfile,
    fixtures: bool,
) -> (TestDatabase, PgPool, BaselineProvisioning) {
    let database = TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    let baseline = BaselineProvisioning {
        seed_demo_patients: fixtures,
        ..BaselineProvisioning::hms_local(profile)
    };
    provision_baseline(&pool, &baseline).await.unwrap();
    (database, pool, baseline)
}

async fn capacity(pool: &PgPool) -> (i64, i64) {
    sqlx::query_as("SELECT (SELECT count(*) FROM wards), (SELECT count(*) FROM beds)")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn outpatient_fixtures_skip_inpatient_capacity_and_unavailable_services() {
    for profile in [
        DeploymentProfile::ChpsCompound,
        DeploymentProfile::HealthCenter,
        DeploymentProfile::Clinic,
    ] {
        let (_database, pool, _) = setup(profile, true).await;
        assert_eq!(capacity(&pool).await, (0, 0));
        let available: (bool, bool, bool) = sqlx::query_as(
            "SELECT EXISTS(SELECT 1 FROM clinics),
                    EXISTS(SELECT 1 FROM lab_tests),
                    EXISTS(SELECT 1 FROM cash_drawers)",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let extended = profile != DeploymentProfile::ChpsCompound;
        assert_eq!(available, (true, extended, extended));
        let hospital_structure: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM committees) OR
                    EXISTS(SELECT 1 FROM organization_units WHERE code IN ('EMERGENCY','MEDICINE'))",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(!hospital_structure);
        pool.close().await;
    }
}

#[tokio::test]
async fn real_facilities_never_start_with_a_synthetic_bed_or_test_login() {
    let (_database, pool, baseline) = setup(DeploymentProfile::Hospital, false).await;
    provision_baseline(&pool, &baseline).await.unwrap();
    assert_eq!(capacity(&pool).await, (0, 0));
    let users: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(users, 1);
}

#[tokio::test]
async fn reprovision_respects_service_overrides_and_preserves_existing_capacity() {
    let (_database, pool, baseline) = setup(DeploymentProfile::Clinic, true).await;
    sqlx::query(
        "INSERT INTO facility_feature_entitlements (facility_id,feature_key,enabled)
         VALUES ($1,'wards',true), ($1,'admissions',true), ($1,'nursing',true)",
    )
    .bind(baseline.facility_id)
    .execute(&pool)
    .await
    .unwrap();
    provision_baseline(&pool, &baseline).await.unwrap();
    assert_eq!(capacity(&pool).await, (1, 1));
    sqlx::query("UPDATE wards SET name = 'Configured ward', status = 'inactive'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE beds SET status = 'closed'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE clinics SET name = 'Configured clinic', is_active = false")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE cash_drawers SET active = false WHERE code = 'MAIN'")
        .execute(&pool)
        .await
        .unwrap();
    provision_baseline(&pool, &baseline).await.unwrap();
    let preserved: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM wards WHERE name='Configured ward' AND status='inactive')
          AND EXISTS (SELECT 1 FROM beds WHERE status='closed')
          AND EXISTS (SELECT 1 FROM clinics WHERE name='Configured clinic' AND NOT is_active)
          AND EXISTS (SELECT 1 FROM cash_drawers WHERE code='MAIN' AND NOT active)
          AND (SELECT count(*) FROM facility_feature_entitlements WHERE enabled) = 3",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(preserved);
    assert_eq!(capacity(&pool).await, (1, 1));
    sqlx::query("UPDATE facility_feature_entitlements SET enabled = false")
        .execute(&pool)
        .await
        .unwrap();
    provision_baseline(&pool, &baseline).await.unwrap();
    assert_eq!(capacity(&pool).await, (1, 1));
}

#[tokio::test]
async fn an_upgrade_cannot_reclassify_or_reactivate_a_facility() {
    let (_database, pool, mut baseline) = setup(DeploymentProfile::Clinic, false).await;
    baseline.deployment_profile = DeploymentProfile::Hospital;
    assert!(provision_baseline(&pool, &baseline).await.is_err());
    baseline.deployment_profile = DeploymentProfile::Clinic;
    sqlx::query("UPDATE facilities SET is_active = false")
        .execute(&pool)
        .await
        .unwrap();
    assert!(provision_baseline(&pool, &baseline).await.is_err());
    let unchanged: bool = sqlx::query_scalar(
        "SELECT deployment_profile = 'clinic' AND NOT is_active FROM facilities",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(unchanged);
}
