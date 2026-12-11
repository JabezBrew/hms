//! HTTP adapters for complete panel recipe review, correction and original evidence.
use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::{NetworkContext, RequestContext};
use crate::response::{ListResponse, ObjectResponse};
use crate::state::AppState;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::Json;
use hms_domain::laboratory_catalog::LaboratoryCatalogHistoryQuery;
use hms_domain::laboratory_panel_membership::*;
use uuid::Uuid;

#[utoipa::path(post,path="/api/v2/laboratory/panels/{panel_id}/membership-previews",operation_id="previewLaboratoryPanelMembership",tag="laboratory",security(("bearerAuth"=[])),
params(("panel_id"=Uuid,Path)),request_body=LaboratoryPanelMembershipPreviewRequest,
responses((status=200,body=ObjectResponse<LaboratoryPanelMembershipPreview>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn preview(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<LaboratoryPanelMembershipPreviewRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<LaboratoryPanelMembershipPreview>>, ApiError> {
    let Path(panel) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .panel_membership_preview(&ctx, panel, input)
            .await?,
    ))
}

#[utoipa::path(post,path="/api/v2/laboratory/panels/{panel_id}/membership",operation_id="correctLaboratoryPanelMembership",tag="laboratory",security(("bearerAuth"=[])),
params(("panel_id"=Uuid,Path)),request_body=CorrectLaboratoryPanelMembershipRequest,
responses((status=200,body=ObjectResponse<LaboratoryPanelMembershipCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn correct(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<CorrectLaboratoryPanelMembershipRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<LaboratoryPanelMembershipCommandReceipt>>, ApiError> {
    let Path(panel) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .correct_panel_membership(
                &network.context,
                network.authorization_deadline,
                panel,
                input,
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/panel-membership-commands/{client_request_id}",operation_id="getLaboratoryPanelMembershipReceipt",tag="laboratory",security(("bearerAuth"=[])),
params(("client_request_id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryPanelMembershipCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryPanelMembershipCommandReceipt>>, ApiError> {
    let Path(key) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .panel_membership_receipt(&network.context, network.authorization_deadline, key)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/panels/{panel_id}/membership-history",operation_id="listLaboratoryPanelMembershipHistory",tag="laboratory",security(("bearerAuth"=[])),
params(("panel_id"=Uuid,Path),LaboratoryCatalogHistoryQuery),
responses((status=200,body=ListResponse<LaboratoryPanelMembershipHistoryItem>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn history(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Query<LaboratoryCatalogHistoryQuery>, QueryRejection>,
) -> Result<Json<ListResponse<LaboratoryPanelMembershipHistoryItem>>, ApiError> {
    let Path(panel) = path.map_err(|_| invalid())?;
    let Query(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .panel_membership_history(&ctx, panel, input)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/panels/{panel_id}/membership-revisions/{revision_id}",operation_id="getLaboratoryPanelMembershipRevision",tag="laboratory",security(("bearerAuth"=[])),
params(("panel_id"=Uuid,Path),("revision_id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryPanelMembershipRevision>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn revision(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<(Uuid, Uuid)>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryPanelMembershipRevision>>, ApiError> {
    let Path((panel, revision)) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .panel_membership_revision(&ctx, panel, revision)
            .await?,
    ))
}

fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_laboratory_catalog_request",
        "Review the panel, version and membership fields.",
    )
}
