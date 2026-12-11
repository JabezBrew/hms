use super::*;
use sqlx::types::Json;
use std::collections::HashMap;

pub(super) const MAX_CHOICES: i64 = 24;

#[derive(FromRow)]
pub(super) struct Allocation {
    ward_id: Uuid,
    unit_id: Uuid,
    unit_name: String,
    allocation_version: i64,
    unit_version: i64,
}
impl Allocation {
    fn team(&self) -> AdmissionPrimaryTeam {
        AdmissionPrimaryTeam {
            unit_id: self.unit_id,
            unit_name: self.unit_name.clone(),
        }
    }

    pub(super) fn option(
        &self,
        actor: &AdmissionMoveActor,
        root: &Root,
        bed: Uuid,
    ) -> anyhow::Result<AdmissionPrimaryTeamOption> {
        Ok(AdmissionPrimaryTeamOption {
            team: self.team(),
            review_token: token(&(
                actor.facility_id,
                root.patient_id,
                root.id,
                root.placement_revision,
                self.ward_id,
                bed,
                self.unit_id,
                &self.unit_name,
                self.allocation_version,
                self.unit_version,
            ))?,
        })
    }
}

pub(super) async fn current(
    tx: &mut Tx<'_>,
    actor: &AdmissionMoveActor,
    root: &Root,
) -> anyhow::Result<Option<AdmissionPrimaryTeam>> {
    let value: Option<Json<AdmissionPrimaryTeam>> = observe_db_query(
        "ward.moves.primary_team.current",
        sqlx::query_scalar(
            "SELECT snapshot->'assigned' FROM admission_primary_team_changes WHERE facility_id=$1
             AND admission_case_id=$2 AND patient_id=$3 ORDER BY placement_revision DESC LIMIT 1",
        )
        .bind(actor.facility_id)
        .bind(root.id)
        .bind(root.patient_id)
        .fetch_optional(&mut **tx),
    )
    .await?;
    Ok(value.map(|Json(value)| value))
}

pub(super) async fn choices(
    tx: &mut Tx<'_>,
    actor: &AdmissionMoveActor,
    mut wards: Vec<Uuid>,
) -> anyhow::Result<HashMap<Uuid, Vec<Allocation>>> {
    wards.sort_unstable();
    wards.dedup();
    if wards.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<Allocation> = observe_db_query(
        "ward.moves.primary_team.choices",
        sqlx::query_as(
            r#"
            SELECT choices.* FROM unnest($2::uuid[]) requested(ward_id)
            CROSS JOIN LATERAL (
                SELECT a.ward_id,u.id AS unit_id,u.name AS unit_name,
                       a.version AS allocation_version,u.version AS unit_version
                FROM ward_clinical_team_allocations a JOIN organization_units u
                  ON (u.facility_id,u.id)=(a.facility_id,a.organization_unit_id)
                WHERE a.facility_id=$1 AND a.ward_id=requested.ward_id AND a.is_active AND u.is_active
                  AND u.unit_type IN ('department','clinic','service') AND length(btrim(u.name))>0
                ORDER BY a.organization_unit_id LIMIT $3
            ) choices
            "#,
        ).bind(actor.facility_id).bind(wards).bind(MAX_CHOICES + 1).fetch_all(&mut **tx),
    ).await?;
    let mut by_ward = HashMap::<Uuid, Vec<Allocation>>::new();
    for row in rows {
        by_ward.entry(row.ward_id).or_default().push(row);
    }
    // Never present a truncated choice set as the full configured set.
    by_ward.retain(|_, choices| choices.len() <= MAX_CHOICES as usize);
    Ok(by_ward)
}

pub(super) async fn review(
    tx: &mut Tx<'_>,
    actor: &AdmissionMoveActor,
    root: &Root,
    candidate: &placement::Candidate,
    reviewed: &AdmissionPrimaryTeamReview,
) -> anyhow::Result<AdmissionPrimaryTeamChange> {
    if candidate.ward_id == root.ward_id {
        return Err(MoveError::PrimaryTeamChanged.into());
    }
    let found: Option<Allocation> = observe_db_query(
        "ward.moves.primary_team.retain",
        sqlx::query_as(
            r#"
            SELECT a.ward_id,u.id AS unit_id,u.name AS unit_name,
                   a.version AS allocation_version,u.version AS unit_version
            FROM ward_clinical_team_allocations a JOIN organization_units u
              ON (u.facility_id,u.id)=(a.facility_id,a.organization_unit_id)
            WHERE a.facility_id=$1 AND a.ward_id=$2 AND u.id=$3 AND a.is_active AND u.is_active
              AND u.unit_type IN ('department','clinic','service') AND length(btrim(u.name))>0
            FOR SHARE OF a,u NOWAIT
            "#,
        )
        .bind(actor.facility_id)
        .bind(candidate.ward_id)
        .bind(reviewed.unit_id)
        .fetch_optional(&mut **tx),
    )
    .await
    .map_err(lock_error)?;
    let found = found.ok_or(MoveError::PrimaryTeamChanged)?;
    if found.option(actor, root, candidate.id)?.review_token != reviewed.expected_token {
        return Err(MoveError::PrimaryTeamChanged.into());
    }
    let previous = current(tx, actor, root).await?;
    if previous
        .as_ref()
        .is_some_and(|value| value.unit_id == found.unit_id)
    {
        return Err(MoveError::PrimaryTeamChanged.into());
    }
    Ok(AdmissionPrimaryTeamChange {
        previous,
        assigned: found.team(),
    })
}

pub(super) async fn record(
    tx: &mut Tx<'_>,
    actor: &AdmissionMoveActor,
    movement: &AdmissionMoveDetail,
    change: &AdmissionPrimaryTeamChange,
) -> anyhow::Result<()> {
    let m = &movement.history;
    observe_db_query(
        "ward.moves.primary_team.record",
        sqlx::query(
            "INSERT INTO admission_primary_team_changes(move_id,facility_id,admission_case_id,patient_id,
             ward_id,organization_unit_id,placement_revision,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        ).bind(m.id).bind(actor.facility_id).bind(m.admission_case_id).bind(m.patient_id)
         .bind(m.destination.ward_id).bind(change.assigned.unit_id).bind(m.placement_revision)
         .bind(Json(change)).execute(&mut **tx),
    ).await?;
    Ok(())
}
