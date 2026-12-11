use hms_db::care::lifecycle::{CareActor, CareLifecycleError};
use hms_db::care::triage_handoff::{self as db, HandoffError};
use hms_domain::care::{
    TriageClinicHandoffOriginalReceipt, TriageClinicHandoffReceipt, TriageClinicHandoffRequest,
};
use hms_domain::deployment::FeatureKey;

use super::*;

impl CareService {
    pub async fn get_triage_clinic_handoff(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<Option<TriageClinicHandoffReceipt>>, ApiError> {
        let (triage, booking, patient) = self.triage_handoff_access(ctx, id).await?;
        Ok(object(
            db::current(self.pool(), triage, booking, id, patient)
                .await
                .map_err(|error| handoff_error(error, false))?,
        ))
    }

    pub async fn get_triage_clinic_handoff_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        client_request_id: Uuid,
    ) -> Result<ObjectResponse<TriageClinicHandoffOriginalReceipt>, ApiError> {
        let (triage, booking, patient) = self.triage_handoff_access(ctx, id).await?;
        let receipt = db::receipt(self.pool(), triage, booking, id, patient, client_request_id)
            .await
            .map_err(|error| handoff_error(error, false))?
            .ok_or_else(|| {
                ApiError::not_found(
                    "triage_handoff_receipt_not_found",
                    "The original handoff receipt was not found.",
                )
            })?;
        Ok(object(receipt))
    }

    pub async fn book_triage_clinic_handoff(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: TriageClinicHandoffRequest,
    ) -> Result<ObjectResponse<TriageClinicHandoffReceipt>, ApiError> {
        let (triage, booking, patient) = self.triage_handoff_access(ctx, id).await?;
        Ok(object(
            db::book(self.pool(), triage, booking, id, patient, payload)
                .await
                .map_err(|error| handoff_error(error, true))?,
        ))
    }

    async fn triage_handoff_access(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<(CareActor, CareActor, Uuid), ApiError> {
        for permission in [
            PermissionCode::NursingTaskManage,
            PermissionCode::AppointmentManage,
        ] {
            require_action_permission(ctx, self.facility_id(), permission)?;
        }
        for feature in [
            FeatureKey::Nursing,
            FeatureKey::Appointments,
            FeatureKey::Encounters,
        ] {
            hms_access::require_feature(ctx, feature)?;
        }
        let mut triage_actor = care_actor(ctx, PermissionCode::NursingTaskManage)?;
        triage_actor.feature = FeatureKey::Nursing;
        let booking_actor = care_actor(ctx, PermissionCode::AppointmentManage)?;
        let triage = load_triage_for_access(&self.state, ctx, id).await?;
        Ok((triage_actor, booking_actor, triage.patient_id))
    }
}

fn handoff_error(error: anyhow::Error, write: bool) -> ApiError {
    if let Some(error) = ApiError::network_publication(&error) {
        return error;
    }
    if error.is::<hms_db::care::BookingRejection>() {
        return ApiError::conflict(
            "triage_handoff_booking_unavailable",
            "The selected appointment could not be booked. Review the available times.",
        );
    }
    if let Some(error) = error.downcast_ref::<HandoffError>() {
        return match error {
            HandoffError::NotFound => {
                ApiError::not_found("triage_not_found", "Triage item was not found.")
            }
            HandoffError::Unavailable => ApiError::forbidden(
                "triage_handoff_access_denied",
                "Current triage and appointment access is required.",
            ),
            HandoffError::SourceChanged => ApiError::conflict(
                "triage_handoff_source_changed",
                "The triage or appointment context changed. Refresh before booking.",
            ),
            HandoffError::InvalidBooking => ApiError::bad_request(
                "invalid_triage_handoff",
                "Review the clinic, service, time and booking details.",
            ),
            HandoffError::AlreadyBooked => ApiError::conflict(
                "triage_handoff_already_booked",
                "This triage already has a linked appointment.",
            ),
            HandoffError::RequestConflict => ApiError::conflict(
                "triage_handoff_request_conflict",
                "This request reference belongs to another handoff.",
            ),
        };
    }
    if let Some(error) = error.downcast_ref::<CareLifecycleError>() {
        return match error {
            CareLifecycleError::Unavailable => ApiError::forbidden(
                "triage_handoff_access_denied",
                "Current triage and appointment access is required.",
            ),
            CareLifecycleError::NotFound => {
                ApiError::not_found("triage_not_found", "Triage item was not found.")
            }
            _ => ApiError::conflict(
                "triage_handoff_source_changed",
                "The triage or appointment context changed. Refresh before booking.",
            ),
        };
    }
    if write {
        ApiError::conflict("triage_handoff_write_unconfirmed", "The booking outcome could not be confirmed. Review the existing handoff before trying again.")
    } else {
        ApiError::conflict(
            "triage_handoff_read_failed",
            "The triage handoff could not be confirmed. Refresh and try again.",
        )
    }
}
