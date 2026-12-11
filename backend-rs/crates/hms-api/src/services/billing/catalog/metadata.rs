use hms_db::billing::catalog_metadata::{self, CatalogMetadataError};
use hms_domain::billing::catalog_metadata::{
    BillingCatalogChangeReceipt, BillingCatalogChangeRequest, BillingCategoryQuery,
    BillingServiceCategory, BillingServiceMetadata,
};
use hms_domain::deployment::PermissionCode;
use uuid::Uuid;

use super::{common, BillingCatalogService};
use crate::{
    error::ApiError,
    response::{object, ListResponse, ObjectResponse},
    services::auth_factor,
};

impl BillingCatalogService {
    pub async fn list_metadata_categories(
        &self,
        ctx: &hms_access::RequestContext,
        query: BillingCategoryQuery,
    ) -> Result<ListResponse<BillingServiceCategory>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, limit) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let items = catalog_metadata::categories(
            self.pool(),
            auth_factor::privileged_actor(ctx)?,
            cursor,
            i64::from(limit) + 1,
            query.search.as_deref(),
            query.active,
        )
        .await
        .map_err(metadata_error)?;
        Ok(common::page_response(items, limit, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn metadata_category(
        &self,
        ctx: &hms_access::RequestContext,
        category: Uuid,
    ) -> Result<ObjectResponse<BillingServiceCategory>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        catalog_metadata::category_detail(
            self.pool(),
            auth_factor::privileged_actor(ctx)?,
            category,
        )
        .await
        .map(object)
        .map_err(metadata_error)
    }

    pub async fn metadata_service(
        &self,
        ctx: &hms_access::RequestContext,
        service: Uuid,
    ) -> Result<ObjectResponse<BillingServiceMetadata>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        catalog_metadata::service_detail(self.pool(), auth_factor::privileged_actor(ctx)?, service)
            .await
            .map(object)
            .map_err(metadata_error)
    }

    pub async fn change_metadata(
        &self,
        ctx: &hms_access::RequestContext,
        input: BillingCatalogChangeRequest,
    ) -> Result<ObjectResponse<BillingCatalogChangeReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_billing_high_risk_access(ctx, self.facility_id())?;
        catalog_metadata::publish(self.pool(), auth_factor::privileged_actor(ctx)?, input)
            .await
            .map(object)
            .map_err(metadata_error)
    }

    pub async fn metadata_change_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        request: Uuid,
    ) -> Result<ObjectResponse<BillingCatalogChangeReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_billing_high_risk_access(ctx, self.facility_id())?;
        catalog_metadata::own_receipt(self.pool(), auth_factor::privileged_actor(ctx)?, request)
            .await
            .map(object)
            .map_err(metadata_error)
    }
}

fn metadata_error(error: anyhow::Error) -> ApiError {
    use CatalogMetadataError::*;
    match error.downcast_ref::<CatalogMetadataError>() {
        Some(Missing) => ApiError::not_found(
            "billing_catalog_record_missing",
            "The billing catalog record is unavailable.",
        ),
        Some(InvalidInput) => ApiError::bad_request(
            "billing_catalog_invalid_input",
            "Review the required catalog fields.",
        ),
        Some(VersionChanged) => ApiError::conflict(
            "billing_catalog_version_changed",
            "Reload and review the current catalog version.",
        ),
        Some(CategoryUnavailable) => ApiError::conflict(
            "billing_catalog_category_unavailable",
            "Choose an active category in this facility.",
        ),
        Some(CategoryInUse) => ApiError::conflict(
            "billing_catalog_category_in_use",
            "Move the active services to another category before retiring this category.",
        ),
        Some(RequestConflict) => ApiError::conflict(
            "billing_catalog_request_conflict",
            "This request reference was already used for another catalog change.",
        ),
        Some(RequestBusy) => ApiError::conflict(
            "billing_catalog_request_busy",
            "Check the original catalog request before submitting it again.",
        ),
        None if auth_factor::is_authority_error(&error) => auth_factor::error(error),
        None => ApiError::conflict(
            "billing_catalog_unconfirmed",
            "The catalog response could not be confirmed.",
        ),
    }
}
