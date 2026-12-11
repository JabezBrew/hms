//! Governed facility catalogue display values and immutable original commands.
use super::*;
use hms_domain::laboratory_catalog_values::*;
use hms_domain::laboratory_test_definitions::parse_version;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::types::Json;

async fn source(
    tx: &mut Tx<'_>,
    facility: Uuid,
    kind: LabCatalogKind,
    id: Uuid,
) -> anyhow::Result<LaboratoryCatalogValuesState> {
    let state: Option<Json<LaboratoryCatalogValuesState>> =
        sqlx::query_scalar("SELECT laboratory_catalog_values_state($1,$2,$3)")
            .bind(facility)
            .bind(id)
            .bind(kind_text(kind))
            .fetch_one(&mut **tx)
            .await?;
    state
        .map(|Json(value)| value)
        .ok_or_else(|| LabCatalogError::NotFound.into())
}

async fn lock_source(
    tx: &mut Tx<'_>,
    facility: Uuid,
    kind: LabCatalogKind,
    id: Uuid,
    write: bool,
) -> anyhow::Result<LaboratoryCatalogValuesState> {
    if id.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    if kind == LabCatalogKind::Panel {
        sqlx::query("SELECT laboratory_catalog_panel_gates($1,$2)")
            .bind([id].as_slice())
            .bind(!write)
            .execute(&mut **tx)
            .await?;
    }
    let lock = if write { "UPDATE" } else { "SHARE" };
    let kept: Option<Uuid> = sqlx::query_scalar(&format!(
        "SELECT id FROM {} WHERE id=$1 AND facility_id=$2 FOR {lock} NOWAIT",
        table(kind),
    ))
    .bind(id)
    .bind(facility)
    .fetch_optional(&mut **tx)
    .await?;
    kept.ok_or(LabCatalogError::NotFound)?;
    source(tx, facility, kind, id).await
}

pub async fn current(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    kind: LabCatalogKind,
    id: Uuid,
) -> anyhow::Result<LaboratoryCatalogValuesState> {
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let value = lock_source(&mut tx, actor.facility_id, kind, id, false)
        .await
        .map_err(repository_error)?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(value)
}

pub async fn command(
    pool: &PgPool,
    actor: LabCatalogActor,
    kind: LabCatalogKind,
    id: Uuid,
    input: CorrectLaboratoryCatalogValuesRequest,
) -> anyhow::Result<LaboratoryCatalogValuesReceipt> {
    command_inner(pool, actor, kind, id, input)
        .await
        .map_err(repository_error)
}

