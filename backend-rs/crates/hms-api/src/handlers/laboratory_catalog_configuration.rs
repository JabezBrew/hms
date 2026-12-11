use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::{NetworkContext, RequestContext};
use crate::response::{object, ObjectResponse};
use crate::state::AppState;
use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{Path, State};
use axum::Json;
use hms_db::laboratory_catalog::configuration::ConfigurationKind;
use hms_domain::laboratory_catalog_configuration::*;
use hms_domain::laboratory_panel_membership::LaboratoryPanelMembershipPanel;
use uuid::Uuid;

#[utoipa::path(post,path="/api/v2/laboratory/panels",operation_id="createLaboratoryPanelDefinition",tag="laboratory",security(("bearerAuth"=[])),
request_body=CreateLaboratoryPanelDefinitionRequest,
responses((status=200,body=ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn create_panel(
    State(state): State<AppState>,
    network: NetworkContext,
    input: Result<Json<CreateLaboratoryPanelDefinitionRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>>, ApiError> {
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .configuration_command(
                &network.context,
                network.authorization_deadline,
                LaboratoryCatalogConfigurationInput::CreatePanel { input },
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/panels/{id}/definition",operation_id="getLaboratoryPanelDefinition",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryPanelMembershipPanel>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn get_panel(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryPanelMembershipPanel>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let configured = state
        .laboratory_services()
        .administration()
        .configuration_current(&ctx, id, ConfigurationKind::Panel)
        .await?;
    match configured {
        LaboratoryCatalogConfigurationState::Panel { definition } => Ok(Json(object(definition))),
        _ => Err(invalid()),
    }
}

#[utoipa::path(post,path="/api/v2/laboratory/panels/{id}/definition-corrections",operation_id="correctLaboratoryPanelDefinition",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path)),request_body=CorrectLaboratoryPanelDefinitionRequest,
responses((status=200,body=ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn correct_panel(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<CorrectLaboratoryPanelDefinitionRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>>, ApiError> {
    let Path(subject_id) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .configuration_command(
                &network.context,
                network.authorization_deadline,
                LaboratoryCatalogConfigurationInput::CorrectPanelName { subject_id, input },
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/test-catalog/{id}/turnaround",operation_id="getLaboratoryTestTurnaround",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryTestTurnaround>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn get_turnaround(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryTestTurnaround>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let configured = state
        .laboratory_services()
        .administration()
        .configuration_current(&ctx, id, ConfigurationKind::TestTurnaround)
        .await?;
    match configured {
        LaboratoryCatalogConfigurationState::TestTurnaround { definition } => {
            Ok(Json(object(definition)))
        }
        _ => Err(invalid()),
    }
}

#[utoipa::path(post,path="/api/v2/laboratory/test-catalog/{id}/turnaround-corrections",operation_id="correctLaboratoryTestTurnaround",tag="laboratory",security(("bearerAuth"=[])),
params(("id"=Uuid,Path)),request_body=CorrectLaboratoryTestTurnaroundRequest,
responses((status=200,body=ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse),(status=500,body=ApiErrorResponse)))]
pub async fn correct_turnaround(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<CorrectLaboratoryTestTurnaroundRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>>, ApiError> {
    let Path(subject_id) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .configuration_command(
                &network.context,
                network.authorization_deadline,
                LaboratoryCatalogConfigurationInput::CorrectTestTurnaround { subject_id, input },
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/api/v2/laboratory/catalog-configuration-commands/{client_request_id}",operation_id="getLaboratoryCatalogConfigurationReceipt",tag="laboratory",security(("bearerAuth"=[])),
params(("client_request_id"=Uuid,Path)),
responses((status=200,body=ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>>, ApiError> {
    let Path(key) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .laboratory_services()
            .administration()
            .configuration_receipt(&network.context, network.authorization_deadline, key)
            .await?,
    ))
}

fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_laboratory_catalog_request",
        "Review the configuration fields and version.",
    )
}
