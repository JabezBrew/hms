//! Governed scalar definitions. Ordinary current reads never acknowledge writes.
use super::*;
use hms_domain::laboratory_test_definitions::*;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::types::Json;

fn hash(value: impl AsRef<[u8]>) -> Vec<u8> {
    Sha256::digest(value).to_vec()
}
fn valid_id(id: Uuid) -> anyhow::Result<()> {
    if id.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    Ok(())
}
async fn state(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
) -> anyhow::Result<LaboratoryTestDefinition> {
    let value: Option<Json<LaboratoryTestDefinition>> =
        sqlx::query_scalar("SELECT laboratory_test_definition_state($1,$2)")
            .bind(facility)
            .bind(id)
            .fetch_one(&mut **tx)
            .await?;
    value
        .map(|Json(v)| v)
        .ok_or_else(|| LabCatalogError::NotFound.into())
}
/// Public repository interface normalizes even direct native callers.
pub async fn command(
    pool: &PgPool,
    actor: LabCatalogActor,
    input: LaboratoryTestDefinitionReviewedInput,
) -> anyhow::Result<LaboratoryTestDefinitionCommandReceipt> {
    command_inner(pool, actor, input)
        .await
        .map_err(repository_error)
}
async fn command_inner(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    input: LaboratoryTestDefinitionReviewedInput,
) -> anyhow::Result<LaboratoryTestDefinitionCommandReceipt> {
    let input = match input {
        LaboratoryTestDefinitionReviewedInput::Create { input } => {
            LaboratoryTestDefinitionReviewedInput::Create {
                input: input.normalize().map_err(|_| LabCatalogError::Invalid)?,
            }
        }
        LaboratoryTestDefinitionReviewedInput::Correct { subject_id, input } => {
            valid_id(subject_id)?;
            LaboratoryTestDefinitionReviewedInput::Correct {
                subject_id,
                input: input.normalize().map_err(|_| LabCatalogError::Invalid)?,
            }
        }
    };
    let digest = hash(serde_json::to_vec(&serde_json::to_value(&input)?)?);
    let key_hash = hash(input.key().as_bytes());
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    sqlx::query("SELECT laboratory_catalog_request_gate($1,$2)")
        .bind(actor.facility_id)
        .bind(input.key())
        .execute(&mut *tx)
        .await?;
    let old_family: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=$1 AND request_key_hash=$2) OR EXISTS(SELECT 1 FROM laboratory_panel_membership_commands WHERE facility_id=$1 AND request_key_hash=$2) OR EXISTS(SELECT 1 FROM laboratory_catalog_configuration_commands WHERE facility_id=$1 AND request_key_hash=$2) OR EXISTS(SELECT 1 FROM laboratory_catalog_value_commands WHERE facility_id=$1 AND request_key_hash=$2)")
        .bind(actor.facility_id).bind(&key_hash).fetch_one(&mut *tx).await?;
    if old_family {
        return Err(LabCatalogError::RequestConflict.into());
    }
    let saved: Option<(Uuid,Vec<u8>,Json<LaboratoryTestDefinitionCommandReceipt>)> = sqlx::query_as(
        "SELECT actor_user_id,payload_digest,receipt FROM laboratory_test_definition_commands WHERE facility_id=$1 AND request_key_hash=$2")
        .bind(actor.facility_id).bind(&key_hash).fetch_optional(&mut *tx).await?;
    if let Some((user, old_digest, Json(receipt))) = saved {
        if user != actor.user_id || old_digest != digest {
            return Err(LabCatalogError::RequestConflict.into());
        }
        prescription_courses::check_authorization(&mut tx, &proof)
            .await
            .map_err(authority_error)?;
        tx.commit().await?;
        return Ok(receipt);
    }
    let before;
    let id;
    let changed;
    let now: DateTime<Utc>;
    match &input {
        LaboratoryTestDefinitionReviewedInput::Create { input } => {
            id = Uuid::new_v4();
            before = None;
            changed = true;
            sqlx::query("SELECT laboratory_catalog_identity_gate('test',$1)")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("SELECT laboratory_catalog_code_gate('test',$1,$2)")
                .bind(actor.facility_id)
                .bind(&input.code)
                .execute(&mut *tx)
                .await?;
            let occupied: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_tests WHERE facility_id=$1 AND laboratory_test_code_key(code) COLLATE \"C\"=$2 COLLATE \"C\")")
                .bind(actor.facility_id).bind(&input.code).fetch_one(&mut *tx).await?;
            if occupied {
                return Err(LabCatalogError::CodeConflict.into());
            }
            now = sqlx::query_scalar("SELECT clock_timestamp()")
                .fetch_one(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,category,specimen_type,result_unit,is_active,is_system_default,is_facility_modified,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false,false,$9,$9)")
                .bind(id).bind(actor.facility_id).bind(&input.code).bind(&input.name).bind(&input.category)
                .bind(&input.specimen_type).bind(&input.result_unit).bind(input.is_active).bind(now).execute(&mut *tx).await?;
        }
        LaboratoryTestDefinitionReviewedInput::Correct { subject_id, input } => {
            id = *subject_id;
            let locked: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM lab_tests WHERE facility_id=$1 AND id=$2 FOR UPDATE NOWAIT",
            )
            .bind(actor.facility_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
            locked.ok_or(LabCatalogError::NotFound)?;
            let old = state(&mut tx, actor.facility_id, id).await?;
            let old_version = parse_version(&old.version).map_err(|_| LabCatalogError::Invalid)?;
            if old.version != input.expected_version {
                return Err(LabCatalogError::VersionConflict.into());
            }
            let mut after = old.clone();
            if let Some(v) = &input.changes.name {
                after.name = v.clone();
            }
            if let Some(v) = &input.changes.category {
                after.category = v.clone();
            }
            if let Some(v) = &input.changes.specimen_type {
                after.specimen_type = v.clone();
            }
            if let Some(v) = &input.changes.result_unit {
                after.result_unit = v.clone();
            }
            changed = after != old;
            now = sqlx::query_scalar("SELECT clock_timestamp()")
                .fetch_one(&mut *tx)
                .await?;
            if changed {
                old_version
                    .checked_add(1)
                    .ok_or(LabCatalogError::VersionExhausted)?;
                let result=sqlx::query("UPDATE lab_tests SET name=$3,category=$4,specimen_type=$5,result_unit=$6,is_facility_modified=is_facility_modified OR is_system_default,version=version+1,updated_at=$7,catalog_changed_at=$7,catalog_changed_by_user_id=NULL WHERE facility_id=$1 AND id=$2 AND version=$8")
                    .bind(actor.facility_id).bind(id).bind(after.name).bind(after.category).bind(after.specimen_type).bind(after.result_unit).bind(now).bind(old_version).execute(&mut *tx).await?;
                if result.rows_affected() != 1 {
                    return Err(LabCatalogError::VersionConflict.into());
                }
            } else {
                sqlx::query("SELECT laboratory_catalog_refresh_document($1,'test',$2)")
                    .bind(actor.facility_id)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            before = Some(old);
        }
    }
    let after = state(&mut tx, actor.facility_id, id).await?;
    let command_id = Uuid::new_v4();
    let revision = LaboratoryTestDefinitionRevision {
        id: Uuid::new_v4(),
        command_id,
        subject_id: id,
        action: input.action(),
        before,
        after,
        recorded_at: now,
        recorded_by_user_id: actor.user_id,
        changed,
    };
    let receipt = LaboratoryTestDefinitionCommandReceipt {
        command_id,
        client_request_id: input.key(),
        input_digest: digest.iter().map(|b| format!("{b:02x}")).collect(),
        reviewed_input: input,
        revision,
    };
    let r = &receipt.revision;
    let before_version = r
        .before
        .as_ref()
        .map(|v| parse_version(&v.version))
        .transpose()
        .map_err(|_| LabCatalogError::Invalid)?;
    let after_version = parse_version(&r.after.version).map_err(|_| LabCatalogError::Invalid)?;
    let action = match r.action {
        LaboratoryTestDefinitionAction::Create => "create",
        LaboratoryTestDefinitionAction::Correct => "correct",
    };
    sqlx::query("INSERT INTO laboratory_test_definition_revisions(id,command_id,facility_id,subject_id,actor_user_id,action,before_version,after_version,changed,revision,recorded_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)")
        .bind(r.id).bind(command_id).bind(actor.facility_id).bind(id).bind(actor.user_id).bind(action).bind(before_version).bind(after_version).bind(changed).bind(Json(r)).bind(now).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO laboratory_test_definition_commands(id,facility_id,subject_id,actor_user_id,request_key_hash,payload_digest,revision_id,receipt,recorded_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(command_id).bind(actor.facility_id).bind(id).bind(actor.user_id).bind(&key_hash).bind(digest).bind(r.id).bind(Json(&receipt)).bind(now).execute(&mut *tx).await?;
    crate::admin::insert_audit_event_tx(&mut tx,crate::admin::NewAuditEvent {
        facility_id:actor.facility_id,actor_user_id:Some(actor.user_id),request_id:Some(actor.request_id),
        event_type:format!("laboratory.catalog.{action}_test_definition"),resource_type:"laboratory_catalog".into(),resource_id:Some(id),
        metadata:json!({"command_id":command_id,"revision_id":r.id,"version":r.after.version,"changed":changed}),
    }).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(receipt)
}

