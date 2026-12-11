use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::{NetworkContext, RequestContext};
use crate::response::ObjectResponse;
use crate::state::AppState;
use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{Path, State};
use axum::Json;
use hms_domain::laboratory_catalog::LabCatalogKind;
use hms_domain::laboratory_catalog_values::*;
use uuid::Uuid;

#[utoipa::path(get,path="/api/v2/laboratory/catalog-values/{kind}/{id}",operation_id="getLaboratoryCatalogValues",tag="laboratory",security(("bearerAuth"=[])),
params(("kind"=LabCatalogKind,Path),("id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryCatalogValuesState>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn current(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<(LabCatalogKind, Uuid)>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogValuesState>>, ApiError> {
    let Path((kind, id)) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .catalog_values(&ctx, kind, id)
            .await?,
    ))
}

#[utoipa::path(post,path="/api/v2/laboratory/catalog-values/{kind}/{id}",operation_id="correctLaboratoryCatalogValues",tag="laboratory",security(("bearerAuth"=[])),
params(("kind"=LabCatalogKind,Path),("id"=Uuid,Path)),request_body=CorrectLaboratoryCatalogValuesRequest,
responses((status=200,body=ObjectResponse<LaboratoryCatalogValuesReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn correct(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<(LabCatalogKind, Uuid)>, PathRejection>,
    input: Result<Json<CorrectLaboratoryCatalogValuesRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogValuesReceipt>>, ApiError> {
    let Path((kind, id)) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .correct_catalog_values(
                &network.context,
                network.authorization_deadline,
                kind,
                id,
                input,
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/catalog-value-commands/{client_request_id}",operation_id="getLaboratoryCatalogValuesReceipt",tag="laboratory",security(("bearerAuth"=[])),
params(("client_request_id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryCatalogValuesReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogValuesReceipt>>, ApiError> {
    let Path(key) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .catalog_values_receipt(&network.context, network.authorization_deadline, key)
            .await?,
    ))
}

fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_laboratory_catalog_request",
        "Review the catalogue values and current version.",
    )
}
