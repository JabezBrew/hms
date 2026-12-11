//! Shared single/bulk verification under retained parent and result locks.
use sqlx::{Postgres, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

/// A known pre-write refusal, separate from an uncertain SQL/commit outcome.
#[derive(Clone, Copy, Debug)]
pub struct SelfVerificationDenied;

impl std::fmt::Display for SelfVerificationDenied {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("The staff member who entered a result cannot verify it.")
    }
}
impl std::error::Error for SelfVerificationDenied {}

/// Definite pre-write refusal without exposing conflicting resource identity.
#[derive(Clone, Copy, Debug)]
pub struct VerificationTargetUnavailable;
impl std::fmt::Display for VerificationTargetUnavailable {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("The selected results could not be verified.")
    }
}
impl std::error::Error for VerificationTargetUnavailable {}

pub(super) async fn verify_selected_tx(
    transaction: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    order: Option<Uuid>,
    result_ids: &[Uuid],
    verifier: Uuid,
) -> anyhow::Result<Vec<Uuid>> {
    // The explicit whole-order parent must be retained even when its only
    // pending children carry a malformed foreign facility. For selected IDs,
    // inspect bounded identity metadata before narrowing to local parent proof.
    let mut parents: Vec<Uuid> = if let Some(id) = order {
        vec![id]
    } else {
        sqlx::query_scalar(
            "SELECT order_id FROM lab_results WHERE verified_at IS NULL AND id=ANY($1)",
        )
        .bind(result_ids)
        .fetch_all(&mut **transaction)
        .await?
    };
    parents.sort_unstable();
    parents.dedup();
    if parents.is_empty() {
        return Ok(vec![]);
    }

    // Parent first: serialize verification and the existing publishers' final
    // parent status update. Leave FK KEY SHARE compatible: a publisher inserts
    // its child before updating the parent, so FOR UPDATE risks an upgrade cycle.
    let retained: Vec<(Uuid, Uuid, bool)> = sqlx::query_as(
        "SELECT id,patient_id,status='cancelled' FROM lab_orders WHERE facility_id=$1 AND id=ANY($2) ORDER BY id FOR NO KEY UPDATE",
    )
    .bind(facility)
    .bind(&parents)
    .fetch_all(&mut **transaction)
    .await?;
    let retained: HashMap<_, _> = retained
        .into_iter()
        .map(|(id, patient, cancelled)| (id, (patient, cancelled)))
        .collect();
    if retained.len() != parents.len() {
        return Err(VerificationTargetUnavailable.into());
    }
    // Validate every retained child for whole-order review, including verified
    // history. Explicit selections still act only on the pending selected rows.
    let candidates: Vec<(Uuid, Uuid, Uuid, Uuid, Option<Uuid>, bool)> = sqlx::query_as(
        "SELECT id,facility_id,order_id,patient_id,entered_by_user_id,verified_at IS NULL FROM lab_results \
         WHERE (($1::uuid IS NOT NULL AND order_id=$1) OR ($1 IS NULL AND id=ANY($2) AND verified_at IS NULL)) \
         ORDER BY order_id,id FOR UPDATE",
    )
    .bind(order)
    .bind(result_ids)
    .fetch_all(&mut **transaction)
    .await?;
    if candidates
        .iter()
        .any(|(_, candidate_facility, order, patient, _, pending)| {
            *candidate_facility != facility
                || !retained
                    .get(order)
                    .is_some_and(|(owner, cancelled)| owner == patient && !(*pending && *cancelled))
        })
    {
        return Err(VerificationTargetUnavailable.into());
    }
    let pending = candidates
        .into_iter()
        .filter(|(_, _, _, _, _, pending)| *pending);
    let mut ids = Vec::new();
    for (id, _, _, _, entrant, _) in pending {
        if entrant == Some(verifier) {
            return Err(SelfVerificationDenied.into());
        }
        ids.push(id);
    }
    if ids.is_empty() {
        return Ok(vec![]);
    }

    let verified_orders: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE lab_results SET status='verified',verified_by_user_id=$2, \
         verified_at=now(),updated_at=now() WHERE facility_id=$1 AND id=ANY($3) \
         RETURNING order_id",
    )
    .bind(facility)
    .bind(verifier)
    .bind(&ids)
    .fetch_all(&mut **transaction)
    .await?;
    let mut touched = verified_orders.clone();
    touched.sort_unstable();
    touched.dedup();

    // One grouped read covers the touched orders. An existing entered result or
    // a missing ordered test result prevents completion. Result ownership must
    // match the retained parent; a malformed imported edge cannot clear it.
    sqlx::query(
        r#"
        WITH result_state AS MATERIALIZED (
            SELECT r.order_id,r.test_id,
                bool_and(r.facility_id=o.facility_id AND r.patient_id=o.patient_id
                    AND r.status='verified' AND r.verified_at IS NOT NULL) AS all_verified
            FROM lab_results r JOIN lab_orders o ON o.id=r.order_id
            WHERE o.facility_id=$1 AND o.id=ANY($2)
            GROUP BY r.order_id,r.test_id
        )
        UPDATE lab_orders o SET status='verified',updated_at=now()
        WHERE o.facility_id=$1 AND o.id=ANY($2)
          AND EXISTS(SELECT 1 FROM lab_order_tests t WHERE t.order_id=o.id)
          AND NOT EXISTS(
              SELECT 1 FROM lab_order_tests t LEFT JOIN result_state r
                ON r.order_id=t.order_id AND r.test_id=t.test_id
              WHERE t.order_id=o.id AND NOT COALESCE(r.all_verified,false)
          )
          AND NOT EXISTS(SELECT 1 FROM result_state r WHERE r.order_id=o.id AND NOT r.all_verified)
        "#,
    )
    .bind(facility)
    .bind(&touched)
    .execute(&mut **transaction)
    .await?;
    Ok(verified_orders)
}
