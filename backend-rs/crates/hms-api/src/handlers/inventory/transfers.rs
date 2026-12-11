use super::*;
use crate::extractors::NetworkContext;
use axum::extract::rejection::{JsonRejection, PathRejection};
use hms_domain::inventory::{
    StockTransferCommandReceipt, StockTransferCommandRequest, StockTransferExceptionReceipt,
    StockTransferExceptionRequest, StockTransferExceptionReview, StockTransferReturnRequest,
};

#[utoipa::path(
    post, path = "/api/v2/inventory/transfers/{id}/commands",
    operation_id = "postStockTransferCommand",
    tag = "inventory", security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Stock transfer ID")),
    request_body = StockTransferCommandRequest,
    responses(
        (status = 200, body = ObjectResponse<StockTransferCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn command(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<StockTransferCommandRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<StockTransferCommandReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    let saved = state
        .inventory_services()
        .transfers()
        .command(&network.context, network.authorization_deadline, id, input)
        .await?;
    Ok(Json(saved))
}

#[utoipa::path(
    get, path = "/api/v2/inventory/transfer-commands/{client_request_id}",
    operation_id = "getStockTransferCommand",
    tag = "inventory", security(("bearerAuth" = [])),
    params(("client_request_id" = Uuid, Path, description = "Original transfer command request ID")),
    responses(
        (status = 200, body = ObjectResponse<StockTransferCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<StockTransferCommandReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let saved = state
        .inventory_services()
        .transfers()
        .receipt(&network.context, network.authorization_deadline, id)
        .await?;
    Ok(Json(saved))
}

fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_stock_transfer_command",
        "Provide a valid transfer command, reviewed status and request reference.",
    )
}

#[utoipa::path(
    get, path="/api/v2/inventory/transfers/{id}/exception-review", operation_id="getStockTransferExceptionReview",
    tag="inventory", security(("bearerAuth"= [])),
    params(("id"=Uuid, Path, description="Transfer or original custody request reference")),
    responses(
        (status=200,body=ObjectResponse<StockTransferExceptionReview>),
        (status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),
        (status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),
        (status=409,body=ApiErrorResponse)
    )
)]
pub async fn exception_review(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<StockTransferExceptionReview>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .inventory_services()
            .transfers()
            .exception_review(&network.context, network.authorization_deadline, id)
            .await?,
    ))
}

#[utoipa::path(
    post, path="/api/v2/inventory/transfers/{id}/isolation-commands", operation_id="postStockTransferIsolation",
    tag="inventory", security(("bearerAuth"= [])),
    params(("id"=Uuid, Path, description="Transfer or original custody request reference")),
    request_body = StockTransferExceptionRequest,
    responses(
        (status=200,body=ObjectResponse<StockTransferExceptionReceipt>),
        (status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),
        (status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),
        (status=409,body=ApiErrorResponse)
    )
)]
pub async fn isolate_exception(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<StockTransferExceptionRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<StockTransferExceptionReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .inventory_services()
            .transfers()
            .isolate_exception(&network.context, network.authorization_deadline, id, input)
            .await?,
    ))
}

#[utoipa::path(
    post, path="/api/v2/inventory/transfers/{id}/return-release-commands", operation_id="postStockTransferReturnRelease",
    tag="inventory", security(("bearerAuth"= [])),
    params(("id"=Uuid, Path, description="Transfer or original custody request reference")),
    request_body = StockTransferReturnRequest,
    responses(
        (status=200,body=ObjectResponse<StockTransferExceptionReceipt>),
        (status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),
        (status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),
        (status=409,body=ApiErrorResponse)
    )
)]
pub async fn release_return(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
    input: Result<Json<StockTransferReturnRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<StockTransferExceptionReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    let Json(input) = input.map_err(|_| invalid())?;
    Ok(Json(
        state
            .inventory_services()
            .transfers()
            .release_return(&network.context, network.authorization_deadline, id, input)
            .await?,
    ))
}

#[utoipa::path(
    get, path="/api/v2/inventory/transfer-exception-commands/{client_request_id}", operation_id="getStockTransferExceptionCommand",
    tag="inventory", security(("bearerAuth"= [])),
    params(("client_request_id"=Uuid, Path, description="Transfer or original custody request reference")),
    responses(
        (status=200,body=ObjectResponse<StockTransferExceptionReceipt>),
        (status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),
        (status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),
        (status=409,body=ApiErrorResponse)
    )
)]
pub async fn exception_receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<StockTransferExceptionReceipt>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid())?;
    Ok(Json(
        state
            .inventory_services()
            .transfers()
            .exception_receipt(&network.context, network.authorization_deadline, id)
            .await?,
    ))
}