pub async fn current(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    id: Uuid,
) -> anyhow::Result<LaboratoryTestDefinition> {
    valid_id(id)?;
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let _: Uuid = sqlx::query_scalar(
        "SELECT id FROM lab_tests WHERE facility_id=$1 AND id=$2 FOR SHARE NOWAIT",
    )
    .bind(actor.facility_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(LabCatalogError::NotFound)?;
    let result = state(&mut tx, actor.facility_id, id).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(result)
}
pub async fn receipt(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    key: Uuid,
) -> anyhow::Result<Option<LaboratoryTestDefinitionCommandReceipt>> {
    valid_id(key)?;
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    let value: Option<Json<LaboratoryTestDefinitionCommandReceipt>>=sqlx::query_scalar("SELECT receipt FROM laboratory_test_definition_commands WHERE facility_id=$1 AND actor_user_id=$2 AND request_key_hash=$3")
        .bind(actor.facility_id).bind(actor.user_id).bind(hash(key.as_bytes())).fetch_optional(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(value.map(|Json(v)| v))
}
pub async fn revision(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    id: Uuid,
    revision_id: Uuid,
) -> anyhow::Result<Option<LaboratoryTestDefinitionRevision>> {
    valid_id(id)?;
    valid_id(revision_id)?;
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let value: Option<Json<LaboratoryTestDefinitionRevision>>=sqlx::query_scalar("SELECT revision FROM laboratory_test_definition_revisions WHERE facility_id=$1 AND subject_id=$2 AND id=$3")
        .bind(actor.facility_id).bind(id).bind(revision_id).fetch_optional(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(value.map(|Json(v)| v))
}
pub async fn history(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    id: Uuid,
    cursor: Option<LabCursor>,
    limit: i64,
) -> anyhow::Result<Vec<LaboratoryTestDefinitionHistoryItem>> {
    valid_id(id)?;
    if !(1..=101).contains(&limit) {
        return Err(LabCatalogError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_tests WHERE facility_id=$1 AND id=$2)")
            .bind(actor.facility_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if !exists {
        return Err(LabCatalogError::NotFound.into());
    }
    let mut q=QueryBuilder::<Postgres>::new("SELECT jsonb_build_object('id',id,'command_id',command_id,'action',action,'recorded_at',recorded_at,'recorded_by_user_id',actor_user_id,'before_version',before_version::text,'after_version',after_version::text,'changed',changed) FROM laboratory_test_definition_revisions WHERE facility_id=");
    q.push_bind(actor.facility_id)
        .push(" AND subject_id=")
        .push_bind(id);
    if let Some(c) = cursor {
        q.push(" AND(recorded_at,id)<(")
            .push_bind(c.occurred_at)
            .push(",")
            .push_bind(c.id)
            .push(")");
    }
    q.push(" ORDER BY recorded_at DESC,id DESC LIMIT ")
        .push_bind(limit);
    let values: Vec<Json<LaboratoryTestDefinitionHistoryItem>> =
        q.build_query_scalar().fetch_all(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(values.into_iter().map(|Json(v)| v).collect())
}
