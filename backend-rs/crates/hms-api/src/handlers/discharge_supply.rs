use axum::{
    extract::{
        rejection::{JsonRejection, PathRejection, QueryRejection},
        Path, Query, State,
    },
    Json,
};
use hms_domain::discharge_supply::*;
use uuid::Uuid;

use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::NetworkContext,
    response::{ListResponse, ObjectResponse},
    services::discharge_supply::{invalid, DischargeSupplyService},
    state::AppState,
};

#[utoipa::path(get,path="/api/v2/discharges/{discharge_case_id}/take-home",operation_id="getDischargeTakeHomePrescriptions",tag="wards",security(("bearerAuth"=[])),params(("discharge_case_id"=Uuid,Path),("cursor"=Option<String>,Query),("limit"=Option<u8>,Query)),responses((status=200,body=ListResponse<DischargeSupplyItem>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn clinical_list(
    State(state): State<AppState>,
    proof: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<DischargeSupplyQueueQuery>, QueryRejection>,
) -> Result<Json<ListResponse<DischargeSupplyItem>>, ApiError> {
    let Path(discharge) = path.map_err(|_| invalid())?;
    let Query(query) = query.map_err(|_| invalid())?;
    Ok(Json(
        DischargeSupplyService::new(state)
            .clinical_list(proof, discharge, query)
            .await?,
    ))
}

#[utoipa::path(post,path="/api/v2/discharges/{discharge_case_id}/take-home/{prescription_id}/review",operation_id="postReviewDischargeTakeHomePrescription",tag="wards",security(("bearerAuth"=[])),params(("discharge_case_id"=Uuid,Path),("prescription_id"=Uuid,Path)),request_body=ReviewDischargeSupplyRequest,responses((status=200,body=ObjectResponse<DischargeSupplyOrderReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn review(
    State(state): State<AppState>,
    proof: NetworkContext,
    path: Result<Path<(Uuid, Uuid)>, PathRejection>,
    payload: Result<Json<ReviewDischargeSupplyRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<DischargeSupplyOrderReceipt>>, ApiError> {
    let Path((discharge, prescription)) = path.map_err(|_| invalid())?;
    let Json(payload) = payload.map_err(|_| invalid())?;
    Ok(Json(
        DischargeSupplyService::new(state)
            .review(proof, discharge, prescription, payload)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/pharmacy/discharge-supply",operation_id="getPharmacyDischargeSupplyQueue",tag="pharmacy",security(("bearerAuth"=[])),params(DischargeSupplyQueueQuery),responses((status=200,body=ListResponse<DischargeSupplyItem>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn pharmacy_queue(
    State(state): State<AppState>,
    proof: NetworkContext,
    query: Result<Query<DischargeSupplyQueueQuery>, QueryRejection>,
) -> Result<Json<ListResponse<DischargeSupplyItem>>, ApiError> {
    let Query(query) = query.map_err(|_| invalid())?;
    Ok(Json(
        DischargeSupplyService::new(state)
            .pharmacy_queue(proof, query)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/pharmacy/discharge-supply/issue-requests/{request_id}",operation_id="getPharmacyDischargeSupplyIssueReceipt",tag="pharmacy",security(("bearerAuth"=[])),params(("request_id"=Uuid,Path)),responses((status=200,body=ObjectResponse<DischargeSupplyOriginalIssue>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn original_issue(
    State(state): State<AppState>,
    proof: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<DischargeSupplyOriginalIssue>>, ApiError> {
    let Path(request) = path.map_err(|_| invalid())?;
    Ok(Json(
        DischargeSupplyService::new(state)
            .original_issue(proof, request)
            .await?,
    ))
}

#[utoipa::path(post,path="/api/v2/pharmacy/discharge-supply/{discharge_case_id}/{prescription_id}/issue",operation_id="postIssuePharmacyDischargeSupply",tag="pharmacy",security(("bearerAuth"=[])),params(("discharge_case_id"=Uuid,Path),("prescription_id"=Uuid,Path)),request_body=IssueDischargeSupplyRequest,responses((status=200,body=ObjectResponse<DischargeSupplyIssueReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn issue(
    State(state): State<AppState>,
    proof: NetworkContext,
    path: Result<Path<(Uuid, Uuid)>, PathRejection>,
    payload: Result<Json<IssueDischargeSupplyRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<DischargeSupplyIssueReceipt>>, ApiError> {
    let Path((discharge, prescription)) = path.map_err(|_| invalid())?;
    let Json(payload) = payload.map_err(|_| invalid())?;
    Ok(Json(
        DischargeSupplyService::new(state)
            .issue(proof, discharge, prescription, payload)
            .await?,
    ))
}
