use crate::{
    error::ApiError,
    extractors::NetworkContext,
    response::{object, ObjectResponse},
    services::clinical::prescription_courses::authorization,
    state::AppState,
};
use hms_db::clinical::{
    medical_discharge_summary::{self as db, SubmissionError},
    note_records::{NoteActor, NoteError},
};
use hms_domain::{
    auth::PatientDataVisibility,
    clinical_notes::{MedicalDischargeSummaryReceipt, SubmitMedicalDischargeSummaryRequest},
    deployment::FeatureKey,
};
use uuid::Uuid;

fn actor(state: &AppState, proof: NetworkContext) -> Result<NoteActor, ApiError> {
    let ctx = &proof.context;
    let facility = state.facility_id();
    hms_access::require_feature(ctx, FeatureKey::Admissions)?;
    hms_access::require_chronicle_read_access(ctx, facility)?;
    hms_access::require_clinical_write_access(ctx, facility)?;
    if !ctx.has_patient_visibility(PatientDataVisibility::FullClinical) {
        return Err(denied());
    }
    Ok(NoteActor {
        facility_id: facility,
        user_id: ctx.user_id,
        request_id: Some(ctx.request_id.clone()),
        authorization: authorization(ctx, proof.authorization_deadline),
        can_manage: true,
        override_ownership: false,
    })
}

pub async fn submit(
    state: &AppState,
    proof: NetworkContext,
    case: Uuid,
    input: SubmitMedicalDischargeSummaryRequest,
) -> Result<ObjectResponse<MedicalDischargeSummaryReceipt>, ApiError> {
    let saved = db::submit(state.db_pool(), actor(state, proof)?, case, input)
        .await
        .map_err(error)?;
    state.invalidate_patient_chronicle_cache();
    state.invalidate_ward_board_cache();
    Ok(object(saved))
}

pub async fn receipt(
    state: &AppState,
    proof: NetworkContext,
    case: Uuid,
    request: Uuid,
) -> Result<ObjectResponse<MedicalDischargeSummaryReceipt>, ApiError> {
    Ok(object(
        db::receipt(state.db_pool(), actor(state, proof)?, case, request)
            .await
            .map_err(error)?,
    ))
}

pub fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_medical_discharge_summary",
        "Review the saved summary and its template revision.",
    )
}

fn denied() -> ApiError {
    ApiError::forbidden(
        "medical_discharge_summary_author_required",
        "Current full clinical access and the original practitioner author are required.",
    )
}

fn error(source: anyhow::Error) -> ApiError {
    if let Some(error) = ApiError::network_publication(&source) {
        return error;
    }
    if source.is::<NoteError>() {
        return denied();
    }
    match source.downcast_ref() {
        Some(SubmissionError::Invalid) => invalid(),
        Some(SubmissionError::AuthorRequired) => denied(),
        Some(SubmissionError::NotFound) => ApiError::not_found(
            "medical_discharge_summary_not_found",
            "The medical discharge summary or saved submission was not found.",
        ),
        Some(SubmissionError::SourceChanged) => ApiError::conflict(
            "medical_discharge_summary_source_changed",
            "The saved summary or its template has changed. Review the current version.",
        ),
        Some(SubmissionError::CaseNotPending) => ApiError::conflict(
            "medical_discharge_summary_case_not_pending",
            "This discharge is no longer pending.",
        ),
        Some(SubmissionError::AlreadySubmitted) => ApiError::conflict(
            "medical_discharge_summary_already_submitted",
            "A medical discharge summary has already been submitted.",
        ),
        None => ApiError::conflict(
            "medical_discharge_summary_unconfirmed",
            "The submission could not be confirmed. Check the saved request before trying again.",
        ),
    }
}
