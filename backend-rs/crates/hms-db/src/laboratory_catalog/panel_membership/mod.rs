//! Current panel review and atomic, original-actor membership corrections.
use super::*;
use hms_domain::laboratory_panel_membership::*;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::types::Json;

mod source;
use source::{counter, sorted_ids};

const MAX_PREVIEW_BYTES: usize = 1024 * 1024 - 128;
const MAX_RECEIPT_BYTES: usize = 2 * 1024 * 1024 - 128;

fn serialized_size(value: &impl Serialize) -> anyhow::Result<usize> {
    Ok(serde_json::to_vec(value)?.len())
}

fn digest(domain: &str, value: &impl Serialize) -> anyhow::Result<String> {
    let mut digest = Sha256::new();
    digest.update(domain.as_bytes());
    digest.update([0]);
    digest.update(serde_json::to_vec(value)?);
    Ok(format!("{:x}", digest.finalize()))
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_id(id: Uuid) -> anyhow::Result<()> {
    if id.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    Ok(())
}

fn normalized(
    mut input: CorrectLaboratoryPanelMembershipRequest,
) -> anyhow::Result<CorrectLaboratoryPanelMembershipRequest> {
    valid_id(input.client_request_id)?;
    counter(&input.expected_panel_version, 1)?;
    counter(&input.expected_membership_generation, 0)?;
    sorted_ids(&mut input.baseline_test_ids)?;
    sorted_ids(&mut input.desired_test_ids)?;
    input.reason = input.reason.trim().to_owned();
    if !valid_digest(&input.review_digest)
        || input.member_fences.len() > MAX_PANEL_MEMBERS * 2
        || input.reason.is_empty()
        || input.reason.len() > 4000
        || input.reason.chars().count() > 1000
        || input.reason.chars().any(char::is_control)
    {
        return Err(LabCatalogError::Invalid.into());
    }
    input.member_fences.sort_unstable_by_key(|fence| fence.id);
    let mut union = input.baseline_test_ids.clone();
    union.extend_from_slice(&input.desired_test_ids);
    union.sort_unstable();
    union.dedup();
    if !input.member_fences.iter().map(|fence| fence.id).eq(union) {
        return Err(LabCatalogError::Invalid.into());
    }
    for fence in &input.member_fences {
        counter(&fence.version, 1)?;
        if !valid_digest(&fence.facts_digest) {
            return Err(LabCatalogError::Invalid.into());
        }
    }
    Ok(input)
}

pub async fn preview(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    panel: Uuid,
    input: LaboratoryPanelMembershipPreviewRequest,
) -> anyhow::Result<LaboratoryPanelMembershipPreview> {
    valid_id(panel)?;
    let proposed = match input {
        LaboratoryPanelMembershipPreviewRequest::Current => None,
        LaboratoryPanelMembershipPreviewRequest::Proposed {
            expected_panel_version,
            expected_membership_generation,
            mut desired_test_ids,
        } => {
            sorted_ids(&mut desired_test_ids)?;
            Some((
                counter(&expected_panel_version, 1)?,
                counter(&expected_membership_generation, 0)?,
                desired_test_ids,
            ))
        }
    };
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let observed = source::observe(&mut tx, actor.facility_id, panel, proposed, false)
        .await
        .map_err(repository_error)?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(observed.preview)
}

pub async fn command(
    pool: &PgPool,
    actor: LabCatalogActor,
    panel: Uuid,
    input: CorrectLaboratoryPanelMembershipRequest,
) -> anyhow::Result<LaboratoryPanelMembershipCommandReceipt> {
    command_inner(pool, actor, panel, input)
        .await
        .map_err(repository_error)
}

async fn command_inner(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    panel: Uuid,
    input: CorrectLaboratoryPanelMembershipRequest,
) -> anyhow::Result<LaboratoryPanelMembershipCommandReceipt> {
    valid_id(panel)?;
    let input = normalized(input)?;
    let payload_digest = Sha256::digest(serde_json::to_vec(
        &json!({"panel_id": panel, "input": &input}),
    )?);
    let input_digest = format!("{payload_digest:x}");
    let key_hash = Sha256::digest(input.client_request_id.as_bytes());

    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    sqlx::query("SELECT laboratory_catalog_request_gate($1,$2)")
        .bind(actor.facility_id)
        .bind(input.client_request_id)
        .execute(&mut *tx)
        .await?;
    let reserved: bool = sqlx::query_scalar(r#"
        SELECT EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=$1 AND request_key_hash=$2)
            OR EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=$1 AND request_key_hash=$2) OR EXISTS(SELECT 1 FROM laboratory_catalog_configuration_commands WHERE facility_id=$1 AND request_key_hash=$2) OR EXISTS(SELECT 1 FROM laboratory_catalog_value_commands WHERE facility_id=$1 AND request_key_hash=$2)
        "#)
        .bind(actor.facility_id)
        .bind(key_hash.as_slice())
        .fetch_one(&mut *tx)
        .await?;
    if reserved {
        return Err(LabCatalogError::RequestConflict.into());
    }
    let saved: Option<Option<Json<LaboratoryPanelMembershipCommandReceipt>>> =
        sqlx::query_scalar(
            "SELECT CASE WHEN actor_user_id=$3 AND payload_digest=$4 THEN receipt END \
             FROM laboratory_panel_membership_commands WHERE facility_id=$1 AND request_key_hash=$2",
        )
        .bind(actor.facility_id)
        .bind(key_hash.as_slice())
        .bind(actor.user_id)
        .bind(payload_digest.as_slice())
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(saved) = saved {
        let Json(receipt) = saved.ok_or(LabCatalogError::RequestConflict)?;
        prescription_courses::check_authorization(&mut tx, &proof)
            .await
            .map_err(authority_error)?;
        tx.commit().await?;
        return Ok(receipt);
    }

    let proposal = Some((
        counter(&input.expected_panel_version, 1)?,
        counter(&input.expected_membership_generation, 0)?,
        input.desired_test_ids.clone(),
    ));
    let change = source::observe(&mut tx, actor.facility_id, panel, proposal, true).await?;
    let reviewed = &change.preview;
    if reviewed.members.len() != input.member_fences.len()
        || !reviewed
            .members
            .iter()
            .zip(&input.member_fences)
            .all(|(member, fence)| {
                member.facts.id == fence.id
                    && member.facts.version == fence.version
                    && member.facts_digest == fence.facts_digest
            })
        || reviewed.baseline_test_ids != input.baseline_test_ids
        || reviewed.review_digest != input.review_digest
    {
        return Err(LabCatalogError::VersionConflict.into());
    }
    let resulting_panel = apply_edges(&mut tx, actor.facility_id, &change).await?;
    let id = Uuid::new_v4();
    let recorded_at = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let receipt = LaboratoryPanelMembershipCommandReceipt {
        client_request_id: input.client_request_id,
        input_digest,
        reviewed_input: input,
        revision: LaboratoryPanelMembershipRevision {
            id,
            changed: change.preview.panel != resulting_panel,
            reviewed: change.preview,
            resulting_panel,
            recorded_at,
            recorded_by_user_id: actor.user_id,
        },
    };
    if serialized_size(&receipt)? > MAX_RECEIPT_BYTES {
        return Err(LabCatalogError::OrderUnavailable.into());
    }
    let revision = &receipt.revision;
    let added = revision.reviewed.added_test_ids.len() as i32;
    let removed = revision.reviewed.removed_test_ids.len() as i32;
    let after_version = counter(&revision.resulting_panel.version, 1)?;
    sqlx::query(
        r#"
        INSERT INTO laboratory_panel_membership_commands(
          id,facility_id,panel_id,actor_user_id,request_key_hash,payload_digest,
          before_version,after_version,added_count,removed_count,recorded_at,receipt
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        "#,
    )
    .bind(id)
    .bind(actor.facility_id)
    .bind(panel)
    .bind(actor.user_id)
    .bind(key_hash.as_slice())
    .bind(payload_digest.as_slice())
    .bind(change.before_version)
    .bind(after_version)
    .bind(added)
    .bind(removed)
    .bind(recorded_at)
    .bind(Json(&receipt))
    .execute(&mut *tx)
    .await?;
    sqlx::query(r#"
        INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,request_id,metadata)
        VALUES(gen_random_uuid(),$1,$2,'laboratory.catalog.panel_membership','laboratory_catalog',$3,$4,$5)
        "#)
        .bind(actor.facility_id).bind(actor.user_id).bind(panel).bind(&actor.request_id)
        .bind(json!({"command_id": id, "changed": revision.changed, "added_count": added, "removed_count": removed}))
        .execute(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(receipt)
}

async fn apply_edges(
    tx: &mut Tx<'_>,
    facility: Uuid,
    change: &source::MembershipChange,
) -> anyhow::Result<LaboratoryPanelMembershipPanel> {
    let observed = &change.preview;
    let panel = observed.panel.id;
    let removed = &observed.removed_test_ids;
    let added = &observed.added_test_ids;
    let count = (removed.len() + added.len()) as i64;
    if count == 0 {
        return Ok(observed.panel.clone());
    }
    let mark_modified = observed.panel.is_system_default && !observed.panel.is_facility_modified;
    let expected_generation = change
        .before_generation
        .checked_add(count)
        .ok_or(LabCatalogError::VersionExhausted)?;
    let expected_version = change
        .before_version
        .checked_add(count + if mark_modified { 1 } else { 0 })
        .ok_or(LabCatalogError::VersionExhausted)?;
    let deleted = sqlx::query("DELETE FROM lab_panel_tests WHERE panel_id=$1 AND test_id=ANY($2)")
        .bind(panel)
        .bind(removed)
        .execute(&mut **tx)
        .await?;
    let inserted = sqlx::query("INSERT INTO lab_panel_tests(panel_id,test_id) SELECT $1,id FROM unnest($2::uuid[]) s(id) ORDER BY id")
        .bind(panel).bind(added).execute(&mut **tx).await?;
    if deleted.rows_affected() != removed.len() as u64
        || inserted.rows_affected() != added.len() as u64
    {
        return Err(LabCatalogError::VersionConflict.into());
    }
    if mark_modified {
        sqlx::query(r#"
            WITH point AS MATERIALIZED (SELECT clock_timestamp() AS value)
            UPDATE lab_panels SET is_facility_modified=true,version=version+1,
                updated_at=point.value,catalog_changed_at=point.value,catalog_changed_by_user_id=NULL
            FROM point WHERE facility_id=$1 AND id=$2
            "#)
            .bind(facility).bind(panel).execute(&mut **tx).await?;
    }
    let final_panel = source::panel(tx, facility, panel, true).await?;
    if final_panel.version != expected_version
        || final_panel.membership_generation != expected_generation
        || source::edges(tx, panel, true).await? != observed.desired_test_ids
    {
        return Err(LabCatalogError::VersionConflict.into());
    }
    Ok(final_panel.into_panel())
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    key: Uuid,
) -> anyhow::Result<Option<LaboratoryPanelMembershipCommandReceipt>> {
    valid_id(key)?;
    let key_hash = Sha256::digest(key.as_bytes());
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    let saved: Option<Json<LaboratoryPanelMembershipCommandReceipt>> = sqlx::query_scalar(
        "SELECT receipt FROM laboratory_panel_membership_commands WHERE facility_id=$1 AND request_key_hash=$2 AND actor_user_id=$3",
    ).bind(actor.facility_id).bind(key_hash.as_slice()).bind(actor.user_id)
        .fetch_optional(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(saved.map(|Json(value)| value))
}

pub async fn revision(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    panel: Uuid,
    revision: Uuid,
) -> anyhow::Result<Option<LaboratoryPanelMembershipRevision>> {
    valid_id(panel)?;
    valid_id(revision)?;
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let saved: Option<Json<LaboratoryPanelMembershipRevision>> = sqlx::query_scalar(
        "SELECT receipt->'revision' FROM laboratory_panel_membership_commands WHERE facility_id=$1 AND panel_id=$2 AND id=$3",
    ).bind(actor.facility_id).bind(panel).bind(revision).fetch_optional(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(saved.map(|Json(value)| value))
}

pub async fn history(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    panel: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
) -> anyhow::Result<Vec<LaboratoryPanelMembershipHistoryItem>> {
    valid_id(panel)?;
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let row =
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM lab_panels WHERE facility_id=$1 AND id=$2")
            .bind(actor.facility_id)
            .bind(panel)
            .fetch_optional(&mut *tx)
            .await?;
    row.ok_or(LabCatalogError::NotFound)?;
    let (time, id) = cursor
        .map(|cursor| (Some(cursor.occurred_at), Some(cursor.id)))
        .unwrap_or_default();
    let saved: Vec<(Uuid, DateTime<Utc>, i64, i64, i32, i32)> = sqlx::query_as(
        r#"SELECT id,recorded_at,before_version,after_version,added_count,removed_count FROM laboratory_panel_membership_commands
           WHERE facility_id=$1 AND panel_id=$2 AND ($3::timestamptz IS NULL OR (recorded_at,id)<($3,$4))
           ORDER BY recorded_at DESC,id DESC LIMIT $5"#,
    ).bind(actor.facility_id).bind(panel).bind(time).bind(id).bind(limit.clamp(1, 101))
        .fetch_all(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(saved
        .into_iter()
        .map(
            |(id, recorded_at, before, after, added_count, removed_count)| {
                LaboratoryPanelMembershipHistoryItem {
                    id,
                    recorded_at,
                    before_version: before.to_string(),
                    after_version: after.to_string(),
                    added_count,
                    removed_count,
                    changed: before != after,
                }
            },
        )
        .collect())
}
