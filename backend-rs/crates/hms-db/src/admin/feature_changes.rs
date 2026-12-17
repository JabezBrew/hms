use super::{
    feature_entitlement_item, feature_entitlement_overrides, feature_flags_for_profile,
    insert_audit_event_tx, privileged, BusinessFactorActor, FeatureEntitlementListItem, FeatureKey,
    NewAuditEvent, PermissionCode,
};
use crate::{codec, PgPool};
use serde_json::json;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FeatureChangeConflict {
    Dependency,
    OpenWork,
}

impl std::fmt::Display for FeatureChangeConflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Dependency => "a required facility service would be unavailable",
            Self::OpenWork => "the facility service has outstanding work",
        })
    }
}
impl std::error::Error for FeatureChangeConflict {}

/// Plan under the facility lock. A PATCH to admissions is the inpatient
/// switch. A DELETE resets only the named override, never unrelated choices.
/// Do not pin an inherited value when a companion already has the right state.
fn plan(
    feature: FeatureKey,
    requested: Option<bool>,
    default: bool,
    enabled: impl Fn(FeatureKey) -> bool,
) -> Result<Vec<(FeatureKey, Option<bool>)>, FeatureChangeConflict> {
    use FeatureKey::*;
    let next = requested.unwrap_or(default);
    let mut changes = vec![(feature, requested)];
    match feature {
        Admissions if requested.is_some() => {
            for companion in [Wards, Nursing] {
                if enabled(companion) != next {
                    changes.push((companion, Some(next)));
                }
            }
        }
        Admissions if next && (!enabled(Wards) || !enabled(Nursing)) => {
            return Err(FeatureChangeConflict::Dependency);
        }
        Nhis if next && !enabled(Billing) => {
            if requested.is_none() {
                return Err(FeatureChangeConflict::Dependency);
            }
            changes.push((Billing, Some(true)));
        }
        Billing if !next && enabled(Nhis) => return Err(FeatureChangeConflict::Dependency),
        Pharmacy if next && !enabled(Inventory) => {
            if requested.is_none() {
                return Err(FeatureChangeConflict::Dependency);
            }
            changes.push((Inventory, Some(true)));
        }
        Inventory if !next && enabled(Pharmacy) => return Err(FeatureChangeConflict::Dependency),
        Wards | Nursing if !next && enabled(Admissions) => {
            return Err(FeatureChangeConflict::Dependency);
        }
        // The existing application needs these services for clinical access,
        // intake, notifications and recovery of administrator access.
        Admin | Patients | Appointments | Encounters | Dashboards if !next && enabled(feature) => {
            return Err(FeatureChangeConflict::Dependency);
        }
        _ => {}
    }
    Ok(changes)
}

pub(super) async fn publish(
    pool: &PgPool,
    facility_id: Uuid,
    feature: FeatureKey,
    requested: Option<bool>,
    actor_user_id: Uuid,
    request_id: Option<String>,
    mut proof: Option<BusinessFactorActor>,
) -> anyhow::Result<Option<FeatureEntitlementListItem>> {
    let mut tx = pool.begin().await?;
    // The check for outstanding work must see the writer whose shared lock
    // just released, even if this connection inherited a fixed snapshot.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *tx)
        .await?;
    let deadline = privileged::begin_business(
        &mut tx,
        proof.as_mut(),
        facility_id,
        actor_user_id,
        &[],
        PermissionCode::AdminFeatureEntitlementsManage,
        true,
    )
    .await?;
    // Serialize with other policy changes and protected clinical writes, even
    // when no override row currently exists for the feature.
    let profile: Option<String> = sqlx::query_scalar(
        "SELECT deployment_profile FROM facilities WHERE id=$1 AND is_active FOR UPDATE",
    )
    .bind(facility_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(profile) = profile else {
        return Ok(None);
    };
    let defaults = feature_flags_for_profile(codec::decode(&profile)?);
    let changes = if proof.is_some() {
        let overrides = feature_entitlement_overrides(&mut *tx, facility_id).await?;
        let enabled = |key| feature_entitlement_item(key, &defaults, &overrides).enabled;
        let changes = plan(feature, requested, defaults[&feature], enabled)?;
        if changes
            .iter()
            .any(|&(key, value)| enabled(key) && !value.unwrap_or(defaults[&key]))
            && has_open_work(&mut tx, facility_id, feature).await?
        {
            return Err(FeatureChangeConflict::OpenWork.into());
        }
        changes
    } else {
        // Preserve the low-level single-key primitives used by repository
        // fixtures to exercise a concurrent permission withdrawal.
        vec![(feature, requested)]
    };
    for (key, value) in changes {
        let name = codec::encode(key)?;
        let (event_type, metadata) = match value {
            Some(enabled) => {
                sqlx::query(
                    r#"INSERT INTO facility_feature_entitlements (
                        facility_id, feature_key, enabled, updated_by_user_id
                    ) VALUES ($1, $2, $3, $4)
                    ON CONFLICT (facility_id, feature_key) DO UPDATE
                    SET enabled = EXCLUDED.enabled,
                        updated_by_user_id = EXCLUDED.updated_by_user_id,
                        updated_at = now()"#,
                )
                .bind(facility_id)
                .bind(&name)
                .bind(enabled)
                .bind(actor_user_id)
                .execute(&mut *tx)
                .await?;
                (
                    "admin.feature_entitlement.updated",
                    json!({"feature": name, "enabled": enabled}),
                )
            }
            None => {
                sqlx::query("DELETE FROM facility_feature_entitlements WHERE facility_id=$1 AND feature_key=$2")
                    .bind(facility_id)
                    .bind(&name)
                    .execute(&mut *tx)
                    .await?;
                (
                    "admin.feature_entitlement.deleted",
                    json!({"feature": name}),
                )
            }
        };
        insert_audit_event_tx(
            &mut tx,
            NewAuditEvent {
                facility_id,
                actor_user_id: Some(actor_user_id),
                request_id: request_id.clone(),
                event_type: event_type.to_owned(),
                resource_type: "feature_entitlement".to_owned(),
                resource_id: None,
                metadata,
            },
        )
        .await?;
    }
    // Also version the synchronization row. A clinical transaction still on
    // a pre-change REPEATABLE READ snapshot must abort, rather than acquire
    // its shared lock and then read obsolete entitlements.
    sqlx::query("UPDATE facilities SET updated_at = clock_timestamp() WHERE id=$1")
        .bind(facility_id)
        .execute(&mut *tx)
        .await?;
    let overrides = feature_entitlement_overrides(&mut *tx, facility_id).await?;
    let response = feature_entitlement_item(feature, &defaults, &overrides);
    privileged::finish(&mut tx, deadline).await?;
    tx.commit().await?;
    Ok(Some(response))
}

