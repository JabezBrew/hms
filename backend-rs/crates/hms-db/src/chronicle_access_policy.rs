//! Facility policy for the relationship check on Chronicle reads.
//! Changes never alter a user's clinical permissions or visibility.
use crate::{
    admin::{insert_audit_event_tx, privileged, NewAuditEvent},
    auth::assurance::BusinessFactorActor,
    PgPool,
};
use hms_domain::deployment::PermissionCode;
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq, FromRow)]
pub struct Policy {
    pub require_care_team: bool,
    pub version: i64,
}

#[derive(Debug)]
pub struct VersionConflict;

impl std::fmt::Display for VersionConflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The Chronicle access policy has changed.")
    }
}

impl std::error::Error for VersionConflict {}

pub async fn get(pool: &PgPool, facility_id: Uuid) -> anyhow::Result<Policy> {
    Ok(sqlx::query_as(
        r#"SELECT COALESCE(p.require_care_team, false) AS require_care_team,
                  COALESCE(p.version, 0) AS version
           FROM facilities f
           LEFT JOIN chronicle_access_policies p ON p.facility_id = f.id
           WHERE f.id = $1 AND f.is_active"#,
    )
    .bind(facility_id)
    .fetch_one(pool)
    .await?)
}

pub async fn set(
    pool: &PgPool,
    facility_id: Uuid,
    require_care_team: bool,
    expected_version: i64,
    actor_user_id: Uuid,
    request_id: Option<String>,
    mut actor: BusinessFactorActor,
) -> anyhow::Result<Policy> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *tx)
        .await?;
    // Lock the facility before the actor and recheck the current network
    // policy, session, privilege and fresh confirmation through commit.
    let deadline = privileged::begin_business(
        &mut tx,
        Some(&mut actor),
        facility_id,
        actor_user_id,
        &[],
        PermissionCode::AdminAuthorityManage,
        true,
    )
    .await?;

    // An absent row may only be created from the implicit policy. A stale
    // update must never recreate a missing policy or overwrite a newer one.
    let policy: Policy = if expected_version == 0 {
        sqlx::query_as(
            r#"INSERT INTO chronicle_access_policies
                   (facility_id, require_care_team, updated_by_user_id, version)
               VALUES ($1, $2, $3, 1)
               ON CONFLICT (facility_id) DO NOTHING
               RETURNING require_care_team, version"#,
        )
        .bind(facility_id)
        .bind(require_care_team)
        .bind(actor_user_id)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        sqlx::query_as(
            r#"UPDATE chronicle_access_policies
               SET require_care_team = $2, updated_by_user_id = $3,
                   updated_at = clock_timestamp(), version = version + 1
               WHERE facility_id = $1 AND version = $4
               RETURNING require_care_team, version"#,
        )
        .bind(facility_id)
        .bind(require_care_team)
        .bind(actor_user_id)
        .bind(expected_version)
        .fetch_optional(&mut *tx)
        .await?
    }
    .ok_or(VersionConflict)?;

    insert_audit_event_tx(
        &mut tx,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(actor_user_id),
            request_id,
            event_type: "admin.chronicle_access_policy.updated".to_owned(),
            resource_type: "chronicle_access_policy".to_owned(),
            resource_id: Some(facility_id),
            metadata: json!({
                "previous_version": expected_version,
                "version": policy.version,
                "require_care_team": policy.require_care_team,
            }),
        },
    )
    .await?;
    privileged::finish(&mut tx, deadline).await?;
    tx.commit().await?;
    Ok(policy)
}
