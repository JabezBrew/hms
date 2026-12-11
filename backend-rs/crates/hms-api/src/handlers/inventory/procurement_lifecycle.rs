use super::*;
use crate::{extractors::NetworkContext, services::inventory::procurement_lifecycle as service};
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use hms_domain::inventory_procurement::*;

#[utoipa::path(get,path="/api/v2/inventory/procurement",operation_id="getInventoryProcurement",tag="inventory",security(("bearerAuth"=[])),params(ProcurementQuery),responses((status=200,body=ListResponse<ProcurementSummary>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn list(
    State(state): State<AppState>,
    network: NetworkContext,
    input: Result<Query<ProcurementQuery>, QueryRejection>,
) -> Result<Json<ListResponse<ProcurementSummary>>, ApiError> {
    let Query(query) = input.map_err(|_| service::invalid())?;
    Ok(Json(service::list(&state, &network, query).await?))
}

#[utoipa::path(get,path="/api/v2/inventory/procurement/{id}",operation_id="getInventoryProcurementById",tag="inventory",security(("bearerAuth"=[])),params(("id"=Uuid,Path)),responses((status=200,body=ObjectResponse<ProcurementCase>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn detail(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<ProcurementCase>>, ApiError> {
    let Path(id) = path.map_err(|_| service::invalid())?;
    Ok(Json(service::detail(&state, &network, id).await?))
}

#[utoipa::path(
    get,
    path = "/api/v2/inventory/procurement/{id}/posted-deliveries",
    operation_id = "getInventoryProcurementPostedDeliveries",
    tag = "inventory",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path), ProcurementQuery),
    responses(
        (status = 200, body = ListResponse<ProcurementPostedLot>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn posted_deliveries(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Query<ProcurementQuery>, QueryRejection>,
) -> Result<
    (
        [(axum::http::HeaderName, &'static str); 1],
        Json<ListResponse<ProcurementPostedLot>>,
    ),
    ApiError,
> {
    let Path(id) = path.map_err(|_| service::invalid())?;
    let Query(query) = input.map_err(|_| service::invalid())?;
    let deliveries = service::posted_deliveries(&state, &network, id, query).await?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(deliveries),
    ))
}

#[utoipa::path(post,path="/api/v2/inventory/procurement-commands",operation_id="postInventoryProcurementCommand",tag="inventory",security(("bearerAuth"=[])),request_body=ProcurementCommand,responses((status=200,body=ObjectResponse<ProcurementCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn command(
    State(state): State<AppState>,
    network: NetworkContext,
    input: Result<Json<ProcurementCommand>, JsonRejection>,
) -> Result<Json<ObjectResponse<ProcurementCommandReceipt>>, ApiError> {
    let Json(input) = input.map_err(|_| service::invalid())?;
    Ok(Json(service::command(&state, &network, input).await?))
}

#[utoipa::path(get,path="/api/v2/inventory/procurement-commands/{client_request_id}",operation_id="getInventoryProcurementCommand",tag="inventory",security(("bearerAuth"=[])),params(("client_request_id"=Uuid,Path)),responses((status=200,body=ObjectResponse<ProcurementCommandReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<ProcurementCommandReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| service::invalid())?;
    Ok(Json(service::receipt(&state, &network, id).await?))
}
