use chrono::{DateTime, Utc};
use hms_domain::care::CursorListQuery;
use hms_domain::deployment::PermissionCode;
use hms_domain::discharge_supply::DischargeListQuery;
use hms_domain::ward::{
    CancelDischargeRequest, CreateDischargeRequest, DischargeBlockerKind,
    DischargeCancellationDetail, DischargeCaseDetail, DischargeCaseListItem,
    DischargeNursingRelease, DischargeStatus, RecordNursingReleaseRequest,
};
use uuid::Uuid;

use super::{common, nursing_access};
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

#[derive(Clone)]
pub struct DischargeCasesService {
    state: AppState,
}

const MAX_BLOCKER_REASON_LEN: usize = 500;
const MAX_NURSING_RELEASE_TEXT_LEN: usize = 2_000;

fn release_actor(
    ctx: &hms_access::RequestContext,
    deadline: DateTime<Utc>,
) -> hms_db::ward::nursing_access::NursingActor {
    let mut actor = nursing_access::actor(ctx, deadline);
    // Authority can expire while the operation is waiting for discharge placement.
    let permission_deadline = |permission| {
        if ctx.has_permission(permission) {
            return Some(deadline);
        }
        ctx.active_authorities
            .iter()
            .filter(|authority| {
                authority.facility_id == ctx.facility_id
                    && authority.permission_code == Some(permission)
                    && authority.scope.covers_facility()
            })
            .map(|authority| authority.ends_at.unwrap_or(deadline))
            .max()
    };
    for permission in [
        PermissionCode::NursingTaskManage,
        PermissionCode::PatientDemographicsView,
    ] {
        if let Some(expires_at) = permission_deadline(permission) {
            actor.valid_until = actor.valid_until.min(expires_at);
        }
    }
    if actor.can_view_all_wards {
        let expires_at = [
            PermissionCode::WardBoardViewAll,
            PermissionCode::AdminStaffManage,
            PermissionCode::AdminAuthorityManage,
        ]
        .into_iter()
        .filter_map(permission_deadline)
        .max();
        if let Some(expires_at) = expires_at {
            actor.valid_until = actor.valid_until.min(expires_at);
        }
    }
    actor
}

