use crate::{
    error::ApiError,
    response::{object, ObjectResponse},
    state::AppState,
};
use chrono::{DateTime, Utc};
use hms_db::ward_rounds::governed::{self, WardRoundActor, WardRoundError};
use hms_domain::auth::{ClinicalPatientAccessDecision, ClinicalPatientAccessEvidence};
use hms_domain::patients::PatientRecord;
use hms_domain::ward_rounds::*;
use uuid::Uuid;

#[derive(Clone)]
pub struct WardRoundsService {
    state: AppState,
}
impl WardRoundsService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }
    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }
    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }
    fn actor(&self, ctx: &hms_access::RequestContext, deadline: DateTime<Utc>) -> WardRoundActor {
        WardRoundActor {
            facility_id: self.facility_id(),
            user_id: ctx.user_id,
            request_id: Some(ctx.request_id.clone()),
            authorization: hms_db::clinical::prescription_courses::PrescriptionAuthorization {
                ordinary_reauth_required: ctx.offsite
                    == hms_access::OffsiteState::OffsiteFreshReauth,
                original_password_verified_at: ctx.password_verified_at,
                resolved_network_policy_version: ctx.resolved_network_policy_version,
                session_id: ctx.session_id,
                session_version: ctx.session_version,
                permission_version: ctx.permission_version,
                active_profile: ctx.active_profile,
                valid_until: if ctx.offsite == hms_access::OffsiteState::OffsiteFreshReauth {
                    deadline.min(ctx.reauth.required_after)
                } else {
                    deadline
                },
            },
            // No HTTP actor can publish a saved action, even from a stale client.
            can_write: false,
            can_prescribe: false,
            can_order_labs: false,
            can_create_nursing_task: false,
            can_request_discharge: false,
            can_view_all_wards: false,
        }
    }
    pub async fn current(
        &self,
        ctx: &hms_access::RequestContext,
        patient: Uuid,
        query: WardRoundCurrentQuery,
        deadline: DateTime<Utc>,
    ) -> Result<ObjectResponse<WardRoundWorkspace>, ApiError> {
        self.load_patient_for_chronicle(ctx, patient).await?;
        Ok(object(
            governed::current(
                self.pool(),
                self.actor(ctx, deadline),
                patient,
                query.admission_case_id,
            )
            .await
            .map_err(map_error)?,
        ))
    }
    pub async fn get(
        &self,
        ctx: &hms_access::RequestContext,
        patient: Uuid,
        id: Uuid,
        deadline: DateTime<Utc>,
    ) -> Result<ObjectResponse<WardRoundDetail>, ApiError> {
        self.load_patient_for_chronicle(ctx, patient).await?;
        Ok(object(
            governed::get(self.pool(), self.actor(ctx, deadline), patient, id)
                .await
                .map_err(map_error)?,
        ))
    }
    pub async fn receipt(
        &self,
        ctx: &hms_access::RequestContext,
        patient: Uuid,
        key: Uuid,
        deadline: DateTime<Utc>,
    ) -> Result<ObjectResponse<WardRoundCommandReceipt>, ApiError> {
        self.load_patient_for_chronicle(ctx, patient).await?;
        Ok(object(
            governed::receipt(self.pool(), self.actor(ctx, deadline), patient, key)
                .await
                .map_err(map_error)?,
        ))
    }
    pub async fn retired(
        &self,
        ctx: &hms_access::RequestContext,
        patient: Uuid,
    ) -> Result<(), ApiError> {
        let (_, decision) = self.load_patient_for_chronicle(ctx, patient).await?;
        self.require_write(ctx, &decision)?;
        Err(ApiError::conflict(
            "ward_round_retired",
            "Ward Round writes are retired. Saved records are read-only.",
        ))
    }

    async fn load_patient_for_chronicle(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
    ) -> Result<(PatientRecord, ClinicalPatientAccessDecision), ApiError> {
        if !ctx.has_patient_visibility(hms_domain::auth::PatientDataVisibility::FullClinical) {
            return Err(ApiError::forbidden(
                "patient_access_denied",
                "Full clinical visibility is required to review a Ward Round narrative.",
            ));
        }
        let patient = hms_db::patients::get_patient(self.pool(), self.facility_id(), patient_id)
            .await
            .map_err(|_| ApiError::conflict("patient_load_failed", "Patient could not be loaded."))?
            .ok_or_else(|| ApiError::not_found("patient_not_found", "Patient was not found."))?;
        hms_access::require_patient_demographics_access(ctx, &patient).map_err(|_| {
            ApiError::forbidden(
                "patient_access_denied",
                "You do not have access to this patient Chronicle.",
            )
        })?;
        let now = Utc::now();
        let evidence: ClinicalPatientAccessEvidence =
            hms_db::auth::clinical_patient_access_evidence(
                self.pool(),
                self.facility_id(),
                ctx.user_id,
                patient.id,
                now,
            )
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "patient_access_check_failed",
                    "Patient access could not be checked.",
                )
            })?;
        let decision = hms_access::evaluate_clinical_patient_access(ctx, &patient, &evidence, now)
            .map_err(|_| {
                ApiError::forbidden(
                    "patient_access_denied",
                    "You do not have access to this patient Chronicle.",
                )
            })?;
        Ok((patient, decision))
    }

    fn require_write(
        &self,
        ctx: &hms_access::RequestContext,
        decision: &ClinicalPatientAccessDecision,
    ) -> Result<(), ApiError> {
        if decision.read_only {
            return Err(ApiError::forbidden(
                "chronicle_read_only",
                "Patient Chronicle is read-only for this request.",
            ));
        }
        hms_access::require_clinical_write_access(ctx, self.facility_id()).map_err(|_| {
            ApiError::forbidden(
                "permission_denied",
                "You do not have permission to write Patient Chronicle records.",
            )
        })
    }
}
impl AppState {
    pub fn ward_rounds_service(&self) -> WardRoundsService {
        WardRoundsService::new(self.clone())
    }
}
fn map_error(error: anyhow::Error) -> ApiError {
    if let Some(error) = ApiError::network_publication(&error) {
        return error;
    }
    use hms_db::clinical::prescription_courses::PrescriptionCourseError;
    if matches!(
        error.downcast_ref::<PrescriptionCourseError>(),
        Some(PrescriptionCourseError::InvalidActor | PrescriptionCourseError::AuthorizationExpired)
    ) {
        return expired();
    }
    match error.downcast_ref::<WardRoundError>() {
        Some(WardRoundError::NotFound) => ApiError::not_found(
            "ward_round_not_found",
            "The saved round, admission or original request was not found.",
        ),
        Some(WardRoundError::InvalidInput) => ApiError::bad_request(
            "invalid_ward_round",
            "The saved record reference is invalid.",
        ),
        Some(WardRoundError::PermissionDenied | WardRoundError::PatientDenied) => {
            ApiError::forbidden(
                "ward_round_access_denied",
                "Current full clinical access is required.",
            )
        }
        Some(WardRoundError::FeatureDisabled) => ApiError::forbidden(
            "feature_disabled",
            "A required clinical feature is not enabled.",
        ),
        Some(WardRoundError::AuthorityExpired) => expired(),
        Some(WardRoundError::ContextChanged) => ApiError::conflict(
            "ward_round_context_changed",
            "The selected admission or ward has changed.",
        ),
        Some(WardRoundError::SourceChanged) => ApiError::conflict(
            "ward_round_source_changed",
            "The saved record changed. Reload to review it.",
        ),
        Some(WardRoundError::DraftReviewRequired) => ApiError::conflict(
            "ward_round_draft_review_required",
            "The preserved action evidence could not be confirmed.",
        ),
        _ => ApiError::conflict(
            "ward_round_read_failed",
            "The complete protected Ward Round could not be loaded.",
        ),
    }
}

fn expired() -> ApiError {
    ApiError::forbidden(
        "ward_round_authorization_expired",
        "Refresh current access before reviewing this record.",
    )
}
