//! Privileged configuration of explicit ward clinical organization allocations.
use super::*;
use crate::admin::{privileged, NewAuditEvent};
use crate::auth::assurance::BusinessFactorActor;
use hms_domain::deployment::PermissionCode;
use sqlx::types::Json;

#[derive(FromRow)]
struct AllocationRow {
    enabled: bool,
    version: i64,
    configured_by_user_id: Uuid,
    configured_at: DateTime<Utc>,
}
impl From<AllocationRow> for WardPrimaryTeamAllocationProvenance {
    fn from(row: AllocationRow) -> Self {
        Self {
            enabled: row.enabled,
            version: row.version,
            configured_by_user_id: row.configured_by_user_id,
            configured_at: row.configured_at,
        }
    }
}

#[derive(FromRow)]
struct ListRow {
    unit_id: Uuid,
    unit_name: String,
    unit_version: i64,
    eligible: bool,
    created_at: DateTime<Utc>,
    allocation: Option<Json<WardPrimaryTeamAllocationProvenance>>,
}

async fn ward(tx: &mut Tx<'_>, facility: Uuid, ward: Uuid, write: bool) -> anyhow::Result<bool> {
    let query = if write {
        "SELECT status='active' FROM wards WHERE facility_id=$1 AND id=$2 FOR UPDATE NOWAIT"
    } else {
        "SELECT status='active' FROM wards WHERE facility_id=$1 AND id=$2 FOR SHARE NOWAIT"
    };
    sqlx::query_scalar(query)
        .bind(facility)
        .bind(ward)
        .fetch_optional(&mut **tx)
        .await
        .map_err(lock_error)?
        .ok_or_else(|| MoveError::NotFound.into())
}

