//! Preserve legacy access exactly once and fence stale writes in real PostgreSQL.
use hms_db::{
    migrate::{self, MIGRATOR},
    schema_compatibility::{
        committed_breaking_epoch, require_runtime_schema, PASSWORD_WITNESS_BREAKING_EPOCH,
        REALTIME_NOTIFICATIONS_BREAKING_EPOCH,
    },
    test_support::{TestDatabase, TestDb},
};
use hms_domain::deployment::FeatureKey;
use std::borrow::Cow;
use uuid::Uuid;

#[tokio::test]
async fn legacy_emergency_access_survives_upgrade_without_expanding_grants() -> anyhow::Result<()> {
    verify_legacy_upgrade(REALTIME_NOTIFICATIONS_BREAKING_EPOCH).await
}

#[tokio::test]
async fn populated_witness_schema_upgrades_without_expanding_grants() -> anyhow::Result<()> {
    verify_legacy_upgrade(PASSWORD_WITNESS_BREAKING_EPOCH).await
}

async fn verify_legacy_upgrade(previous_epoch: i64) -> anyhow::Result<()> {
    let database = TestDatabase::create()?;
    let pool = hms_db::connect(database.database_url()).await?;
    // The committed witness schema went straight from 078 to 081. Reproduce
    // that history even if another migration is later backdated into the gap.
    let previous = sqlx::migrate::Migrator {
        migrations: Cow::Owned(
            MIGRATOR
                .iter()
                .filter(|migration| {
                    migration.version <= REALTIME_NOTIFICATIONS_BREAKING_EPOCH
                        || migration.version == previous_epoch
                })
                .cloned()
                .collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    };
    previous.run(&pool).await?;
    // Install the predecessor's actual inputs, without current provisioning.
    sqlx::raw_sql(
        "INSERT INTO deployment_profiles(code,label)
         VALUES ('hospital','Hospital'),('clinic','Clinic');
         INSERT INTO deployment_profile_features(profile_code,feature_key,enabled)
         VALUES ('hospital','nursing',true),('hospital','encounters',true),
                ('clinic','nursing',false),('clinic','encounters',true);
         INSERT INTO facilities(id,code,name,deployment_profile)
         SELECT gen_random_uuid(),code,code,profile FROM (VALUES
             ('base-hospital','hospital'),('base-clinic','clinic'),
             ('clinic-with-triage','clinic'),('nursing-off','hospital'),
             ('encounters-off','hospital')) AS sites(code,profile);
         INSERT INTO facility_feature_entitlements(facility_id,feature_key,enabled)
         SELECT id, CASE WHEN code='encounters-off' THEN 'encounters' ELSE 'nursing' END,
                code='clinic-with-triage'
         FROM facilities WHERE code IN ('clinic-with-triage','nursing-off','encounters-off');
         INSERT INTO users(id,facility_id,email,display_name,password_hash)
         SELECT gen_random_uuid(),f.id,staff.email,'Fixture','disabled'
         FROM facilities f CROSS JOIN (VALUES ('access@example.invalid'),('none@example.invalid')) staff(email);
         INSERT INTO user_features(user_id,feature_key)
         SELECT id,'nursing' FROM users WHERE email='access@example.invalid';
         INSERT INTO patients(id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status)
         SELECT gen_random_uuid(),id,'SYNTHETIC','Synthetic','Fixture','2000-01-01','unknown','active'
         FROM facilities WHERE code='encounters-off';
         INSERT INTO visits(id,facility_id,patient_id,status)
         SELECT gen_random_uuid(),facility_id,id,'in_triage' FROM patients;
         INSERT INTO triage_queue(id,facility_id,visit_id,patient_id,acuity,status)
         SELECT gen_random_uuid(),facility_id,id,patient_id,'urgent','waiting' FROM visits;",
    )
    .execute(&pool)
    .await?;
    assert_eq!(committed_breaking_epoch(&pool).await?, previous_epoch);
    assert!(require_runtime_schema(&pool).await.is_err());
    migrate::run(&pool).await?;
    require_runtime_schema(&pool).await?;
    let settings: Vec<(String, bool, bool, bool)> = sqlx::query_as(
        "SELECT f.code, COALESCE(e.enabled, d.enabled), u.email='access@example.invalid',
                EXISTS(SELECT FROM user_features WHERE user_id=u.id AND feature_key='emergency')
         FROM facilities f JOIN users u ON u.facility_id=f.id
         JOIN deployment_profile_features d ON d.profile_code=f.deployment_profile AND d.feature_key='emergency'
         LEFT JOIN facility_feature_entitlements e ON e.facility_id=f.id AND e.feature_key='emergency'",
    )
    .fetch_all(&pool)
    .await?;
    assert_eq!(settings.len(), 10);
    for (site, enabled, previously_eligible, granted) in settings {
        let expected = matches!(
            site.as_str(),
            "base-hospital" | "clinic-with-triage" | "encounters-off"
        );
        assert_eq!(enabled, expected, "{site}");
        assert_eq!(granted, expected && previously_eligible, "{site}");
    }

    let completed = sqlx::query(
        "UPDATE triage_queue t SET status='completed'
         FROM facility_feature_entitlements e
         WHERE t.facility_id=e.facility_id AND e.feature_key='encounters' AND NOT e.enabled",
    )
    .execute(&pool)
    .await?;
    assert_eq!(completed.rows_affected(), 1);
    sqlx::query("ALTER TABLE triage_queue DISABLE TRIGGER hms_require_service_v1")
        .execute(&pool)
        .await?;
    assert!(require_runtime_schema(&pool).await.is_err());
    Ok(())
}

#[tokio::test]
async fn emergency_shutdown_fences_a_previously_captured_snapshot() -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let mut tx = db.pool().begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT id FROM facilities WHERE id=$1")
        .bind(db.facility_id())
        .fetch_one(&mut *tx)
        .await?;
    let updated = hms_db::admin::update_feature_entitlement(
        db.pool(),
        db.facility_id(),
        FeatureKey::Emergency,
        false,
        db.owner_user_id(),
        None,
    )
    .await?;
    assert!(!updated.unwrap().enabled);
    let result = sqlx::query(
        "INSERT INTO encounters (id,facility_id,patient_id,encounter_type,status)
         VALUES(gen_random_uuid(),$1,$2,'emergency','in_progress')",
    )
    .bind(db.facility_id())
    .bind(Uuid::from_u128(hms_db::provision::PATIENT_ONE_ID))
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        result.as_database_error().and_then(|e| e.code()).as_deref(),
        Some("40001")
    );
    tx.rollback().await?;
    Ok(())
}

