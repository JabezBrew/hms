use chrono::{DateTime, SubsecRound, Utc};
use hms_db::consent::{self, ConsentGrantExpired, NewConsentGrant};
use hms_db::test_support::TestDatabase;
use hms_db::PgPool;
use hms_domain::consent::{ConsentGrantStatus, ConsentScope};
use hms_domain::deployment::DeploymentProfile;
use std::time::Duration;
use uuid::Uuid;

async fn grant_fixture() -> (TestDatabase, PgPool, NewConsentGrant) {
    let (database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");
    let patient_id = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("patient exists");

    (
        database,
        pool,
        NewConsentGrant {
            id: Uuid::new_v4(),
            facility_id,
            patient_id,
            scope: ConsentScope::ReferralCoordination,
            purpose: "Specialist referral coordination".to_owned(),
            expires_at: None,
            created_by_user_id: owner_id,
        },
    )
}

async fn consent_audit_count(pool: &PgPool, grant_id: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE resource_id=$1 AND resource_type='consent_grant'",
    )
    .bind(grant_id)
    .fetch_one(pool)
    .await
    .expect("consent audit query succeeds")
}

#[tokio::test]
async fn consent_grants_are_patient_and_facility_scoped() {
    let (_database, pool, mut command) = grant_fixture().await;
    let facility_id = command.facility_id;
    let owner_id = command.created_by_user_id;
    let expires_at = (Utc::now() + chrono::Duration::days(30)).trunc_subsecs(6);
    command.expires_at = Some(expires_at);
    let grant = consent::create_consent_grant(&pool, command)
        .await
        .expect("consent grant create succeeds");
    assert_eq!(grant.status, ConsentGrantStatus::Active);
    assert_eq!(grant.expires_at, Some(expires_at));

    let revoked = consent::revoke_consent_grant(&pool, facility_id, grant.id, owner_id)
        .await
        .expect("consent revoke query succeeds")
        .expect("grant exists");
    assert_eq!(revoked.status, ConsentGrantStatus::Revoked);
    assert!(revoked.revoked_at.is_some());

    let other_facility = Uuid::new_v4();
    assert!(
        consent::list_consent_grants(&pool, other_facility, None, 25)
            .await
            .expect("cross-facility consent list succeeds")
            .is_empty()
    );

    sqlx::query("UPDATE consent_grants SET expires_at = clock_timestamp() WHERE id=$1")
        .bind(grant.id)
        .execute(&pool)
        .await
        .expect("move retained expiry into the past");
    let retained = consent::get_consent_grant(&pool, facility_id, grant.id)
        .await
        .expect("read the exact grant")
        .expect("retained grant exists");
    assert_eq!(retained.status, ConsentGrantStatus::Revoked);
    assert_eq!(retained.revoked_at, revoked.revoked_at);
}

#[tokio::test]
async fn consent_creation_after_its_deadline_rolls_back_grant_and_audit() {
    let (_database, pool, mut command) = grant_fixture().await;
    let facility_id = command.facility_id;
    let grant_id = command.id;
    command.expires_at = Some(Utc::now() - chrono::Duration::minutes(1));
    let err = consent::create_consent_grant(&pool, command)
        .await
        .expect_err("elapsed grants cannot be created");
    assert!(err.is::<ConsentGrantExpired>());
    assert!(consent::get_consent_grant(&pool, facility_id, grant_id)
        .await
        .expect("consent lookup succeeds")
        .is_none());
    assert_eq!(consent_audit_count(&pool, grant_id).await, 0);
}

#[tokio::test]
async fn consent_cannot_be_revoked_if_expiry_passes_while_waiting_for_its_row() {
    let (_database, pool, mut command) = grant_fixture().await;
    let (facility_id, grant_id, owner_id) =
        (command.facility_id, command.id, command.created_by_user_id);
    let expires_at: DateTime<Utc> =
        sqlx::query_scalar("SELECT clock_timestamp() + INTERVAL '3 seconds'")
            .fetch_one(&pool)
            .await
            .expect("set a deadline from the database clock");
    command.expires_at = Some(expires_at);
    consent::create_consent_grant(&pool, command)
        .await
        .expect("create a consent grant before its deadline");

    let mut blocker = pool.begin().await.expect("begin row lock fixture");
    let blocker_pid: i32 = sqlx::query_scalar(
        "SELECT pg_backend_pid() FROM consent_grants WHERE id=$1 FOR NO KEY UPDATE",
    )
    .bind(grant_id)
    .fetch_one(&mut *blocker)
    .await
    .expect("hold exact consent grant without modifying it");
    let revoke = tokio::spawn({
        let pool = pool.clone();
        async move { consent::revoke_consent_grant(&pool, facility_id, grant_id, owner_id).await }
    });
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let (blocked, before_expiry): (bool, bool) = sqlx::query_as(
                "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))), clock_timestamp() < $2",
            )
            .bind(blocker_pid)
            .bind(expires_at)
            .fetch_one(&pool)
            .await
            .expect("observe revoke wait and its expiry ordering");
            assert!(before_expiry, "revoke reached the row before expiry");
            if blocked {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("revoke actually waits for the held row");

    sqlx::query("SELECT pg_sleep(GREATEST(EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp())), 0)::double precision + 0.01)")
        .bind(expires_at)
        .execute(&mut *blocker)
        .await
        .expect("wait on the same database clock until the consent has elapsed");
    blocker.commit().await.expect("release the unchanged row");
    let retained = revoke
        .await
        .expect("revoke task completes")
        .expect("revoke state is conclusive")
        .expect("consent still exists");
    assert_eq!(retained.status, ConsentGrantStatus::Expired);
    assert!(retained.revoked_at.is_none());
    assert_eq!(consent_audit_count(&pool, grant_id).await, 1);
}