pub async fn list(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    ward_id: Uuid,
    search: Option<String>,
    cursor: Option<(DateTime<Utc>, Uuid)>,
    limit: i64,
) -> anyhow::Result<Vec<WardPrimaryTeamAllocation>> {
    if ward_id.is_nil()
        || search
            .as_ref()
            .is_some_and(|value| value.chars().count() > 80)
        || !(1..=101).contains(&limit)
    {
        return Err(MoveError::InvalidInput.into());
    }
    let (facility, user) = (actor.identity.facility_id, actor.identity.user_id);
    let mut tx = pool.begin().await?;
    let proof = privileged::begin_business(
        &mut tx,
        Some(&mut actor),
        facility,
        user,
        &[],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    let active = ward(&mut tx, facility, ward_id, false).await?;
    let search = search
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(|value| {
            format!(
                "%{}%",
                value
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            )
        });
    let rows: Vec<ListRow> = observe_db_query("ward.primary_team.allocations", sqlx::query_as(r#"
        SELECT u.id AS unit_id,u.name AS unit_name,u.version AS unit_version,u.created_at,
               ($3::boolean AND u.is_active AND u.unit_type IN ('department','clinic','service') AND length(btrim(u.name))>0) AS eligible,
               CASE WHEN a.ward_id IS NOT NULL THEN jsonb_build_object('enabled',a.is_active,
                 'version',a.version,'configured_by_user_id',a.configured_by_user_id,'configured_at',a.configured_at) END AS allocation
        FROM organization_units u LEFT JOIN ward_clinical_team_allocations a
          ON (a.facility_id,a.organization_unit_id)=(u.facility_id,u.id) AND a.ward_id=$2
        WHERE u.facility_id=$1 AND (a.ward_id IS NOT NULL OR (u.is_active AND u.unit_type IN ('department','clinic','service')))
          AND ($4::text IS NULL OR (u.name||' '||u.code) ILIKE $4 ESCAPE '\')
          AND ($5::timestamptz IS NULL OR (u.created_at,u.id)>($5,$6::uuid))
        ORDER BY u.created_at,u.id LIMIT $7
        "#).bind(facility).bind(ward_id).bind(active).bind(search)
        .bind(cursor.as_ref().map(|value| value.0)).bind(cursor.as_ref().map(|value| value.1)).bind(limit).fetch_all(&mut *tx)).await?;
    privileged::finish(&mut tx, proof).await?;
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|row| WardPrimaryTeamAllocation {
            team: AdmissionPrimaryTeam {
                unit_id: row.unit_id,
                unit_name: row.unit_name,
            },
            unit_version: row.unit_version,
            eligible: row.eligible,
            created_at: row.created_at,
            allocation: row.allocation.map(|Json(value)| value),
        })
        .collect())
}

#[derive(FromRow)]
struct Saved {
    actor_user_id: Uuid,
    ward_id: Uuid,
    payload_digest: Vec<u8>,
    receipt: Json<WardPrimaryTeamAllocationReceipt>,
}
async fn saved(tx: &mut Tx<'_>, facility: Uuid, key_hash: &[u8]) -> anyhow::Result<Option<Saved>> {
    Ok(sqlx::query_as("SELECT actor_user_id,ward_id,payload_digest,receipt FROM ward_clinical_team_allocation_commands WHERE facility_id=$1 AND request_key_hash=$2")
        .bind(facility).bind(key_hash).fetch_optional(&mut **tx).await?)
}

pub async fn configure(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    ward_id: Uuid,
    input: WardPrimaryTeamAllocationRequest,
) -> anyhow::Result<WardPrimaryTeamAllocationReceipt> {
    let safe_version = |value| (1..=9_007_199_254_740_991_i64).contains(&value);
    if ward_id.is_nil()
        || input.unit_id.is_nil()
        || input.client_request_id.is_nil()
        || !safe_version(input.expected_unit_version)
        || input
            .expected_allocation_version
            .is_some_and(|value| !safe_version(value))
    {
        return Err(MoveError::InvalidInput.into());
    }
    let (facility, user) = (actor.identity.facility_id, actor.identity.user_id);
    let key_hash = hash(input.client_request_id.as_bytes());
    let digest = hash(serde_json::to_vec(&input)?);
    let mut tx = pool.begin().await?;
    let proof = privileged::begin_business(
        &mut tx,
        Some(&mut actor),
        facility,
        user,
        &[],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    let gate = hash(
        [
            b"hms.ward.primary-team-allocation.v1".as_slice(),
            facility.as_bytes(),
            &key_hash,
        ]
        .concat(),
    );
    let reserved: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1)")
        .bind(i64::from_be_bytes(gate[..8].try_into()?))
        .fetch_one(&mut *tx)
        .await?;
    if !reserved {
        return Err(MoveError::Busy.into());
    }
    if let Some(saved) = saved(&mut tx, facility, &key_hash).await? {
        if saved.ward_id != ward_id || saved.actor_user_id != user || saved.payload_digest != digest
        {
            return Err(MoveError::RequestConflict.into());
        }
        privileged::finish(&mut tx, proof).await?;
        tx.commit().await?;
        return Ok(saved.receipt.0);
    }
    let ward_active = ward(&mut tx, facility, ward_id, true).await?;
    let unit: Option<(String, i64, bool)> = sqlx::query_as(
        "SELECT name,version,is_active AND unit_type IN ('department','clinic','service') AND length(btrim(name))>0
         FROM organization_units WHERE facility_id=$1 AND id=$2 FOR SHARE NOWAIT",
    ).bind(facility).bind(input.unit_id).fetch_optional(&mut *tx).await.map_err(lock_error)?;
    let (unit_name, version, eligible) = unit.ok_or(MoveError::NotFound)?;
    if version != input.expected_unit_version || (input.enabled && !(eligible && ward_active)) {
        return Err(MoveError::PrimaryTeamChanged.into());
    }
    let previous = sqlx::query_as::<_, AllocationRow>("SELECT is_active AS enabled,version,configured_by_user_id,configured_at
            FROM ward_clinical_team_allocations WHERE facility_id=$1 AND ward_id=$2 AND organization_unit_id=$3 FOR UPDATE NOWAIT")
        .bind(facility).bind(ward_id).bind(input.unit_id).fetch_optional(&mut *tx).await.map_err(lock_error)?
        .map(WardPrimaryTeamAllocationProvenance::from);
    if previous.as_ref().map(|row| row.version) != input.expected_allocation_version
        || (previous.is_none() && !input.enabled)
    {
        return Err(MoveError::PrimaryTeamChanged.into());
    }
    let allocation = if let Some(old) = previous.as_ref().filter(|old| old.enabled == input.enabled)
    {
        old.clone()
    } else {
        if previous
            .as_ref()
            .is_some_and(|old| !safe_version(old.version.saturating_add(1)))
        {
            return Err(MoveError::PrimaryTeamChanged.into());
        }
        if input.enabled {
            let count: i64 = sqlx::query_scalar("SELECT count(*) FROM ward_clinical_team_allocations WHERE facility_id=$1 AND ward_id=$2 AND is_active")
                .bind(facility).bind(ward_id).fetch_one(&mut *tx).await?;
            if count >= primary_team::MAX_CHOICES {
                return Err(MoveError::PrimaryTeamChanged.into());
            }
        }
        sqlx::query_as::<_, AllocationRow>("INSERT INTO ward_clinical_team_allocations(facility_id,ward_id,organization_unit_id,configured_by_user_id,is_active)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(facility_id,ward_id,organization_unit_id) DO UPDATE
            SET is_active=EXCLUDED.is_active,configured_by_user_id=EXCLUDED.configured_by_user_id
            RETURNING is_active AS enabled,version,configured_by_user_id,configured_at")
            .bind(facility).bind(ward_id).bind(input.unit_id).bind(user).bind(input.enabled).fetch_one(&mut *tx).await?.into()
    };
    let recorded_at = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let receipt = WardPrimaryTeamAllocationReceipt {
        ward_id,
        team: AdmissionPrimaryTeam {
            unit_id: input.unit_id,
            unit_name,
        },
        reviewed_input: input,
        previous,
        allocation,
        recorded_at,
        recorded_by_user_id: user,
    };
    sqlx::query("INSERT INTO ward_clinical_team_allocation_commands(facility_id,request_key_hash,ward_id,actor_user_id,organization_unit_id,payload_digest,receipt,recorded_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(facility).bind(&key_hash).bind(ward_id).bind(user).bind(receipt.team.unit_id).bind(digest).bind(Json(&receipt)).bind(recorded_at)
        .execute(&mut *tx).await?;
    crate::admin::insert_audit_event_tx(&mut tx, NewAuditEvent {
        facility_id: facility, actor_user_id: Some(user), request_id: Some(actor.identity.request_id),
        event_type: "ward.clinical_team_allocation.reviewed".into(), resource_type: "ward".into(), resource_id: Some(ward_id),
        metadata: serde_json::json!({ "unit_id":receipt.team.unit_id, "enabled":receipt.allocation.enabled, "version":receipt.allocation.version }),
    }).await?;
    privileged::finish(&mut tx, proof).await?;
    tx.commit().await?;
    Ok(receipt)
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    ward_id: Uuid,
    request: Uuid,
) -> anyhow::Result<WardPrimaryTeamAllocationReceipt> {
    if ward_id.is_nil() || request.is_nil() {
        return Err(MoveError::InvalidInput.into());
    }
    let (facility, user) = (actor.identity.facility_id, actor.identity.user_id);
    let mut tx = pool.begin().await?;
    let proof = privileged::begin_business(
        &mut tx,
        Some(&mut actor),
        facility,
        user,
        &[],
        PermissionCode::AdminAuthorityManage,
        false,
    )
    .await?;
    let saved = saved(&mut tx, facility, &hash(request.as_bytes()))
        .await?
        .filter(|saved| saved.ward_id == ward_id && saved.actor_user_id == user)
        .ok_or(MoveError::NotFound)?;
    privileged::finish(&mut tx, proof).await?;
    tx.commit().await?;
    Ok(saved.receipt.0)
}
