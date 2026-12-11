use axum::extract::{rejection::JsonRejection, Path, Query, State};
use axum::Json;
use hms_domain::care::CursorListQuery;
use hms_domain::consent::{
    ConsentGrantListItem, CreateConsentGrantRequest, CreatePatientConsentGrantRequest,
    PatientConsentCommandReceipt, PatientConsentGrant, RevokePatientConsentGrantRequest,
};
use uuid::Uuid;

use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::RequestContext;
use crate::response::{ListResponse, ObjectResponse};
use crate::state::AppState;

#[utoipa::path(
    get,
    path = "/api/v2/consents",
    operation_id = "getConsents",
    tag = "consent",
    security(("bearerAuth" = [])),
    params(CursorListQuery),
    responses(
        (status = 200, description = "Consent grant list", body = ListResponse<ConsentGrantListItem>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Permission denied", body = ApiErrorResponse)
    )
)]
pub async fn list_consent_grants(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<CursorListQuery>,
) -> Result<Json<ListResponse<ConsentGrantListItem>>, ApiError> {
    Ok(Json(
        state
            .consent_service()
            .list_consent_grants(&user, query)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/consents",
    operation_id = "postConsents",
    tag = "consent",
    security(("bearerAuth" = [])),
    request_body = CreateConsentGrantRequest,
    responses(
        (status = 200, description = "Consent grant created", body = ObjectResponse<ConsentGrantListItem>),
        (status = 400, description = "Invalid consent grant", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Permission denied", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse)
    )
)]
pub async fn create_consent_grant(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    payload: Result<Json<CreateConsentGrantRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<ConsentGrantListItem>>, ApiError> {
    let Json(payload) =
        payload.map_err(|_| ApiError::bad_request("invalid_request", "Request is invalid."))?;
    Ok(Json(
        state
            .consent_service()
            .create_consent_grant(&user, payload)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/consents/{id}/revoke",
    operation_id = "postConsentRevoke",
    tag = "consent",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Consent grant id")),
    responses(
        (status = 200, description = "Current consent grant after the revocation request", body = ObjectResponse<ConsentGrantListItem>),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Permission denied", body = ApiErrorResponse),
        (status = 404, description = "Consent grant not found", body = ApiErrorResponse)
    )
)]
pub async fn revoke_consent_grant(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ConsentGrantListItem>>, ApiError> {
    Ok(Json(
        state
            .consent_service()
            .revoke_consent_grant(&user, id)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/chronicle/consents",
    operation_id = "getPatientConsentGrants",
    tag = "consent",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Authorized patient"), CursorListQuery),
    responses(
        (status = 200, description = "Bounded current consent grants for this patient", body = ListResponse<PatientConsentGrant>),
        (status = 400, description = "Invalid list query", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Current consent and patient authority required", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse),
        (status = 409, description = "Consent read unavailable", body = ApiErrorResponse)
    )
)]
pub async fn list_patient_consent_grants(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(patient_id): Path<Uuid>,
    Query(query): Query<CursorListQuery>,
) -> Result<Json<ListResponse<PatientConsentGrant>>, ApiError> {
    Ok(Json(
        state
            .consent_service()
            .list_patient_consent_grants(&user, patient_id, query)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/{patient_id}/chronicle/consents",
    operation_id = "postPatientConsentGrant",
    tag = "consent",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Authorized patient")),
    request_body = CreatePatientConsentGrantRequest,
    responses(
        (status = 200, description = "Original grant command receipt", body = ObjectResponse<PatientConsentCommandReceipt>),
        (status = 400, description = "Invalid consent grant", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Current consent and patient authority required", body = ApiErrorResponse),
        (status = 404, description = "Patient not found", body = ApiErrorResponse),
        (status = 409, description = "Request reference conflict or unconfirmed write", body = ApiErrorResponse)
    )
)]
pub async fn create_patient_consent_grant(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(patient_id): Path<Uuid>,
    payload: Result<Json<CreatePatientConsentGrantRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<PatientConsentCommandReceipt>>, ApiError> {
    let Json(payload) =
        payload.map_err(|_| ApiError::bad_request("invalid_request", "Request is invalid."))?;
    Ok(Json(
        state
            .consent_service()
            .create_patient_consent_grant(&user, patient_id, payload)
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/{patient_id}/chronicle/consents/{grant_id}/revoke",
    operation_id = "postPatientConsentRevoke",
    tag = "consent",
    security(("bearerAuth" = [])),
    params(
        ("patient_id" = Uuid, Path, description = "Authorized patient"),
        ("grant_id" = Uuid, Path, description = "Exact patient consent grant")
    ),
    request_body = RevokePatientConsentGrantRequest,
    responses(
        (status = 200, description = "Original revocation command receipt", body = ObjectResponse<PatientConsentCommandReceipt>),
        (status = 400, description = "Invalid revocation request", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Current consent and patient authority required", body = ApiErrorResponse),
        (status = 404, description = "Patient or grant not found", body = ApiErrorResponse),
        (status = 409, description = "Request reference conflict or unconfirmed write", body = ApiErrorResponse)
    )
)]
pub async fn revoke_patient_consent_grant(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path((patient_id, grant_id)): Path<(Uuid, Uuid)>,
    payload: Result<Json<RevokePatientConsentGrantRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<PatientConsentCommandReceipt>>, ApiError> {
    let Json(payload) =
        payload.map_err(|_| ApiError::bad_request("invalid_request", "Request is invalid."))?;
    Ok(Json(
        state
            .consent_service()
            .revoke_patient_consent_grant(&user, patient_id, grant_id, payload)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/chronicle/consents/requests/{request_id}",
    operation_id = "getPatientConsentCommandReceipt",
    tag = "consent",
    security(("bearerAuth" = [])),
    params(
        ("patient_id" = Uuid, Path, description = "Authorized patient"),
        ("request_id" = Uuid, Path, description = "Original request reference")
    ),
    responses(
        (status = 200, description = "Immutable original actor and patient scoped receipt", body = ObjectResponse<PatientConsentCommandReceipt>),
        (status = 400, description = "Invalid request reference", body = ApiErrorResponse),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Current consent and patient authority required", body = ApiErrorResponse),
        (status = 404, description = "Patient or receipt not found", body = ApiErrorResponse),
        (status = 409, description = "Consent read unavailable", body = ApiErrorResponse)
    )
)]
pub async fn get_patient_consent_command_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path((patient_id, request_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<ObjectResponse<PatientConsentCommandReceipt>>, ApiError> {
    Ok(Json(
        state
            .consent_service()
            .get_patient_consent_command_receipt(&user, patient_id, request_id)
            .await?,
    ))
}
