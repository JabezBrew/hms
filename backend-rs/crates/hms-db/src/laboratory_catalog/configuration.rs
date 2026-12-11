//! Governed panel identity/name and test turnaround configuration.
use super::*;
use hms_domain::laboratory_catalog_configuration::*;
use hms_domain::laboratory_test_definitions::parse_version;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::types::Json;

#[derive(Clone, Copy)]
pub enum ConfigurationKind {
    Panel,
    TestTurnaround,
}

impl ConfigurationKind {
    fn name(self) -> &'static str {
        match self {
            Self::Panel => "panel",
            Self::TestTurnaround => "test_turnaround",
        }
    }

    fn table(self) -> &'static str {
        match self {
            Self::Panel => "lab_panels",
            Self::TestTurnaround => "lab_tests",
        }
    }
}

async fn state(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
    kind: ConfigurationKind,
) -> anyhow::Result<LaboratoryCatalogConfigurationState> {
    let result: Option<Json<LaboratoryCatalogConfigurationState>> =
        sqlx::query_scalar("SELECT laboratory_catalog_configuration_state($1,$2,$3)")
            .bind(facility)
            .bind(id)
            .bind(kind.name())
            .fetch_one(&mut **tx)
            .await?;
    result
        .map(|Json(value)| value)
        .ok_or_else(|| LabCatalogError::NotFound.into())
}

async fn lock_source(
    tx: &mut Tx<'_>,
    facility: Uuid,
    id: Uuid,
    kind: ConfigurationKind,
    write: bool,
) -> anyhow::Result<LaboratoryCatalogConfigurationState> {
    if matches!(kind, ConfigurationKind::Panel) {
        sqlx::query("SELECT laboratory_catalog_panel_gates($1,$2)")
            .bind([id].as_slice())
            .bind(!write)
            .execute(&mut **tx)
            .await?;
    }
    let lock = if write { "UPDATE" } else { "SHARE" };
    let kept: Option<Uuid> = sqlx::query_scalar(&format!(
        "SELECT id FROM {} WHERE id=$1 AND facility_id=$2 FOR {lock} NOWAIT",
        kind.table(),
    ))
    .bind(id)
    .bind(facility)
    .fetch_optional(&mut **tx)
    .await?;
    kept.ok_or(LabCatalogError::NotFound)?;
    state(tx, facility, id, kind).await
}

pub async fn current(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    id: Uuid,
    kind: ConfigurationKind,
) -> anyhow::Result<LaboratoryCatalogConfigurationState> {
    if id.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, false).await?;
    let current = lock_source(&mut tx, actor.facility_id, id, kind, false)
        .await
        .map_err(repository_error)?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(current)
}

pub async fn command(
    pool: &PgPool,
    actor: LabCatalogActor,
    input: LaboratoryCatalogConfigurationInput,
) -> anyhow::Result<LaboratoryCatalogConfigurationCommandReceipt> {
    write(pool, actor, input).await.map_err(repository_error)
}

