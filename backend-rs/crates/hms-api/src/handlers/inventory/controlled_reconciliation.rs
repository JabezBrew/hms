use super::*;
use axum::extract::rejection::JsonRejection;
use hms_domain::inventory::{
    ApproveControlledStockReconciliation, ControlledStockReconciliationBasis,
    ControlledStockReconciliationReview, PrepareControlledStockReconciliation,
};

#[utoipa::path(get, path = "/api/v2/pharmacy/controlled-substances/register/{id}/reconciliation-basis",
    operation_id = "getControlledStockReconciliationBasis", tag = "pharmacy", security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Known controlled register entry")),
    responses((status = 200, body = ObjectResponse<ControlledStockReconciliationBasis>),
              (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse),
              (status = 409, body = ApiErrorResponse)))]
pub async fn basis(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ControlledStockReconciliationBasis>>, ApiError> {
    let response = state
        .inventory_services()
        .controlled_substances()
        .reconciliation_basis(&ctx, id)
        .await?;
    Ok(Json(response))
}

#[utoipa::path(post, path = "/api/v2/pharmacy/controlled-substances/reconciliations",
    operation_id = "postControlledStockReconciliation", tag = "pharmacy", security(("bearerAuth" = [])),
    request_body = PrepareControlledStockReconciliation,
    responses((status = 200, body = ObjectResponse<ControlledStockReconciliationReview>),
              (status = 400, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse),
              (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn prepare(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    input: Result<Json<PrepareControlledStockReconciliation>, JsonRejection>,
) -> Result<Json<ObjectResponse<ControlledStockReconciliationReview>>, ApiError> {
    let Json(input) = input.map_err(|_| invalid())?;
    let response = state
        .inventory_services()
        .controlled_substances()
        .prepare_reconciliation(&ctx, input)
        .await?;
    Ok(Json(response))
}

#[utoipa::path(get, path = "/api/v2/pharmacy/controlled-substances/reconciliations/{id}",
    operation_id = "getControlledStockReconciliation", tag = "pharmacy", security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Original review request ID")),
    responses((status = 200, body = ObjectResponse<ControlledStockReconciliationReview>),
              (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse),
              (status = 409, body = ApiErrorResponse)))]
pub async fn review(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ControlledStockReconciliationReview>>, ApiError> {
    let response = state
        .inventory_services()
        .controlled_substances()
        .reconciliation_review(&ctx, id)
        .await?;
    Ok(Json(response))
}

#[utoipa::path(post, path = "/api/v2/pharmacy/controlled-substances/reconciliations/{id}/approve",
    operation_id = "postControlledStockReconciliationApproval", tag = "pharmacy", security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Original review request ID")),
    request_body = ApproveControlledStockReconciliation,
    responses((status = 200, body = ObjectResponse<ControlledStockReconciliationReview>),
              (status = 400, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse),
              (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn approve(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
    input: Result<Json<ApproveControlledStockReconciliation>, JsonRejection>,
) -> Result<Json<ObjectResponse<ControlledStockReconciliationReview>>, ApiError> {
    let Json(input) = input.map_err(|_| invalid())?;
    let response = state
        .inventory_services()
        .controlled_substances()
        .approve_reconciliation(&ctx, id, input)
        .await?;
    Ok(Json(response))
}

fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_controlled_reconciliation",
        "Provide the exact reconciliation details and request reference.",
    )
}
