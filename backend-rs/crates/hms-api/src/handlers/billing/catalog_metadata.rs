use axum::extract::{rejection::JsonRejection, Path, Query, State};
use axum::http::header::{HeaderName, CACHE_CONTROL};
use axum::Json;
use hms_domain::billing::catalog_metadata::{
    BillingCatalogChangeReceipt, BillingCatalogChangeRequest, BillingCategoryQuery,
    BillingServiceCategory, BillingServiceMetadata,
};
use uuid::Uuid;

use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::RequestContext,
    response::{ListResponse, ObjectResponse},
    state::AppState,
};

type CatalogResponse<T> = ([(HeaderName, &'static str); 1], Json<T>);

fn no_store<T>(result: T) -> CatalogResponse<T> {
    ([(CACHE_CONTROL, "no-store")], Json(result))
}

#[utoipa::path(get, path="/api/v2/billing/catalog-administration/categories", operation_id="getBillingCatalogCategories", tag="billing", security(("bearerAuth"=[])), params(BillingCategoryQuery), responses((status=200,body=ListResponse<BillingServiceCategory>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn list_categories(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Query(query): Query<BillingCategoryQuery>,
) -> Result<CatalogResponse<ListResponse<BillingServiceCategory>>, ApiError> {
    state
        .billing_services()
        .catalog()
        .list_metadata_categories(&ctx, query)
        .await
        .map(no_store)
}

#[utoipa::path(get, path="/api/v2/billing/catalog-administration/categories/{id}", operation_id="getBillingCatalogCategory", tag="billing", security(("bearerAuth"=[])), params(("id"=Uuid,Path)), responses((status=200,body=ObjectResponse<BillingServiceCategory>),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn category_detail(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<CatalogResponse<ObjectResponse<BillingServiceCategory>>, ApiError> {
    state
        .billing_services()
        .catalog()
        .metadata_category(&ctx, id)
        .await
        .map(no_store)
}

#[utoipa::path(get, path="/api/v2/billing/catalog-administration/services/{id}", operation_id="getBillingCatalogServiceMetadata", tag="billing", security(("bearerAuth"=[])), params(("id"=Uuid,Path)), responses((status=200,body=ObjectResponse<BillingServiceMetadata>),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn service_detail(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<CatalogResponse<ObjectResponse<BillingServiceMetadata>>, ApiError> {
    state
        .billing_services()
        .catalog()
        .metadata_service(&ctx, id)
        .await
        .map(no_store)
}

#[utoipa::path(post, path="/api/v2/billing/catalog-administration/changes", operation_id="postBillingCatalogChange", tag="billing", security(("bearerAuth"=[])), request_body=BillingCatalogChangeRequest, responses((status=200,body=ObjectResponse<BillingCatalogChangeReceipt>),(status=400,body=ApiErrorResponse),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn publish(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    payload: Result<Json<BillingCatalogChangeRequest>, JsonRejection>,
) -> Result<CatalogResponse<ObjectResponse<BillingCatalogChangeReceipt>>, ApiError> {
    let Json(input) = payload.map_err(|_| {
        ApiError::bad_request(
            "billing_catalog_invalid_input",
            "Review the required catalog fields.",
        )
    })?;
    state
        .billing_services()
        .catalog()
        .change_metadata(&ctx, input)
        .await
        .map(no_store)
}

#[utoipa::path(get, path="/api/v2/billing/catalog-administration/changes/{request_id}", operation_id="getBillingCatalogChangeReceipt", tag="billing", security(("bearerAuth"=[])), params(("request_id"=Uuid,Path)), responses((status=200,body=ObjectResponse<BillingCatalogChangeReceipt>),(status=401,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn receipt(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(request_id): Path<Uuid>,
) -> Result<CatalogResponse<ObjectResponse<BillingCatalogChangeReceipt>>, ApiError> {
    state
        .billing_services()
        .catalog()
        .metadata_change_receipt(&ctx, request_id)
        .await
        .map(no_store)
}
