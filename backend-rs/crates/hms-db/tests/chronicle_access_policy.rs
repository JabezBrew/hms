use chrono::{Duration, Utc};
use hms_db::auth::{
    assurance::{BusinessFactorActor, FactorError},
    insert_refresh_session, NewRefreshSession, WebAuthnActor,
};
use hms_db::chronicle_access_policy::{get, set, Policy, VersionConflict};
use hms_db::network::{get_policy, NetworkPublicationError};
use hms_db::test_support::TestDb;
use hms_domain::deployment::DeploymentProfile;
use uuid::Uuid;

async fn actor(db: &TestDb) -> anyhow::Result<BusinessFactorActor> {
    let user_id = db.owner_user_id();
    let facility_id = db.facility_id();
    let session_id = Uuid::new_v4();
    let (session_version, permission_version) =
        sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
            .bind(user_id)
            .fetch_one(db.pool())
            .await?;
    let now = Utc::now();
    let until = now + Duration::minutes(10);
    insert_refresh_session(
        db.pool(),
        &NewRefreshSession {
            token_hash: Uuid::new_v4().to_string(),
            session_id,
            session_family_id: session_id,
            rotated_from_session_id: None,
            user_id,
            facility_id,
            session_version,
            permission_version_at_issue: permission_version,
            csrf_token_hash: Uuid::new_v4().to_string(),
            expires_at: until,
            session_started_at: now,
            idle_expires_at: until,
            absolute_expires_at: until,
            device_label: None,
        },
    )
    .await?;
    Ok(BusinessFactorActor {
        identity: WebAuthnActor {
            facility_id,
            user_id,
            session_id,
            session_version,
            permission_version,
            active_profile: DeploymentProfile::Hospital,
            valid_until: until,
            request_id: "synthetic-policy-test".into(),
        },
        resolved_network_policy_version: get_policy(db.pool(), facility_id).await?.version,
    })
}

#[tokio::test]
async fn only_one_competing_publication_succeeds_at_each_version() -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let pool = db.pool();
    let facility = db.facility_id();
    let user = db.owner_user_id();
    let proof = actor(&db).await?;
    for (version, require_care_team) in [(0, true), (1, false)] {
        let publish = || {
            set(
                pool,
                facility,
                require_care_team,
                version,
                user,
                None,
                proof.clone(),
            )
        };
        let (a, b) = tokio::join!(publish(), publish());
        match (a, b) {
            (Ok(saved), Err(conflict)) | (Err(conflict), Ok(saved)) => {
                assert!(conflict.is::<VersionConflict>());
                assert_eq!(saved.version, version + 1);
                assert_eq!(saved.require_care_team, require_care_team);
                assert_eq!(get(pool, facility).await?, saved);
            }
            _ => anyhow::bail!("Expected exactly one policy change at this version"),
        }
    }
    let events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE facility_id=$1 AND actor_user_id=$2
         AND event_type='admin.chronicle_access_policy.updated'",
    )
    .bind(facility)
    .bind(user)
    .fetch_one(pool)
    .await?;
    assert_eq!(events, 2);
    Ok(())
}

#[tokio::test]
async fn policy_is_bound_to_facility_and_current_network_proof() -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let facility = db.facility_id();
    let pool = db.pool();
    let user = db.owner_user_id();
    let other = Uuid::new_v4();
    sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) VALUES($1,'SECOND','Synthetic second facility','hospital')")
        .bind(other)
        .execute(pool)
        .await?;
    let initial = Policy {
        require_care_team: false,
        version: 0,
    };
    let mut proof = actor(&db).await?;
    let error = set(pool, other, true, 0, user, None, proof.clone())
        .await
        .unwrap_err();
    assert_eq!(
        error.downcast_ref::<FactorError>(),
        Some(&FactorError::AuthorizationExpired)
    );
    set(pool, facility, true, 0, user, None, proof.clone()).await?;
    assert_eq!(get(pool, other).await?, initial);
    proof.resolved_network_policy_version += 1;
    let stale = set(pool, facility, false, 1, user, None, proof)
        .await
        .unwrap_err();
    assert_eq!(
        stale.downcast_ref::<NetworkPublicationError>(),
        Some(&NetworkPublicationError::PolicyChanged)
    );
    let current = get(pool, facility).await?;
    assert_eq!(current.version, 1);
    assert!(current.require_care_team);
    Ok(())
}

#[tokio::test]
async fn missing_audit_prevents_relaxing_access() -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let proof = actor(&db).await?;
    set(
        db.pool(),
        db.facility_id(),
        true,
        0,
        db.owner_user_id(),
        None,
        proof.clone(),
    )
    .await?;
    // Reject new events only, preserving the successful opt-in audit above.
    sqlx::query("ALTER TABLE audit_events ADD CONSTRAINT reject_policy_audit CHECK (event_type <> 'admin.chronicle_access_policy.updated') NOT VALID")
        .execute(db.pool())
        .await?;
    let result = set(
        db.pool(),
        db.facility_id(),
        false,
        1,
        db.owner_user_id(),
        None,
        proof,
    )
    .await;
    assert!(result.is_err());
    let policy = get(db.pool(), db.facility_id()).await?;
    assert!(policy.require_care_team);
    assert_eq!(policy.version, 1);
    Ok(())
}
