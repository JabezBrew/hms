//! Closed HTTP adapters for governed facility test definitions.
use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::{NetworkContext, RequestContext};
use crate::response::{ListResponse, ObjectResponse};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::Json;
use hms_domain::laboratory_catalog::LaboratoryCatalogHistoryQuery;
use hms_domain::laboratory_test_definitions::*;
use uuid::Uuid;

#[utoipa::path(post,path="/api/v2/laboratory/test-catalog",operation_id="createLaboratoryTestDefinition",tag="laboratory",security(("bearerAuth"=[])),
request_body=CreateLaboratoryTestDefinitionRequest,
responses((status=200,body=ObjectResponse<LaboratoryTestDefinitionCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn create(
    State(state): State<AppState>,
    network: NetworkContext,
    input: Result<
        Json<CreateLaboratoryTestDefinitionRequest>,
        axum::extract::rejection::JsonRejection,
    >,
) -> Result<Json<ObjectResponse<LaboratoryTestDefinitionCommandReceipt>>, ApiError> {
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .definition_command(
                &network.context,
                network.authorization_deadline,
                LaboratoryTestDefinitionReviewedInput::Create { input },
            )
            .await?,
    ))
}

#[utoipa::path(post,path="/api/v2/laboratory/test-catalog/{id}/definition-corrections",operation_id="correctLaboratoryTestDefinition",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path)),
request_body=CorrectLaboratoryTestDefinitionRequest,
responses((status=200,body=ObjectResponse<LaboratoryTestDefinitionCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn correct(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, axum::extract::rejection::PathRejection>,
    input: Result<
        Json<CorrectLaboratoryTestDefinitionRequest>,
        axum::extract::rejection::JsonRejection,
    >,
) -> Result<Json<ObjectResponse<LaboratoryTestDefinitionCommandReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .definition_command(
                &network.context,
                network.authorization_deadline,
                LaboratoryTestDefinitionReviewedInput::Correct {
                    subject_id: id,
                    input,
                },
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/test-catalog/{id}/definition",operation_id="getLaboratoryTestDefinition",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryTestDefinition>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn current(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<Uuid>, axum::extract::rejection::PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryTestDefinition>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .current_definition(&ctx, id)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/test-catalog/{id}/definition-history",operation_id="listLaboratoryTestDefinitionHistory",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path),LaboratoryCatalogHistoryQuery),
responses((status=200,body=ListResponse<LaboratoryTestDefinitionHistoryItem>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn history(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<Uuid>, axum::extract::rejection::PathRejection>,
    input: Result<Query<LaboratoryCatalogHistoryQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<ListResponse<LaboratoryTestDefinitionHistoryItem>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let Query(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .definition_history(&ctx, id, input)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/test-catalog/{id}/definition-revisions/{revision_id}",operation_id="getLaboratoryTestDefinitionRevision",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path),("revision_id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryTestDefinitionRevision>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn revision(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<(Uuid, Uuid)>, axum::extract::rejection::PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryTestDefinitionRevision>>, ApiError> {
    let Path((id, revision_id)) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .definition_revision(&ctx, id, revision_id)
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/test-definition-commands/{client_request_id}",operation_id="getOwnLaboratoryTestDefinitionCommand",tag="laboratory",security(("bearerAuth"=[])),
params(("client_request_id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryTestDefinitionCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, axum::extract::rejection::PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryTestDefinitionCommandReceipt>>, ApiError> {
    let Path(client_request_id) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .definition_receipt(
                &network.context,
                network.authorization_deadline,
                client_request_id,
            )
            .await?,
    ))
}

fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_laboratory_catalog_request",
        "Provide the supported definition fields and reviewed request reference.",
    )
}
