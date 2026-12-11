use axum::{
    extract::{
        rejection::{JsonRejection, PathRejection},
        Path, State,
    },
    Json,
};
use hms_domain::clinical_notes::{
    MedicalDischargeSummaryReceipt, SubmitMedicalDischargeSummaryRequest,
};
use uuid::Uuid;

use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::NetworkContext,
    response::ObjectResponse,
    services::ward::medical_discharge_summary as service,
    state::AppState,
};

#[utoipa::path(post,path="/api/v2/discharges/{discharge_case_id}/medical-summary",operation_id="postMedicalDischargeSummary",tag="wards",security(("bearerAuth"=[])),params(("discharge_case_id"=Uuid,Path)),request_body=SubmitMedicalDischargeSummaryRequest,responses((status=200,body=ObjectResponse<MedicalDischargeSummaryReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn submit(
    State(state): State<AppState>,
    proof: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<SubmitMedicalDischargeSummaryRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<MedicalDischargeSummaryReceipt>>, ApiError> {
    let Path(case) = path.map_err(|_| service::invalid())?;
    let Json(input) = input.map_err(|_| service::invalid())?;
    Ok(Json(service::submit(&state, proof, case, input).await?))
}

#[utoipa::path(get,path="/api/v2/discharges/{discharge_case_id}/medical-summary/requests/{request_id}",operation_id="getMedicalDischargeSummaryReceipt",tag="wards",security(("bearerAuth"=[])),params(("discharge_case_id"=Uuid,Path),("request_id"=Uuid,Path)),responses((status=200,body=ObjectResponse<MedicalDischargeSummaryReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    proof: NetworkContext,
    path: Result<Path<(Uuid, Uuid)>, PathRejection>,
) -> Result<Json<ObjectResponse<MedicalDischargeSummaryReceipt>>, ApiError> {
    let Path((case, request)) = path.map_err(|_| service::invalid())?;
    Ok(Json(service::receipt(&state, proof, case, request).await?))
}