async fn command_inner(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    kind: LabCatalogKind,
    id: Uuid,
    input: CorrectLaboratoryCatalogValuesRequest,
) -> anyhow::Result<LaboratoryCatalogValuesReceipt> {
    if id.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    let input = input
        .normalize(kind)
        .map_err(|_| LabCatalogError::Invalid)?;
    let key = input.client_request_id;
    let hash = Sha256::digest(key.as_bytes());
    let digest = Sha256::digest(serde_json::to_vec(&json!({
        "kind": kind, "subject_id": id, "input": &input,
    }))?);
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    sqlx::query("SELECT laboratory_catalog_request_gate($1,$2)")
        .bind(actor.facility_id)
        .bind(key)
        .execute(&mut *tx)
        .await?;
    let reserved: bool = sqlx::query_scalar(r#"
        SELECT EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=$1 AND request_key_hash=$2)
            OR EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=$1 AND request_key_hash=$2)
            OR EXISTS(SELECT 1 FROM laboratory_panel_membership_commands WHERE facility_id=$1 AND request_key_hash=$2)
            OR EXISTS(SELECT 1 FROM laboratory_catalog_configuration_commands WHERE facility_id=$1 AND request_key_hash=$2)
    "#).bind(actor.facility_id).bind(hash.as_slice()).fetch_one(&mut *tx).await?;
    if reserved {
        return Err(LabCatalogError::RequestConflict.into());
    }
    let saved: Option<Option<Json<LaboratoryCatalogValuesReceipt>>> = sqlx::query_scalar(
        "SELECT CASE WHEN actor_user_id=$3 AND payload_digest=$4 THEN receipt END
         FROM laboratory_catalog_value_commands WHERE facility_id=$1 AND request_key_hash=$2",
    )
    .bind(actor.facility_id)
    .bind(hash.as_slice())
    .bind(actor.user_id)
    .bind(digest.as_slice())
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(saved) = saved {
        let Json(value) = saved.ok_or(LabCatalogError::RequestConflict)?;
        prescription_courses::check_authorization(&mut tx, &proof)
            .await
            .map_err(authority_error)?;
        tx.commit().await?;
        return Ok(value);
    }

    let before = lock_source(&mut tx, actor.facility_id, kind, id, true).await?;
    if before.version != input.expected_version {
        return Err(LabCatalogError::VersionConflict.into());
    }
    let changed = before.values != input.values;
    if changed {
        parse_version(&before.version)
            .map_err(|_| LabCatalogError::Invalid)?
            .checked_add(1)
            .ok_or(LabCatalogError::VersionExhausted)?;
        let material =
            (input.values != LaboratoryCatalogValues::default()).then_some(Json(&input.values));
        let written = sqlx::query(&format!(
            r#"
            WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at)
            UPDATE {} SET authored_catalog_values=$3,version=version+1,
                updated_at=point.at,catalog_changed_at=point.at,catalog_changed_by_user_id=NULL,
                is_facility_modified=is_facility_modified OR is_system_default
            FROM point WHERE facility_id=$1 AND id=$2
        "#,
            table(kind)
        ))
        .bind(actor.facility_id)
        .bind(id)
        .bind(material)
        .execute(&mut *tx)
        .await?;
        if written.rows_affected() != 1 {
            return Err(LabCatalogError::VersionConflict.into());
        }
    }
    let after = source(&mut tx, actor.facility_id, kind, id).await?;
    let recorded_at = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let receipt = LaboratoryCatalogValuesReceipt {
        id: Uuid::new_v4(),
        client_request_id: key,
        input_digest: format!("{digest:x}"),
        reviewed_input: input,
        before,
        after,
        changed,
        recorded_at,
        recorded_by_user_id: actor.user_id,
    };
    let (test, panel) = match kind {
        LabCatalogKind::Test => (Some(id), None),
        LabCatalogKind::Panel => (None, Some(id)),
    };
    sqlx::query(r#"
        INSERT INTO laboratory_catalog_value_commands
          (id,facility_id,actor_user_id,test_id,panel_id,request_key_hash,payload_digest,receipt,recorded_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
    "#).bind(receipt.id).bind(actor.facility_id).bind(actor.user_id).bind(test).bind(panel)
        .bind(hash.as_slice()).bind(digest.as_slice()).bind(Json(&receipt)).bind(recorded_at).execute(&mut *tx).await?;
    sqlx::query(r#"
        INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,request_id,metadata)
        VALUES(gen_random_uuid(),$1,$2,'laboratory.catalog.values','laboratory_catalog',$3,$4,$5)
    "#).bind(actor.facility_id).bind(actor.user_id).bind(id).bind(&actor.request_id)
        .bind(json!({"command_id":receipt.id,"changed":changed})).execute(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(receipt)
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    key: Uuid,
) -> anyhow::Result<Option<LaboratoryCatalogValuesReceipt>> {
    if key.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    let hash = Sha256::digest(key.as_bytes());
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    let value: Option<Json<LaboratoryCatalogValuesReceipt>> = sqlx::query_scalar(
        "SELECT receipt FROM laboratory_catalog_value_commands WHERE facility_id=$1 AND request_key_hash=$2 AND actor_user_id=$3",
    ).bind(actor.facility_id).bind(hash.as_slice()).bind(actor.user_id).fetch_optional(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(value.map(|Json(value)| value))
}
