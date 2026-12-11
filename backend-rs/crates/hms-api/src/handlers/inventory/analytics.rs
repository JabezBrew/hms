use axum::{
    extract::{rejection::QueryRejection, Query, State},
    Json,
};
use hms_domain::inventory::{PostedDispensingItem, PostedDispensingQuery};

use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::NetworkContext,
    response::ListResponse,
    services::inventory::analytics as service,
    state::AppState,
};

#[utoipa::path(get, path = "/api/v2/inventory/analytics/consumption", operation_id = "getInventoryPostedDispensing", tag = "inventory", security(("bearerAuth" = [])), params(PostedDispensingQuery), responses((status = 200, body = ListResponse<PostedDispensingItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn posted_dispensing(
    State(state): State<AppState>,
    network: NetworkContext,
    input: Result<Query<PostedDispensingQuery>, QueryRejection>,
) -> Result<Json<ListResponse<PostedDispensingItem>>, ApiError> {
    let Query(query) = input.map_err(|_| service::invalid_query())?;
    Ok(Json(
        service::posted_dispensing(&state, &network, query).await?,
    ))
}
