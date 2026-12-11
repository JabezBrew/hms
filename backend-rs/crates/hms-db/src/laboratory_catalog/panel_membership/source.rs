use super::*;
use std::collections::BTreeSet;

pub(super) struct MembershipChange {
    pub preview: LaboratoryPanelMembershipPreview,
    pub before_version: i64,
    pub before_generation: i64,
}

pub(super) fn counter(value: &str, minimum: i64) -> anyhow::Result<i64> {
    value
        .parse::<i64>()
        .ok()
        .filter(|parsed| *parsed >= minimum && parsed.to_string() == value)
        .ok_or_else(|| LabCatalogError::Invalid.into())
}

pub(super) fn sorted_ids(ids: &mut [Uuid]) -> anyhow::Result<()> {
    if ids.len() > MAX_PANEL_MEMBERS || ids.iter().any(Uuid::is_nil) {
        return Err(LabCatalogError::Invalid.into());
    }
    ids.sort_unstable();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(LabCatalogError::Invalid.into());
    }
    Ok(())
}

#[derive(FromRow)]
pub(super) struct PanelRow {
    id: Uuid,
    code: String,
    name: String,
    is_active: bool,
    is_system_default: bool,
    is_facility_modified: bool,
    pub(super) version: i64,
    pub(super) membership_generation: i64,
    updated_at: DateTime<Utc>,
    catalog_changed_at: Option<DateTime<Utc>>,
}

impl PanelRow {
    pub(super) fn into_panel(self) -> LaboratoryPanelMembershipPanel {
        LaboratoryPanelMembershipPanel {
            id: self.id,
            code: self.code,
            name: self.name,
            is_active: self.is_active,
            is_system_default: self.is_system_default,
            is_facility_modified: self.is_facility_modified,
            version: self.version.to_string(),
            membership_generation: self.membership_generation.to_string(),
            updated_at: self.updated_at,
            catalog_changed_at: self.catalog_changed_at,
        }
    }
}

pub(super) async fn panel(
    tx: &mut Tx<'_>,
    facility: Uuid,
    panel_id: Uuid,
    write: bool,
) -> anyhow::Result<PanelRow> {
    let query = if write {
        "SELECT id,code,name,is_active,is_system_default,is_facility_modified,version,membership_generation,updated_at,catalog_changed_at FROM lab_panels WHERE facility_id=$1 AND id=$2 FOR UPDATE NOWAIT"
    } else {
        "SELECT id,code,name,is_active,is_system_default,is_facility_modified,version,membership_generation,updated_at,catalog_changed_at FROM lab_panels WHERE facility_id=$1 AND id=$2 FOR SHARE NOWAIT"
    };
    sqlx::query_as(query)
        .bind(facility)
        .bind(panel_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| LabCatalogError::NotFound.into())
}

pub(super) async fn edges(
    tx: &mut Tx<'_>,
    panel_id: Uuid,
    write: bool,
) -> anyhow::Result<Vec<Uuid>> {
    let query = if write {
        "SELECT test_id FROM lab_panel_tests WHERE panel_id=$1 ORDER BY test_id LIMIT 501 FOR UPDATE NOWAIT"
    } else {
        "SELECT test_id FROM lab_panel_tests WHERE panel_id=$1 ORDER BY test_id LIMIT 501"
    };
    let ids = sqlx::query_scalar(query)
        .bind(panel_id)
        .fetch_all(&mut **tx)
        .await?;
    if ids.len() > MAX_PANEL_MEMBERS {
        return Err(LabCatalogError::OrderUnavailable.into());
    }
    Ok(ids)
}

#[derive(FromRow)]
struct MemberRow {
    id: Uuid,
    code: String,
    name: String,
    category: Option<String>,
    specimen_type: String,
    result_unit: Option<String>,
    is_active: bool,
    version: i64,
}

impl From<MemberRow> for LaboratoryPanelMemberFacts {
    fn from(row: MemberRow) -> Self {
        Self {
            id: row.id,
            code: row.code,
            name: row.name,
            category: row.category,
            specimen_type: row.specimen_type,
            result_unit: row.result_unit,
            is_active: row.is_active,
            version: row.version.to_string(),
        }
    }
}

pub(super) async fn observe(
    tx: &mut Tx<'_>,
    facility: Uuid,
    panel_id: Uuid,
    proposal: Option<(i64, i64, Vec<Uuid>)>,
    write: bool,
) -> anyhow::Result<MembershipChange> {
    sqlx::query("SELECT laboratory_catalog_panel_gates($1,$2)")
        .bind([panel_id].as_slice())
        .bind(!write)
        .execute(&mut **tx)
        .await?;
    let current = panel(tx, facility, panel_id, write).await?;
    if !current.is_active || current.version < 1 || current.membership_generation < 0 {
        return Err(LabCatalogError::OrderUnavailable.into());
    }
    if let Some((version, generation, _)) = &proposal {
        if *version != current.version || *generation != current.membership_generation {
            return Err(LabCatalogError::VersionConflict.into());
        }
    }
    let baseline = edges(tx, panel_id, write).await?;
    let desired = proposal
        .map(|(_, _, ids)| ids)
        .unwrap_or_else(|| baseline.clone());
    let baseline_set: BTreeSet<_> = baseline.iter().copied().collect();
    let desired_set: BTreeSet<_> = desired.iter().copied().collect();
    let added: Vec<_> = desired_set.difference(&baseline_set).copied().collect();
    let removed = baseline_set.difference(&desired_set).copied().collect();
    let retained = baseline_set.intersection(&desired_set).copied().collect();
    let ids: Vec<_> = baseline_set.union(&desired_set).copied().collect();
    let rows: Vec<MemberRow> = sqlx::query_as(
        "SELECT id,code,name,category,specimen_type,result_unit,is_active,version FROM lab_tests WHERE facility_id=$1 AND id=ANY($2) ORDER BY id FOR SHARE NOWAIT",
    )
    .bind(facility)
    .bind(&ids)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() != ids.len()
        || rows.iter().any(|row| {
            row.id.is_nil()
                || row.version < 1
                || (!row.is_active && added.binary_search(&row.id).is_ok())
        })
    {
        return Err(LabCatalogError::OrderUnavailable.into());
    }
    let members = rows
        .into_iter()
        .map(|row| {
            let facts = LaboratoryPanelMemberFacts::from(row);
            let facts_digest = digest("hms.lab-panel.member.v1", &facts)?;
            Ok(LaboratoryPanelMemberObservation {
                facts,
                facts_digest,
            })
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    let before_version = current.version;
    let before_generation = current.membership_generation;
    let panel = current.into_panel();
    let review_digest = digest(
        "hms.lab-panel.review.v1",
        &(facility, &panel, &baseline, &desired, &members),
    )?;
    let observed_at = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut **tx)
        .await?;
    let preview = LaboratoryPanelMembershipPreview {
        schema_version: 1,
        panel,
        baseline_test_ids: baseline,
        desired_test_ids: desired,
        added_test_ids: added,
        removed_test_ids: removed,
        retained_test_ids: retained,
        members,
        review_digest,
        observed_at,
    };
    if serialized_size(&preview)? > MAX_PREVIEW_BYTES {
        return Err(LabCatalogError::OrderUnavailable.into());
    }
    Ok(MembershipChange {
        preview,
        before_version,
        before_generation,
    })
}