async fn write(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    input: LaboratoryCatalogConfigurationInput,
) -> anyhow::Result<LaboratoryCatalogConfigurationCommandReceipt> {
    let input = input.normalize().map_err(|_| LabCatalogError::Invalid)?;
    let client_request_id = input.client_request_id();
    let hash = Sha256::digest(client_request_id.as_bytes());
    let digest = Sha256::digest(serde_json::to_vec(&serde_json::to_value(&input)?)?);
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    sqlx::query("SELECT laboratory_catalog_request_gate($1,$2)")
        .bind(actor.facility_id)
        .bind(client_request_id)
        .execute(&mut *tx)
        .await?;
    let reserved: bool = sqlx::query_scalar(r#"
        SELECT EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=$1 AND request_key_hash=$2)
            OR EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=$1 AND request_key_hash=$2)
            OR EXISTS(SELECT 1 FROM laboratory_panel_membership_commands WHERE facility_id=$1 AND request_key_hash=$2) OR EXISTS(SELECT 1 FROM laboratory_catalog_value_commands WHERE facility_id=$1 AND request_key_hash=$2)
    "#).bind(actor.facility_id).bind(hash.as_slice()).fetch_one(&mut *tx).await?;
    if reserved {
        return Err(LabCatalogError::RequestConflict.into());
    }
    let saved: Option<Option<Json<LaboratoryCatalogConfigurationCommandReceipt>>> = sqlx::query_scalar(
        "SELECT CASE WHEN actor_user_id=$3 AND payload_digest=$4 THEN receipt END
         FROM laboratory_catalog_configuration_commands WHERE facility_id=$1 AND request_key_hash=$2",
    ).bind(actor.facility_id).bind(hash.as_slice()).bind(actor.user_id).bind(digest.as_slice())
     .fetch_optional(&mut *tx).await?;
    if let Some(saved) = saved {
        let Json(receipt) = saved.ok_or(LabCatalogError::RequestConflict)?;
        prescription_courses::check_authorization(&mut tx, &proof)
            .await
            .map_err(authority_error)?;
        tx.commit().await?;
        return Ok(receipt);
    }

    let (subject_id, kind, before) = match &input {
        LaboratoryCatalogConfigurationInput::CreatePanel { input } => {
            let panel = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO lab_panels(id,facility_id,code,name,is_active) VALUES($1,$2,$3,$4,$5)",
            )
            .bind(panel)
            .bind(actor.facility_id)
            .bind(&input.code)
            .bind(&input.name)
            .bind(input.is_active)
            .execute(&mut *tx)
            .await?;
            (panel, ConfigurationKind::Panel, None)
        }
        LaboratoryCatalogConfigurationInput::CorrectPanelName { subject_id, input } => {
            let kind = ConfigurationKind::Panel;
            let before = lock_source(&mut tx, actor.facility_id, *subject_id, kind, true).await?;
            if before.version() != input.expected_version.as_str() {
                return Err(LabCatalogError::VersionConflict.into());
            }
            let LaboratoryCatalogConfigurationState::Panel { definition } = &before else {
                return Err(LabCatalogError::Invalid.into());
            };
            if definition.name != input.name {
                incrementable(before.version())?;
                sqlx::query(r#"
                    WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at)
                    UPDATE lab_panels SET name=$3,version=version+1,updated_at=point.at,catalog_changed_at=point.at,
                        is_facility_modified=is_facility_modified OR is_system_default,catalog_changed_by_user_id=NULL
                    FROM point WHERE facility_id=$1 AND id=$2
                "#).bind(actor.facility_id).bind(subject_id).bind(&input.name).execute(&mut *tx).await?;
            }
            (*subject_id, kind, Some(before))
        }
        LaboratoryCatalogConfigurationInput::CorrectTestTurnaround { subject_id, input } => {
            let kind = ConfigurationKind::TestTurnaround;
            let before = lock_source(&mut tx, actor.facility_id, *subject_id, kind, true).await?;
            if before.version() != input.expected_version.as_str() {
                return Err(LabCatalogError::VersionConflict.into());
            }
            let LaboratoryCatalogConfigurationState::TestTurnaround { definition } = &before else {
                return Err(LabCatalogError::Invalid.into());
            };
            if definition.turnaround_hours != input.turnaround_hours {
                incrementable(before.version())?;
                sqlx::query(r#"
                    WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at)
                    UPDATE lab_tests SET turnaround_hours=$3,version=version+1,updated_at=point.at,catalog_changed_at=point.at,
                        is_facility_modified=is_facility_modified OR is_system_default,catalog_changed_by_user_id=NULL
                    FROM point WHERE facility_id=$1 AND id=$2
                "#).bind(actor.facility_id).bind(subject_id).bind(input.turnaround_hours).execute(&mut *tx).await?;
            }
            (*subject_id, kind, Some(before))
        }
    };
    let after = state(&mut tx, actor.facility_id, subject_id, kind).await?;
    let recorded_at = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let id = Uuid::new_v4();
    let receipt = LaboratoryCatalogConfigurationCommandReceipt {
        client_request_id,
        input_digest: format!("{digest:x}"),
        reviewed_input: input,
        revision: LaboratoryCatalogConfigurationRevision {
            id,
            subject_id,
            changed: before.as_ref() != Some(&after),
            before,
            after,
            recorded_at,
            recorded_by_user_id: actor.user_id,
        },
    };
    let (panel, test) = match kind {
        ConfigurationKind::Panel => (Some(subject_id), None),
        ConfigurationKind::TestTurnaround => (None, Some(subject_id)),
    };
    sqlx::query(r#"
        INSERT INTO laboratory_catalog_configuration_commands(
          id,facility_id,actor_user_id,panel_id,test_id,request_key_hash,payload_digest,recorded_at,receipt
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
    "#).bind(id).bind(actor.facility_id).bind(actor.user_id).bind(panel).bind(test)
       .bind(hash.as_slice()).bind(digest.as_slice()).bind(recorded_at).bind(Json(&receipt)).execute(&mut *tx).await?;
    sqlx::query(r#"
        INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,request_id,metadata)
        VALUES(gen_random_uuid(),$1,$2,'laboratory.catalog.configuration','laboratory_catalog',$3,$4,$5)
    "#).bind(actor.facility_id).bind(actor.user_id).bind(subject_id).bind(&actor.request_id)
       .bind(json!({"command_id":id,"changed":receipt.revision.changed})).execute(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(receipt)
}

fn incrementable(version: &str) -> anyhow::Result<()> {
    parse_version(version)
        .map_err(|_| LabCatalogError::Invalid)?
        .checked_add(1)
        .ok_or(LabCatalogError::VersionExhausted)?;
    Ok(())
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: LabCatalogActor,
    key: Uuid,
) -> anyhow::Result<Option<LaboratoryCatalogConfigurationCommandReceipt>> {
    if key.is_nil() {
        return Err(LabCatalogError::Invalid.into());
    }
    let hash = Sha256::digest(key.as_bytes());
    let mut tx = pool.begin().await?;
    budget(&mut tx).await?;
    let proof = authority(&mut tx, &mut actor, true).await?;
    let result: Option<Json<LaboratoryCatalogConfigurationCommandReceipt>> = sqlx::query_scalar(
        "SELECT receipt FROM laboratory_catalog_configuration_commands WHERE facility_id=$1 AND request_key_hash=$2 AND actor_user_id=$3",
    ).bind(actor.facility_id).bind(hash.as_slice()).bind(actor.user_id).fetch_optional(&mut *tx).await?;
    prescription_courses::check_authorization(&mut tx, &proof)
        .await
        .map_err(authority_error)?;
    tx.commit().await?;
    Ok(result.map(|Json(value)| value))
}