/// Read existence only. Never return patient rows, case counts or financial
/// details to the facility settings surface. Unrecognized states block closure.
async fn has_open_work(
    tx: &mut Transaction<'_, Postgres>,
    facility_id: Uuid,
    feature: FeatureKey,
) -> anyhow::Result<bool> {
    use crate::billing::admission_balances::{BILLING_REVISION, DISCHARGE_INVOICES};
    use FeatureKey::*;
    let inpatient_query;
    let query = match feature {
        Admissions | Nursing | Wards => {
            // Keep the same discharge task visible until settled or a current
            // exception is approved. Unrelated outpatient bills stay independent.
            inpatient_query = format!(r#"
            SELECT EXISTS (SELECT FROM admission_cases WHERE facility_id=$1 AND status NOT IN ('discharged','cancelled'))
                OR EXISTS (SELECT FROM discharge_cases WHERE facility_id=$1 AND status NOT IN ('completed','cancelled'))
                OR EXISTS (SELECT FROM nursing_tasks WHERE facility_id=$1 AND status NOT IN ('completed','cancelled'))
                OR EXISTS (SELECT FROM nursing_alerts WHERE facility_id=$1 AND status <> 'acknowledged')
                OR EXISTS (
                    SELECT FROM medication_administrations WHERE facility_id=$1
                    -- A paused prescription can resume. A retired or recorded
                    -- held dose is final, just as in the treatment course.
                    AND (status NOT IN ('administered','missed','refused','held')
                         OR (status='held' AND prescription_held AND administered_at IS NULL
                             AND outcome_recorded_at IS NULL AND local_course_stop_id IS NULL))
                )
                OR EXISTS (SELECT FROM pharmacy_fulfillments WHERE facility_id=$1 AND status NOT IN ('dispensed','rejected','cancelled'))
                OR EXISTS (SELECT FROM handoffs WHERE facility_id=$1 AND status <> 'completed')
                OR EXISTS (SELECT FROM ward_stock_requests WHERE facility_id=$1 AND status NOT IN ('fulfilled','cancelled'))
                OR EXISTS (SELECT FROM encounters WHERE facility_id=$1 AND encounter_type = 'inpatient'
                           AND status NOT IN ('completed','finished','cancelled'))
                OR EXISTS (
                    SELECT FROM discharge_cases
                    JOIN admission_cases ON (admission_cases.facility_id, admission_cases.id, admission_cases.patient_id)
                        = (discharge_cases.facility_id, discharge_cases.admission_case_id, discharge_cases.patient_id)
                    WHERE discharge_cases.facility_id=$1 AND discharge_cases.status='completed'
                    AND EXISTS (
                        SELECT 1 FROM LATERAL ({DISCHARGE_INVOICES}) evidence
                        HAVING bool_or(patient_due IS NULL OR patient_due > 0)
                           AND (max(approved_revision) IS NULL OR max(approved_revision) <> {BILLING_REVISION})
                    )
                )
        "#);
            inpatient_query.as_str()
        },
        Emergency => r#"
            SELECT EXISTS (SELECT FROM triage_queue WHERE facility_id=$1 AND status NOT IN ('completed','cancelled'))
                OR EXISTS (SELECT FROM encounters WHERE facility_id=$1 AND encounter_type IN ('triage','emergency')
                           AND status NOT IN ('completed','finished','cancelled'))
        "#,
        Nhis => r#"
            SELECT EXISTS (SELECT FROM nhis_claims WHERE facility_id=$1 AND (status <> 'remitted' OR payer_receivable_minor > 0))
                OR EXISTS (SELECT FROM nhis_batches WHERE facility_id=$1 AND status <> 'remitted')
        "#,
        Billing => r#"
            SELECT EXISTS (SELECT FROM invoices WHERE facility_id=$1 AND status NOT IN ('paid','void'))
                OR EXISTS (SELECT FROM cash_sessions WHERE facility_id=$1 AND status <> 'closed')
                OR EXISTS (SELECT FROM nhis_claims WHERE facility_id=$1 AND (status <> 'remitted' OR payer_receivable_minor > 0))
                OR EXISTS (SELECT FROM nhis_batches WHERE facility_id=$1 AND status <> 'remitted')
                OR EXISTS (SELECT FROM psp_payment_intents WHERE facility_id=$1 AND status NOT IN ('success','failed','cancelled'))
        "#,
        Laboratory => "SELECT EXISTS (SELECT FROM lab_orders WHERE facility_id=$1 AND status NOT IN ('verified','cancelled'))",
        Pharmacy => r#"
            SELECT EXISTS (SELECT FROM prescriptions WHERE facility_id=$1 AND inventory_item_id IS NOT NULL AND status NOT IN ('stopped','completed'))
                OR EXISTS (SELECT FROM pharmacy_fulfillments WHERE facility_id=$1 AND status NOT IN ('dispensed','rejected','cancelled'))
        "#,
        Inventory => r#"
            SELECT EXISTS (SELECT FROM stock_batches WHERE facility_id=$1 AND quantity_on_hand <> 0)
                OR EXISTS (SELECT FROM prescriptions WHERE facility_id=$1 AND inventory_item_id IS NOT NULL AND status NOT IN ('stopped','completed'))
                OR EXISTS (SELECT FROM stock_check_queue WHERE facility_id=$1 AND status NOT IN ('completed','cancelled'))
                OR EXISTS (SELECT FROM inventory_standing_orders WHERE facility_id=$1 AND status <> 'cancelled')
                OR EXISTS (SELECT FROM inventory_standing_order_templates WHERE facility_id=$1 AND status <> 'cancelled')
                OR EXISTS (SELECT FROM pharmacy_fulfillments WHERE facility_id=$1 AND status NOT IN ('dispensed','rejected','cancelled'))
                OR EXISTS (SELECT FROM stock_transfers WHERE facility_id=$1 AND status NOT IN ('completed','cancelled','exception_closed'))
                OR EXISTS (SELECT FROM stock_requisitions WHERE facility_id=$1 AND status NOT IN ('fulfilled','cancelled','rejected'))
                OR EXISTS (SELECT FROM purchase_orders WHERE facility_id=$1 AND status <> 'closed')
                OR EXISTS (SELECT FROM goods_received_notes WHERE facility_id=$1 AND status NOT IN ('accepted','partially_accepted','rejected'))
                OR EXISTS (SELECT FROM ward_stock_requests WHERE facility_id=$1 AND status NOT IN ('fulfilled','cancelled'))
                OR EXISTS (SELECT FROM controlled_substance_discrepancies WHERE facility_id=$1 AND status <> 'resolved')
        "#,
        DepartmentRosters => r#"
            SELECT EXISTS (SELECT FROM department_roster_entries WHERE facility_id=$1 AND ends_at > now())
                OR EXISTS (SELECT FROM department_roster_team_shifts WHERE facility_id=$1 AND ends_at > now())
        "#,
        Referrals => r#"
            SELECT EXISTS (SELECT FROM referrals WHERE facility_id=$1 AND status NOT IN ('declined','cancelled','completed'))
                OR EXISTS (SELECT FROM clinic_waitlist_entries WHERE facility_id=$1 AND status NOT IN ('promoted','cancelled'))
        "#,
        Admin | Patients | Appointments | Encounters | Dashboards => return Ok(true),
    };
    Ok(sqlx::query_scalar(query)
        .bind(facility_id)
        .fetch_one(&mut **tx)
        .await?)
}
