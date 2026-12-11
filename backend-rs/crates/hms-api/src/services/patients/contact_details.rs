use hms_access::{require_patient_workflow_access, RequestContext};
use hms_db::clinical::medication_access::MedicationAccessError;
use hms_db::clinical::prescription_courses::{PrescriptionActor, PrescriptionCourseError};
use hms_db::patients::contact_details::{self as db, PatientContactError};
use hms_domain::deployment::PermissionCode;
use hms_domain::patients::{PatientContactDetails, UpdatePatientContactDetailsRequest};
use serde_json::json;
use uuid::Uuid;

use super::PatientsService;
use crate::error::ApiError;
use crate::response::{object, ObjectResponse};
use crate::services::clinical::prescription_courses::authorization;

impl PatientsService {
    pub async fn get_contact_details(
        &self,
        ctx: &RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<PatientContactDetails>, ApiError> {
        let actor = self.contact_details_actor(ctx, PermissionCode::PatientDemographicsView)?;
        let result = db::detail(self.pool(), actor, id)
            .await
            .map_err(|error| contact_error(error, false))?
            .ok_or_else(contact_patient_not_found)?;
        Ok(object(result))
    }

    pub async fn update_contact_details(
        &self,
        ctx: &RequestContext,
        id: Uuid,
        input: UpdatePatientContactDetailsRequest,
    ) -> Result<ObjectResponse<PatientContactDetails>, ApiError> {
        let actor = self.contact_details_actor(ctx, PermissionCode::PatientUpdate)?;
        let input = input.normalize().map_err(|reason| {
            let mut error = ApiError::bad_request("invalid_request", "Review the contact details.");
            error.details = json!({ (reason.field): [reason.message] });
            error
        })?;
        let result = db::update(self.pool(), actor, id, input)
            .await
            .map_err(|error| contact_error(error, true))?
            .ok_or_else(contact_patient_not_found)?;
        Ok(object(result))
    }

    fn contact_details_actor(
        &self,
        ctx: &RequestContext,
        permission: PermissionCode,
    ) -> Result<PrescriptionActor, ApiError> {
        require_patient_workflow_access(ctx, self.facility_id(), permission)?;
        let deadline = ctx.authorization_deadline.ok_or_else(authority_expired)?;
        Ok(PrescriptionActor {
            facility_id: self.facility_id(),
            user_id: ctx.user_id,
            request_id: Some(ctx.request_id.clone()),
            authorization: Some(authorization(ctx, deadline)),
        })
    }
}

fn authority_expired() -> ApiError {
    ApiError::forbidden(
        "patient_contact_authority_required",
        "Current authority for patient contact details is required.",
    )
}

fn contact_patient_not_found() -> ApiError {
    ApiError::not_found("patient_not_found", "Patient was not found.")
}

fn contact_error(error: anyhow::Error, update: bool) -> ApiError {
    if let Some(error) = ApiError::network_publication(&error) {
        return error;
    }
    match error.downcast_ref::<PatientContactError>() {
        Some(PatientContactError::VersionChanged) => {
            return ApiError::conflict(
                "patient_contact_version_conflict",
                "Patient contact details changed. Reload and review them.",
            );
        }
        Some(PatientContactError::AuthorityExpired) => return authority_expired(),
        None => {}
    }
    if error.is::<PrescriptionCourseError>() || error.is::<MedicationAccessError>() {
        return authority_expired();
    }
    if update {
        ApiError::conflict(
            "patient_contact_update_unconfirmed",
            "The contact update could not be confirmed. Reload the saved contact details.",
        )
    } else {
        ApiError::conflict(
            "patient_contact_load_failed",
            "Patient contact details could not be loaded.",
        )
    }
}
