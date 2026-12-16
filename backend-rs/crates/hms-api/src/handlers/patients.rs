use axum::extract::{rejection::JsonRejection, Path, Query, State};
use axum::http::header::{HeaderName, CACHE_CONTROL};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::Json;
use hms_domain::auth::{
    BreakGlassGrant, CurrentBreakGlassStatus, EndBreakGlassGrantsResponse,
    StartBreakGlassGrantRequest,
};
use hms_domain::clinical::PatientChronicleSummary;
use hms_domain::patients::{
    CreatePatientRequest, PatientContactDetails, PatientContextListGetQuery,
    PatientContextListItem, PatientContextListQuery, PatientCurrentContexts, PatientDetail,
    PatientIdentityLookupRequest, PatientIdentityLookupResponse, PatientListGetQuery,
    PatientListItem, PatientListQuery, PatientRegistrationValidationRule,
    UpdatePatientContactDetailsRequest, UpdatePatientRequest,
};
use uuid::Uuid;

use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::RequestContext;
use crate::response::{ListResponse, ObjectResponse};
use crate::services::patients::{
    ChronicleTimelineQuery, PatientChronicleStartup, PatientChronicleTimelineEntry,
};
use crate::state::AppState;

type ContactDetailsResponse = (
    [(HeaderName, &'static str); 1],
    Json<ObjectResponse<PatientContactDetails>>,
);

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}/contact-details",
    operation_id = "getPatientContactDetails",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    responses(
        (status = 200, description = "Current patient contact details", body = ObjectResponse<PatientContactDetails>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse),
        (status = 409, description = "Contact details unavailable", body = ApiErrorResponse)
    )
)]
pub async fn get_patient_contact_details(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<ContactDetailsResponse, ApiError> {
    let result = state
        .patients_service()
        .get_contact_details(&user, id)
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(result)))
}

