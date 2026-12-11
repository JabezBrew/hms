use super::patient_handover::{body, query};
use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::NetworkContext,
    response::{ListResponse, ObjectResponse},
    services::ward::outpatient_handover as service,
    state::AppState,
};
use axum::{
    extract::{
        rejection::{JsonRejection, QueryRejection},
        Path, Query, State,
    },
    Json,
};
use hms_db::ward::patient_handover::outpatient::Command;
use hms_domain::{outpatient_handover::*, patient_handover::*};
use uuid::Uuid;

#[utoipa::path(get,path="/api/v2/nursing/outpatient-handovers",operation_id="getOutpatientHandovers",tag="nursing",security(("bearerAuth"=[])),params(OutpatientHandoverPageQuery),responses((status=200,body=ListResponse<OutpatientHandoverListItem>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn list(
    State(s): State<AppState>,
    net: NetworkContext,
    q: Result<Query<OutpatientHandoverPageQuery>, QueryRejection>,
) -> Result<Json<ListResponse<OutpatientHandoverListItem>>, ApiError> {
    Ok(Json(service::list(&s, &net, query(q)?).await?))
}

#[utoipa::path(get,path="/api/v2/nursing/outpatient-handovers/{id}",operation_id="getOutpatientHandover",tag="nursing",security(("bearerAuth"=[])),params(("id"=Uuid,Path),OutpatientHandoverScope),responses((status=200,body=ObjectResponse<OutpatientHandoverDetail>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn detail(
    State(s): State<AppState>,
    net: NetworkContext,
    Path(id): Path<Uuid>,
    q: Result<Query<OutpatientHandoverScope>, QueryRejection>,
) -> Result<Json<ObjectResponse<OutpatientHandoverDetail>>, ApiError> {
    Ok(Json(service::detail(&s, &net, query(q)?, id).await?))
}

#[utoipa::path(get,path="/api/v2/nursing/outpatient-handovers/{id}/history",operation_id="getOutpatientHandoverHistory",tag="nursing",security(("bearerAuth"=[])),params(("id"=Uuid,Path),OutpatientHandoverPageQuery),responses((status=200,body=ListResponse<PatientHandoverHistoryItem>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn history(
    State(s): State<AppState>,
    net: NetworkContext,
    Path(id): Path<Uuid>,
    q: Result<Query<OutpatientHandoverPageQuery>, QueryRejection>,
) -> Result<Json<ListResponse<PatientHandoverHistoryItem>>, ApiError> {
    Ok(Json(service::history(&s, &net, query(q)?, id).await?))
}

#[utoipa::path(get,path="/api/v2/nursing/outpatient-handovers/{id}/revisions/{revision_id}",operation_id="getOutpatientHandoverRevision",tag="nursing",security(("bearerAuth"=[])),params(("id"=Uuid,Path),("revision_id"=Uuid,Path),OutpatientHandoverScope),responses((status=200,body=ObjectResponse<PatientHandoverRevision>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn revision(
    State(s): State<AppState>,
    net: NetworkContext,
    Path((id, revision_id)): Path<(Uuid, Uuid)>,
    q: Result<Query<OutpatientHandoverScope>, QueryRejection>,
) -> Result<Json<ObjectResponse<PatientHandoverRevision>>, ApiError> {
    Ok(Json(
        service::revision(&s, &net, query(q)?, id, revision_id).await?,
    ))
}

#[utoipa::path(get,path="/api/v2/nursing/outpatient-handovers/recipients",operation_id="getOutpatientHandoverRecipients",tag="nursing",security(("bearerAuth"=[])),params(OutpatientHandoverPageQuery),responses((status=200,body=ListResponse<HandoverRecipient>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn recipients(
    State(s): State<AppState>,
    net: NetworkContext,
    q: Result<Query<OutpatientHandoverPageQuery>, QueryRejection>,
) -> Result<Json<ListResponse<HandoverRecipient>>, ApiError> {
    Ok(Json(service::recipients(&s, &net, query(q)?).await?))
}

#[utoipa::path(get,path="/api/v2/nursing/outpatient-handovers/requests/{request_id}",operation_id="getOutpatientHandoverReceipt",tag="nursing",security(("bearerAuth"=[])),params(("request_id"=Uuid,Path),OutpatientHandoverScope),responses((status=200,body=ObjectResponse<OutpatientHandoverReceipt>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn receipt(
    State(s): State<AppState>,
    net: NetworkContext,
    Path(id): Path<Uuid>,
    q: Result<Query<OutpatientHandoverScope>, QueryRejection>,
) -> Result<Json<ObjectResponse<OutpatientHandoverReceipt>>, ApiError> {
    Ok(Json(service::receipt(&s, &net, query(q)?, id).await?))
}

#[utoipa::path(post,path="/api/v2/nursing/outpatient-handovers",operation_id="postOutpatientHandover",tag="nursing",security(("bearerAuth"=[])),params(OutpatientHandoverScope),request_body=RecordOutpatientHandoverRequest,responses((status=200,body=ObjectResponse<OutpatientHandoverReceipt>),(status=400,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn create(
    State(s): State<AppState>,
    net: NetworkContext,
    q: Result<Query<OutpatientHandoverScope>, QueryRejection>,
    data: Result<Json<RecordOutpatientHandoverRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<OutpatientHandoverReceipt>>, ApiError> {
    Ok(Json(
        service::execute(&s, &net, query(q)?, Command::Record(body(data)?)).await?,
    ))
}

#[utoipa::path(post,path="/api/v2/nursing/outpatient-handovers/{id}/amend",operation_id="postOutpatientHandoverAmend",tag="nursing",security(("bearerAuth"=[])),params(("id"=Uuid,Path),OutpatientHandoverScope),request_body=AmendPatientHandoverRequest,responses((status=200,body=ObjectResponse<OutpatientHandoverReceipt>),(status=400,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn amend(
    State(s): State<AppState>,
    net: NetworkContext,
    Path(id): Path<Uuid>,
    q: Result<Query<OutpatientHandoverScope>, QueryRejection>,
    data: Result<Json<AmendPatientHandoverRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<OutpatientHandoverReceipt>>, ApiError> {
    Ok(Json(
        service::execute(&s, &net, query(q)?, Command::Amend(id, body(data)?)).await?,
    ))
}

#[utoipa::path(post,path="/api/v2/nursing/outpatient-handovers/{id}/void",operation_id="postOutpatientHandoverVoid",tag="nursing",security(("bearerAuth"=[])),params(("id"=Uuid,Path),OutpatientHandoverScope),request_body=VoidPatientHandoverRequest,responses((status=200,body=ObjectResponse<OutpatientHandoverReceipt>),(status=400,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn void(
    State(s): State<AppState>,
    net: NetworkContext,
    Path(id): Path<Uuid>,
    q: Result<Query<OutpatientHandoverScope>, QueryRejection>,
    data: Result<Json<VoidPatientHandoverRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<OutpatientHandoverReceipt>>, ApiError> {
    Ok(Json(
        service::execute(&s, &net, query(q)?, Command::Void(id, body(data)?)).await?,
    ))
}