impl DischargeCasesService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    pub async fn list_discharges(
        &self,
        ctx: &hms_access::RequestContext,
        query: DischargeListQuery,
    ) -> Result<ListResponse<DischargeCaseListItem>, ApiError> {
        common::require_patient_workflow_access(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        if let Some(admission_id) = query.admission_case_id {
            common::load_admission_for_access(&self.state, ctx, admission_id).await?;
        }
        let page = common::page_request(CursorListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let page_size = page.limit;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::ward::list_discharge_cases(
            self.state.db_pool(),
            self.state.facility_id(),
            query.admission_case_id,
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("discharge_list_failed", "Discharges could not be loaded.")
        })?;

        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.requested_at, item.id)
        }))
    }

    pub async fn get_discharge(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<DischargeCaseDetail>, ApiError> {
        common::require_patient_workflow_access(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        let discharge = hms_db::ward::get_discharge_case_detail(
            self.state.db_pool(),
            self.state.facility_id(),
            id,
        )
        .await
        .map_err(|_| ApiError::conflict("discharge_load_failed", "Discharge could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("discharge_not_found", "Discharge was not found."))?;
        let _patient =
            common::load_patient_for_access(&self.state, ctx, discharge.case.patient_id).await?;
        Ok(object(discharge))
    }

    pub async fn request_discharge(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateDischargeRequest,
    ) -> Result<ObjectResponse<DischargeCaseListItem>, ApiError> {
        common::require_facility_permission(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        let admission =
            common::load_admission_for_access(&self.state, ctx, payload.admission_case_id).await?;
        let care_context = common::validate_care_context(
            &self.state,
            admission.patient_id,
            payload.encounter_id,
            payload.visit_id,
        )
        .await?;
        if let (Some(existing), Some(supplied)) =
            (admission.encounter_id, care_context.encounter_id)
        {
            if existing != supplied {
                return Err(ApiError::bad_request(
                    "invalid_encounter",
                    "Encounter does not belong to the supplied admission.",
                ));
            }
        }
        if let (Some(existing), Some(supplied)) = (admission.visit_id, care_context.visit_id) {
            if existing != supplied {
                return Err(ApiError::bad_request(
                    "invalid_visit",
                    "Visit does not belong to the supplied admission.",
                ));
            }
        }
        let discharge = hms_db::ward::request_discharge(
            self.state.db_pool(),
            Uuid::new_v4(),
            self.state.facility_id(),
            &admission,
            care_context.encounter_id,
            care_context.visit_id,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "discharge_create_failed",
                "Discharge could not be requested.",
            )
        })?;

        self.state.invalidate_ward_board_cache();
        self.state.invalidate_patient_list_cache();
        self.state.invalidate_patient_chronicle_cache();
        Ok(object(discharge))
    }

    pub async fn cancel_discharge(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: CancelDischargeRequest,
        deadline: DateTime<Utc>,
    ) -> Result<ObjectResponse<DischargeCaseListItem>, ApiError> {
        common::require_facility_permission(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        common::validate_optional_text(
            payload.reason.as_deref(),
            common::MAX_DISCHARGE_REASON_LEN,
        )?;
        if payload
            .reason
            .as_deref()
            .is_some_and(|reason| reason.contains('\0'))
        {
            return Err(ApiError::bad_request(
                "invalid_text",
                "The cancellation reason contains an unsupported character.",
            ));
        }
        validate_cancellation_revision(payload.expected_cancellation_revision)?;
        validate_placement_revision(payload.expected_placement_revision)?;
        let existing = self.load_cancellation_scope(ctx, id).await?;
        if existing.status == DischargeStatus::Completed {
            return Err(ApiError::conflict(
                "discharge_cancel_invalid_status",
                "Completed discharges cannot be cancelled.",
            ));
        }
        let discharge = hms_db::ward::cancel_discharge_authorized(
            self.state.db_pool(),
            self.reviewed_closure_actor(ctx, deadline),
            hms_db::ward::DischargeCancellationCommand {
                discharge_case_id: id,
                admission_case_id: existing.admission_case_id,
                patient_id: existing.patient_id,
                reason: payload.reason.as_deref(),
                expected_revision: payload.expected_cancellation_revision,
                expected_placement_revision: payload.expected_placement_revision,
            },
        )
        .await
        .map_err(|error| {
            if error.is::<hms_db::ward::DischargeCancellationContextChanged>() {
                return ApiError::conflict(
                    "discharge_cancellation_context_changed",
                    "The discharge request changed. Review its current status before cancelling.",
                );
            }
            if error.is::<hms_db::ward::DischargePlacementContextChanged>() {
                return placement_context_changed();
            }
            if error.is::<hms_db::ward::DischargeAdmissionNotPending>() {
                return ApiError::conflict(
                    "discharge_cancel_invalid_status",
                    "The admission is no longer pending discharge.",
                );
            }
            if let Some(publication_error) = ApiError::network_publication(&error) {
                return publication_error;
            }
            if error.is::<hms_db::ward::admission_advisories::AdvisoryError>()
                || error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>()
            {
                return super::admission_advisories::map_error(error, true);
            }
            ApiError::conflict(
                "discharge_cancel_write_unconfirmed",
                "Discharge cancellation could not be confirmed. Check its current status before trying again.",
            )
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "discharge_cancel_invalid_status",
                "Discharge could not be cancelled in its current state.",
            )
        })?;

        self.state.invalidate_ward_board_cache();
        self.state.invalidate_patient_list_cache();
        self.state.invalidate_patient_chronicle_cache();
        Ok(object(discharge))
    }

    pub async fn get_discharge_cancellation(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        deadline: DateTime<Utc>,
    ) -> Result<ObjectResponse<DischargeCancellationDetail>, ApiError> {
        common::require_facility_permission(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        let scope = self.load_cancellation_scope(ctx, id).await?;
        let detail = hms_db::ward::get_discharge_cancellation(
            self.state.db_pool(),
            self.reviewed_closure_actor(ctx, deadline),
            id,
            scope.patient_id,
        )
        .await
        .map_err(|error| super::admission_advisories::map_error(error, false))?
        .ok_or_else(|| ApiError::not_found("discharge_not_found", "Discharge was not found."))?;
        Ok(object(detail))
    }

    async fn load_cancellation_scope(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<hms_db::ward::DischargeCancellationScope, ApiError> {
        let scope = hms_db::ward::get_discharge_cancellation_scope(
            self.state.db_pool(),
            self.state.facility_id(),
            id,
        )
        .await
        .map_err(|_| ApiError::conflict("discharge_load_failed", "Discharge could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("discharge_not_found", "Discharge was not found."))?;
        common::load_patient_for_access(&self.state, ctx, scope.patient_id).await?;
        Ok(scope)
    }

    fn reviewed_closure_actor(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
    ) -> hms_db::ward::admission_advisories::AdmissionClosureActor {
        let facility_id = self.state.facility_id();
        let mut actor = super::admission_advisories::closure_actor(ctx, facility_id, deadline);
        for permission in [
            PermissionCode::AdmissionManage,
            PermissionCode::PatientDemographicsView,
        ] {
            if ctx.has_permission(permission) {
                continue;
            }
            if let Some(expires_at) = ctx
                .active_authorities
                .iter()
                .filter(|authority| {
                    authority.facility_id == facility_id
                        && authority.permission_code == Some(permission)
                        && authority.scope.covers_facility()
                })
                .map(|authority| authority.ends_at.unwrap_or(deadline))
                .max()
            {
                actor.authorization.valid_until = actor.authorization.valid_until.min(expires_at);
            }
        }
        actor
    }

    pub async fn get_admission_nursing_release(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        admission_id: Uuid,
    ) -> Result<ObjectResponse<DischargeNursingRelease>, ApiError> {
        nursing_access::require(ctx, self.state.facility_id(), true)?;
        let admission = common::load_admission_for_access(&self.state, ctx, admission_id).await?;
        let release = hms_db::ward::read_admission_nursing_release(
            self.state.db_pool(),
            release_actor(ctx, deadline),
            admission_id,
            admission.patient_id,
            admission.ward_id,
        )
        .await
        .map_err(|error| nursing_access::error(error, false))?
        .ok_or_else(|| ApiError::not_found("discharge_not_found", "Discharge was not found."))?;
        Ok(object(release))
    }

    pub async fn record_nursing_release(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        id: Uuid,
        payload: RecordNursingReleaseRequest,
    ) -> Result<ObjectResponse<DischargeCaseListItem>, ApiError> {
        nursing_access::require(ctx, self.state.facility_id(), true)?;
        let education = common::normalize_required_text(
            Some(payload.education),
            "education",
            MAX_NURSING_RELEASE_TEXT_LEN,
        )?;
        let instructions = common::normalize_required_text(
            Some(payload.instructions),
            "instructions",
            MAX_NURSING_RELEASE_TEXT_LEN,
        )?;
        let mut target = hms_db::ward::nursing_release_target(
            self.state.db_pool(),
            self.state.facility_id(),
            id,
        )
        .await
        .map_err(|error| nursing_access::error(error, false))?
        .ok_or_else(|| ApiError::not_found("discharge_not_found", "Discharge was not found."))?;
        common::load_patient_for_access(&self.state, ctx, target.patient_id).await?;
        target.ward_id = payload.expected_ward_id.unwrap_or(target.ward_id);
        let discharge = hms_db::ward::record_nursing_release_authorized(
            self.state.db_pool(),
            release_actor(ctx, deadline),
            target,
            education,
            instructions,
        )
        .await
        .map_err(|error| {
            if error.is::<hms_db::ward::NursingReleaseAlreadyRecorded>() {
                return ApiError::conflict(
                    "discharge_nursing_release_already_recorded",
                    "Nursing release is already recorded for this discharge.",
                );
            }
            nursing_access::error(error, true)
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "discharge_nursing_release_invalid_status",
                "Nursing release could not be recorded for this discharge.",
            )
        })?;

        self.state.invalidate_ward_board_cache();
        self.state.invalidate_patient_chronicle_cache();
        Ok(object(discharge))
    }

    pub async fn hold_blocker(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        blocker_type: DischargeBlockerKind,
        reason: String,
    ) -> Result<ObjectResponse<DischargeCaseListItem>, ApiError> {
        common::require_facility_permission(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        if !matches!(
            blocker_type,
            DischargeBlockerKind::BillingClearance | DischargeBlockerKind::PharmacyClearance
        ) {
            return Err(ApiError::bad_request(
                "invalid_discharge_blocker_hold",
                "Only billing and pharmacy blockers can be held.",
            ));
        }
        let reason =
            common::normalize_required_text(Some(reason), "reason", MAX_BLOCKER_REASON_LEN)?;
        let existing =
            hms_db::ward::get_discharge_case(self.state.db_pool(), self.state.facility_id(), id)
                .await
                .map_err(|_| {
                    ApiError::conflict("discharge_load_failed", "Discharge could not be loaded.")
                })?
                .ok_or_else(|| {
                    ApiError::not_found("discharge_not_found", "Discharge was not found.")
                })?;
        let _patient =
            common::load_patient_for_access(&self.state, ctx, existing.patient_id).await?;
        let discharge = hms_db::ward::hold_discharge_blocker(
            self.state.db_pool(),
            self.state.facility_id(),
            id,
            blocker_type,
            reason,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "discharge_blocker_hold_failed",
                "Blocker could not be held.",
            )
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "discharge_blocker_hold_invalid_status",
                "Blocker could not be held for this discharge.",
            )
        })?;

        Ok(object(discharge))
    }

    pub async fn override_blocker(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        blocker_type: DischargeBlockerKind,
        reason: String,
        expected_billing_revision: Option<String>,
    ) -> Result<ObjectResponse<DischargeCaseListItem>, ApiError> {
        hms_access::require_high_risk_facility_permission(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
            Utc::now(),
        )?;
        if blocker_type == DischargeBlockerKind::BillingClearance {
            hms_access::require_billing_access(
                ctx,
                self.state.facility_id(),
                PermissionCode::BillingManage,
            )
            .map_err(|_| {
                ApiError::forbidden("permission_denied", "Billing approval is required.")
            })?;
            if !expected_billing_revision
                .as_ref()
                .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err(ApiError::bad_request(
                    "billing_review_required",
                    "Review the current discharge balance first.",
                ));
            }
        } else if expected_billing_revision.is_some() {
            return Err(ApiError::bad_request(
                "invalid_billing_review",
                "Only billing exceptions accept a balance review.",
            ));
        }
        let reason =
            common::normalize_required_text(Some(reason), "reason", MAX_BLOCKER_REASON_LEN)?;
        let existing =
            hms_db::ward::get_discharge_case(self.state.db_pool(), self.state.facility_id(), id)
                .await
                .map_err(|_| {
                    ApiError::conflict("discharge_load_failed", "Discharge could not be loaded.")
                })?
                .ok_or_else(|| {
                    ApiError::not_found("discharge_not_found", "Discharge was not found.")
                })?;
        let _patient =
            common::load_patient_for_access(&self.state, ctx, existing.patient_id).await?;
        let discharge = hms_db::ward::override_discharge_blocker_authorized(
            self.state.db_pool(),
            self.state.facility_id(),
            id,
            blocker_type,
            reason,
            ctx.user_id,
            ctx.reauth.verified_at.unwrap_or_else(Utc::now),
            expected_billing_revision,
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            ApiError::conflict(
                "discharge_blocker_override_write_unconfirmed",
                "Blocker override could not be confirmed. Review the saved discharge before trying again.",
            )
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "discharge_blocker_override_invalid_status",
                "Blocker could not be overridden for this discharge.",
            )
        })?;

        Ok(object(discharge))
    }

    pub async fn complete_discharge(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        deadline: DateTime<Utc>,
        expected_cancellation_revision: Option<i64>,
        expected_placement_revision: Option<i64>,
    ) -> Result<ObjectResponse<DischargeCaseListItem>, ApiError> {
        common::require_patient_workflow_access(
            ctx,
            self.state.facility_id(),
            PermissionCode::AdmissionManage,
        )?;
        validate_cancellation_revision(expected_cancellation_revision)?;
        validate_placement_revision(expected_placement_revision)?;
        let existing =
            hms_db::ward::get_discharge_case(self.state.db_pool(), self.state.facility_id(), id)
                .await
                .map_err(|_| {
                    ApiError::conflict("discharge_load_failed", "Discharge could not be loaded.")
                })?
                .ok_or_else(|| {
                    ApiError::not_found("discharge_not_found", "Discharge was not found.")
                })?;
        let _patient =
            common::load_patient_for_access(&self.state, ctx, existing.patient_id).await?;
        let discharge = hms_db::ward::complete_discharge_reviewed(
            self.state.db_pool(),
            self.reviewed_closure_actor(ctx, deadline),
            id,
            expected_cancellation_revision,
            expected_placement_revision,
        )
        .await
        .map_err(|error| {
            if error.is::<hms_db::ward::DischargeCancellationContextChanged>() {
                return ApiError::conflict(
                    "discharge_cancellation_context_changed",
                    "The discharge request changed. Review its current status before finalizing.",
                );
            }
            if error.is::<hms_db::ward::DischargePlacementContextChanged>() {
                return placement_context_changed();
            }
            if error.is::<hms_db::ward::DischargeAdmissionNotPending>() {
                return ApiError::conflict(
                    "discharge_admission_not_pending",
                    "The admission must be pending discharge before it can be completed.",
                );
            }
            super::admission_advisories::map_error(error, true)
        })?
        .ok_or_else(|| ApiError::not_found("discharge_not_found", "Discharge was not found."))?;

        self.state.invalidate_ward_board_cache();
        self.state.invalidate_patient_list_cache();
        self.state.invalidate_patient_chronicle_cache();
        Ok(object(discharge))
    }
}

fn validate_cancellation_revision(revision: Option<i64>) -> Result<(), ApiError> {
    if revision.is_some_and(|revision| revision < 0) {
        return Err(ApiError::bad_request(
            "invalid_discharge_cancellation_revision",
            "The reviewed cancellation revision is invalid.",
        ));
    }
    Ok(())
}

fn validate_placement_revision(revision: Option<i64>) -> Result<(), ApiError> {
    if revision.is_some_and(|revision| revision < 0) {
        return Err(ApiError::bad_request(
            "invalid_discharge_placement_revision",
            "The reviewed placement revision is invalid.",
        ));
    }
    Ok(())
}

fn placement_context_changed() -> ApiError {
    ApiError::conflict(
        "discharge_placement_context_changed",
        "The admission placement changed. Review the current discharge before continuing.",
    )
}