#[utoipa::path(
    patch,
    path = "/api/v2/patients/{id}/contact-details",
    operation_id = "patchPatientContactDetails",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    request_body = UpdatePatientContactDetailsRequest,
    responses(
        (status = 200, description = "Saved patient contact details", body = ObjectResponse<PatientContactDetails>),
        (status = 400, description = "Invalid contact details", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse),
        (status = 409, description = "Contact details changed or the update was unconfirmed", body = ApiErrorResponse)
    )
)]
pub async fn update_patient_contact_details(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    payload: Result<Json<UpdatePatientContactDetailsRequest>, JsonRejection>,
) -> Result<ContactDetailsResponse, ApiError> {
    let Json(input) = payload
        .map_err(|_| ApiError::bad_request("invalid_request", "Review the contact details."))?;
    let result = state
        .patients_service()
        .update_contact_details(&user, id, input)
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(result)))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients",
    operation_id = "getPatients",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(PatientListGetQuery),
    responses(
        (status = 200, description = "Patient registry list", body = ListResponse<PatientListItem>),
        (status = 304, description = "Not modified"),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse)
    )
)]
pub async fn list_patients(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    headers: HeaderMap,
    Query(query): Query<PatientListGetQuery>,
) -> Result<Response, ApiError> {
    let patients = state
        .patients_service()
        .list_patients(&user, query.into())
        .await?;
    Ok(patients.into_response_for(&headers))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/search",
    operation_id = "postPatientsSearch",
    tag = "patients",
    security(("bearerAuth" = [])),
    request_body = PatientListQuery,
    responses(
        (status = 200, description = "Patient registry search", body = ListResponse<PatientListItem>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse)
    )
)]
pub async fn search_patients(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<PatientListQuery>,
) -> Result<Response, ApiError> {
    let patients = state.patients_service().list_patients(&user, query).await?;
    Ok(patients.into_uncached_response())
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/context",
    operation_id = "getPatientContextList",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(PatientContextListGetQuery),
    responses(
        (status = 200, description = "Current user's context patients", body = ListResponse<PatientContextListItem>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse)
    )
)]
pub async fn list_context_patients(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<PatientContextListGetQuery>,
) -> Result<Json<ListResponse<PatientContextListItem>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .list_context_patients(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/context/search",
    operation_id = "postPatientContextSearch",
    tag = "patients",
    security(("bearerAuth" = [])),
    request_body = PatientContextListQuery,
    responses(
        (status = 200, description = "Current user's context patient search", body = ListResponse<PatientContextListItem>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse)
    )
)]
pub async fn search_context_patients(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<PatientContextListQuery>,
) -> Result<Json<ListResponse<PatientContextListItem>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .list_context_patients(&user, query)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/validation-rules",
    operation_id = "getPatientValidationRules",
    tag = "patients",
    security(("bearerAuth" = [])),
    responses(
        (status = 200, description = "Patient registration validation rules", body = ListResponse<PatientRegistrationValidationRule>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Permission denied", body = ApiErrorResponse)
    )
)]
pub async fn list_patient_validation_rules(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ListResponse<PatientRegistrationValidationRule>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .list_patient_validation_rules(&user)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/identity/lookup",
    operation_id = "postPatientIdentityLookup",
    tag = "patients",
    security(("bearerAuth" = [])),
    request_body = PatientIdentityLookupRequest,
    responses(
        (status = 200, description = "Patient identity lookup candidates", body = ObjectResponse<PatientIdentityLookupResponse>),
        (status = 400, description = "Invalid identity lookup", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse)
    )
)]
pub async fn lookup_identity(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<PatientIdentityLookupRequest>,
) -> Result<Json<ObjectResponse<PatientIdentityLookupResponse>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .lookup_identity(&user, payload)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/identity/lookups/{lookup_id}",
    operation_id = "getPatientIdentityLookup",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("lookup_id" = Uuid, Path, description = "Opaque patient identity lookup session id")),
    responses(
        (status = 200, description = "Patient identity lookup candidates", body = ObjectResponse<PatientIdentityLookupResponse>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Lookup session expired or not found", body = ApiErrorResponse)
    )
)]
pub async fn get_identity_lookup(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(lookup_id): Path<Uuid>,
) -> Result<Json<ObjectResponse<PatientIdentityLookupResponse>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .get_identity_lookup(&user, lookup_id)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients",
    operation_id = "postPatients",
    tag = "patients",
    security(("bearerAuth" = [])),
    request_body = CreatePatientRequest,
    responses(
        (status = 200, description = "Patient created", body = ObjectResponse<PatientDetail>),
        (status = 400, description = "Invalid patient request", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Permission denied", body = ApiErrorResponse)
    )
)]
pub async fn create_patient(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreatePatientRequest>,
) -> Result<Json<ObjectResponse<PatientDetail>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .create_patient(&user, payload)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}",
    operation_id = "getPatientById",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    responses(
        (status = 200, description = "Patient detail", body = ObjectResponse<PatientDetail>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn get_patient(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<PatientDetail>>, ApiError> {
    Ok(Json(state.patients_service().get_patient(&user, id).await?))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}/current-contexts",
    operation_id = "getPatientCurrentContexts",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    responses(
        (status = 200, description = "Current care contexts for a patient", body = ObjectResponse<PatientCurrentContexts>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn get_current_contexts(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<PatientCurrentContexts>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .get_current_contexts(&user, id)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}/chronicle",
    operation_id = "getPatientChronicle",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id"), ChronicleTimelineQuery),
    responses(
        (status = 200, description = "Shaped Patient Chronicle startup", body = ObjectResponse<PatientChronicleStartup>),
        (status = 304, description = "Not modified"),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn get_patient_chronicle(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<ChronicleTimelineQuery>,
) -> Result<Response, ApiError> {
    let startup = state
        .patients_service()
        .get_patient_chronicle(&user, id, query)
        .await?;
    Ok(startup.response.into_response_for(&headers))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}/chronicle/timeline",
    operation_id = "getPatientChronicleTimeline",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id"), ChronicleTimelineQuery),
    responses(
        (status = 200, description = "Patient Chronicle timeline page", body = ListResponse<PatientChronicleTimelineEntry>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn list_patient_chronicle_timeline(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Query(query): Query<ChronicleTimelineQuery>,
) -> Result<Json<ListResponse<PatientChronicleTimelineEntry>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .list_patient_chronicle_timeline(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}/chronicle/print",
    operation_id = "getPatientChroniclePrint",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    responses(
        (status = 200, description = "Printable Patient Chronicle summary", body = ObjectResponse<PatientChronicleSummary>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn get_patient_chronicle_print(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<PatientChronicleSummary>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .get_patient_chronicle_summary(&user, id)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/{id}/break-glass",
    operation_id = "postPatientBreakGlass",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    request_body = StartBreakGlassGrantRequest,
    responses(
        (status = 200, description = "Break-glass grant opened", body = ObjectResponse<BreakGlassGrant>),
        (status = 400, description = "Invalid break-glass request", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Break-glass denied", body = ApiErrorResponse),
        (status = 409, description = "Break-glass grant could not be opened", body = ApiErrorResponse)
    )
)]
pub async fn start_break_glass_grant(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<StartBreakGlassGrantRequest>,
) -> Result<Json<ObjectResponse<BreakGlassGrant>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .start_break_glass_grant(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{id}/break-glass",
    operation_id = "getPatientBreakGlass",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    responses(
        (status = 200, description = "Current actor's emergency grant status", body = ObjectResponse<CurrentBreakGlassStatus>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Dedicated permission and patient identity access required", body = ApiErrorResponse),
        (status = 404, description = "Patient not found in this facility", body = ApiErrorResponse),
        (status = 409, description = "Grant status unavailable", body = ApiErrorResponse)
    )
)]
pub async fn current_break_glass_status(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<CurrentBreakGlassStatus>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .current_break_glass_status(&user, id)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/{id}/break-glass/end",
    operation_id = "postPatientBreakGlassEnd",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    responses(
        (status = 200, description = "Break-glass grants ended", body = ObjectResponse<EndBreakGlassGrantsResponse>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 409, description = "Break-glass grants could not be ended", body = ApiErrorResponse)
    )
)]
pub async fn end_break_glass_grants(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<EndBreakGlassGrantsResponse>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .end_break_glass_grants(&user, id)
            .await?,
    ))
}

#[utoipa::path(
    patch,
    path = "/api/v2/patients/{id}",
    operation_id = "patchPatientById",
    tag = "patients",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Patient id")),
    request_body = UpdatePatientRequest,
    responses(
        (status = 200, description = "Patient updated", body = ObjectResponse<PatientDetail>),
        (status = 400, description = "Invalid patient request", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Patient access denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn update_patient(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdatePatientRequest>,
) -> Result<Json<ObjectResponse<PatientDetail>>, ApiError> {
    Ok(Json(
        state
            .patients_service()
            .update_patient(&user, id, payload)
            .await?,
    ))
}
