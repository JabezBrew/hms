use super::{AdminCommandConflict, BusinessFactorActor, NewPermissionAssignment};
use crate::auth::assurance::{require_current_facility_feature_tx, FactorError};
use hms_domain::auth::PatientDataVisibility;
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sqlx::{Postgres, Transaction};

/// Explicit additions to a facility permission. An ordinary assignment with
/// no additions preserves its historical permission-only meaning.
#[derive(Default)]
pub struct ServiceAssignment {
    pub features: Vec<FeatureKey>,
    pub visibility: Option<PatientDataVisibility>,
}

impl ServiceAssignment {
    pub fn is_empty(&self) -> bool {
        self.features.is_empty() && self.visibility.is_none()
    }

    pub fn matches(&self, permission: PermissionCode) -> bool {
        use FeatureKey::*;
        use PatientDataVisibility::{ClinicalSummary, Demographics, FullClinical};
        use PermissionCode::*;

        if self.is_empty() {
            return true;
        }
        let service_matches = match permission {
            PatientDemographicsView | PatientCreate | PatientUpdate => self.features == [Patients],
            AppointmentView | AppointmentManage => self.features == [Appointments],
            ClinicalDocumentationView
            | ClinicalDocumentationManage
            | EncounterView
            | EncounterManage => self.features == [Encounters],
            WardView | WardManageBeds => self.features == [Wards],
            AdmissionManage => self.features == [Admissions],
            NursingTaskManage => matches!(
                self.features.as_slice(),
                [Nursing] | [Emergency] | [Nursing, Emergency] | [Emergency, Nursing]
            ),
            ReferralManage => self.features == [Referrals],
            _ => false,
        };
        service_matches
            && matches!(
                (permission, self.visibility),
                (_, None)
                    | (PatientDemographicsView, Some(Demographics))
                    | (
                        ClinicalDocumentationView,
                        Some(ClinicalSummary | FullClinical)
                    )
            )
    }

    /// Called with facility, actor and target locked by the privileged writer.
    pub(super) async fn validate(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        assignment: &NewPermissionAssignment,
        proof: Option<&BusinessFactorActor>,
    ) -> anyhow::Result<()> {
        if self.is_empty() {
            return Ok(());
        }
        let actor = proof.ok_or(FactorError::AuthorizationExpired)?;
        if !self.matches(assignment.permission_code)
            || assignment.scope_type != "facility"
            || assignment.scope_id.is_some()
            || assignment.granted_by_user_id == assignment.grantee_user_id
        {
            return Err(AdminCommandConflict::InvalidScope.into());
        }
        for feature in &self.features {
            require_current_facility_feature_tx(tx, &actor.identity, *feature).await?;
        }
        let clinical = self
            .features
            .iter()
            .any(|feature| !matches!(feature, FeatureKey::Patients | FeatureKey::Appointments));
        let target: Option<uuid::Uuid> = sqlx::query_scalar(
            "SELECT s.id FROM staff_profiles s WHERE s.facility_id=$1 AND s.user_id=$2
             AND (NOT $3 OR EXISTS (SELECT 1 FROM practitioner_profiles p
                 WHERE p.facility_id=s.facility_id AND p.staff_id=s.id FOR SHARE))
             FOR SHARE OF s",
        )
        .bind(assignment.facility_id)
        .bind(assignment.grantee_user_id)
        .bind(clinical)
        .fetch_optional(&mut **tx)
        .await?;
        if target.is_none() {
            return Err(AdminCommandConflict::ReferenceUnavailable.into());
        }
        Ok(())
    }
}

/// A delegated administrator can lose authority while waiting for the target
/// locks. Recheck both grants at publication time, not transaction start.
pub(super) async fn check_publication(
    tx: &mut Transaction<'_, Postgres>,
    facility_id: uuid::Uuid,
    actor_id: uuid::Uuid,
) -> anyhow::Result<()> {
    let allowed: bool = sqlx::query_scalar(
        "WITH current_permissions AS (
            SELECT permission_code FROM user_permissions WHERE user_id=$2
            UNION SELECT permission_code FROM permission_assignments
              WHERE facility_id=$1 AND grantee_user_id=$2 AND scope_type='facility' AND scope_id IS NULL
                AND status='active' AND revoked_at IS NULL AND starts_at<=statement_timestamp()
                AND (ends_at IS NULL OR ends_at>statement_timestamp())
            UNION SELECT permission_code FROM delegations
              WHERE facility_id=$1 AND delegate_user_id=$2 AND status='active' AND revoked_at IS NULL
                AND starts_at<=statement_timestamp() AND (ends_at IS NULL OR ends_at>statement_timestamp())
        )
        SELECT count(*)=2 FROM current_permissions
        WHERE permission_code IN ('admin.authority.manage', 'admin.staff.manage')",
    )
    .bind(facility_id)
    .bind(actor_id)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(FactorError::AuthorizationExpired.into());
    }
    Ok(())
}
