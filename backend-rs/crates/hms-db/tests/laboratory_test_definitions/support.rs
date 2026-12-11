//! Adapted ordinary no-patient real-session fixture; tests are unrun.
use chrono::{Duration, Utc};
use hms_db::{laboratory_catalog::LabCatalogActor, test_support::TestDb};
use hms_domain::deployment::DeploymentProfile;
use uuid::Uuid;

pub struct F {
    pub db: TestDb,
    pub actor: LabCatalogActor,
    pub test: Uuid,
    pub patient: Uuid,
}
impl F {
    pub async fn new() -> Self {
        let db = TestDb::hospital().await.unwrap();
        let pool = db.pool();
        let user = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
        // A real ordinary no-patient manager: no demographic/order/Chronicle grants.
        sqlx::query("UPDATE users SET password_change_required=false WHERE id=$1")
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM user_permissions WHERE user_id=$1")
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM user_patient_visibility WHERE user_id=$1")
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO user_permissions(user_id,permission_code) VALUES($1,'laboratory.catalog.manage')").bind(user).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO user_features(user_id,feature_key) VALUES($1,'laboratory') ON CONFLICT DO NOTHING").bind(user).execute(pool).await.unwrap();
        let (sv, pv): (i64, i64) =
            sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
                .bind(user)
                .fetch_one(pool)
                .await
                .unwrap();
        let now = sqlx::query_scalar::<_, chrono::DateTime<Utc>>("SELECT clock_timestamp()")
            .fetch_one(pool)
            .await
            .unwrap();
        let session = Uuid::new_v4();
        hms_db::auth::insert_refresh_session(
            pool,
            &hms_db::auth::NewRefreshSession {
                token_hash: session.to_string(),
                session_id: session,
                session_family_id: session,
                rotated_from_session_id: None,
                user_id: user,
                facility_id: db.facility_id(),
                session_version: sv,
                permission_version_at_issue: pv,
                csrf_token_hash: "synthetic-lab33".into(),
                expires_at: now + Duration::hours(1),
                session_started_at: now,
                idle_expires_at: now + Duration::hours(1),
                absolute_expires_at: now + Duration::hours(1),
                device_label: None,
            },
        )
        .await
        .unwrap();
        let verified = sqlx::query_scalar::<_, chrono::DateTime<Utc>>(
            "SELECT password_verified_at FROM refresh_sessions WHERE session_id=$1",
        )
        .bind(session)
        .fetch_one(pool)
        .await
        .unwrap();
        let actor = LabCatalogActor {
            facility_id: db.facility_id(),
            user_id: user,
            request_id: "synthetic-lab33".into(),
            authorization: hms_db::clinical::prescription_courses::PrescriptionAuthorization {
                ordinary_reauth_required: true,
                original_password_verified_at: Some(verified),
                session_id: session,
                session_version: sv,
                permission_version: pv,
                active_profile: DeploymentProfile::Hospital,
                valid_until: verified + Duration::minutes(15),
                resolved_network_policy_version: Some(
                    hms_db::network::get_policy(pool, db.facility_id())
                        .await
                        .unwrap()
                        .version,
                ),
            },
        };
        let test = Uuid::new_v4();
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,result_unit) VALUES($1,$2,'LAB33_LITERAL_%','Synthetic source','blood','synthetic-unit')").bind(test).bind(db.facility_id()).execute(pool).await.unwrap();
        let patient =
            sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 ORDER BY id LIMIT 1")
                .bind(db.facility_id())
                .fetch_one(pool)
                .await
                .unwrap();
        Self {
            db,
            actor,
            test,
            patient,
        }
    }
}