#[tokio::test]
async fn billing_can_collect_an_existing_inpatient_balance_after_ward_shutdown(
) -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let invoice: Uuid = sqlx::query_scalar(
        "WITH prior AS (
            INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,status,discharged_at)
            VALUES(gen_random_uuid(),$1,$2,$3,'discharged',now())
            RETURNING id,facility_id,patient_id
         )
         INSERT INTO invoices(id,facility_id,patient_id,admission_case_id,invoice_number,status,gross_amount_minor)
         SELECT gen_random_uuid(),facility_id,patient_id,id,'SYNTHETIC-SETTLE','issued',100 FROM prior
         RETURNING id",
    )
    .bind(db.facility_id())
    .bind(Uuid::from_u128(hms_db::provision::PATIENT_ONE_ID))
    .bind(Uuid::from_u128(hms_db::provision::DEFAULT_WARD_ID))
    .fetch_one(db.pool())
    .await?;
    hms_db::admin::update_feature_entitlement(
        db.pool(),
        db.facility_id(),
        FeatureKey::Admissions,
        false,
        db.owner_user_id(),
        None,
    )
    .await?;
    let settled = sqlx::query(
        "UPDATE invoices SET paid_amount_minor=gross_amount_minor, status='paid' WHERE id=$1",
    )
    .bind(invoice)
    .execute(db.pool())
    .await?;
    assert_eq!(settled.rows_affected(), 1);
    let reopened =
        sqlx::query("UPDATE invoices SET paid_amount_minor=0, status='issued' WHERE id=$1")
            .bind(invoice)
            .execute(db.pool())
            .await
            .unwrap_err();
    assert_eq!(
        reopened.as_database_error().and_then(|e| e.constraint()),
        Some("hms_service_unavailable")
    );
    Ok(())
}
