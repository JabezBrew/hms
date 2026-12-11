use chrono::{DateTime, Utc};
use hms_access::RequestContext;
use hms_db::inventory::{
    items::{InventoryItemActor, InventoryItemError},
    transfers::{self, TransferCommandError},
};
use hms_domain::inventory::{
    StockTransferExceptionReceipt, StockTransferExceptionRequest, StockTransferExceptionReview,
    StockTransferReturnRequest,
};
use hms_domain::{
    deployment::PermissionCode,
    inventory::{StockTransferCommandReceipt, StockTransferCommandRequest},
};
use uuid::Uuid;

use super::common::require_inventory_access;
use crate::{
    error::ApiError,
    response::{object, ObjectResponse},
    services::clinical::prescription_courses::authorization,
    state::AppState,
};

pub struct StockTransferService {
    state: AppState,
}

impl StockTransferService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    pub(crate) async fn command(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        transfer_id: Uuid,
        input: StockTransferCommandRequest,
    ) -> Result<ObjectResponse<StockTransferCommandReceipt>, ApiError> {
        let actor = self.actor(ctx, deadline)?;
        let result =
            transfers::apply_transfer_command(self.state.db_pool(), actor, transfer_id, input)
                .await
                .map_err(command_error)?
                .ok_or_else(|| {
                    ApiError::not_found("stock_transfer_not_found", "Transfer could not be found.")
                })?;
        Ok(object(result))
    }

    pub(crate) async fn receipt(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        client_request_id: Uuid,
    ) -> Result<ObjectResponse<StockTransferCommandReceipt>, ApiError> {
        let actor = self.actor(ctx, deadline)?;
        let result =
            transfers::get_transfer_command(self.state.db_pool(), actor, client_request_id)
                .await
                .map_err(command_error)?
                .ok_or_else(|| {
                    ApiError::not_found(
                        "stock_transfer_command_not_found",
                        "The original transfer command receipt could not be found.",
                    )
                })?;
        Ok(object(result))
    }

    pub(crate) async fn exception_review(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        transfer_id: Uuid,
    ) -> Result<ObjectResponse<StockTransferExceptionReview>, ApiError> {
        let actor = self.actor(ctx, deadline)?;
        let result = transfers::exceptions::review(self.state.db_pool(), actor, transfer_id)
            .await
            .map_err(command_error)?
            .ok_or_else(exception_not_found)?;
        Ok(object(result))
    }

    pub(crate) async fn isolate_exception(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        transfer_id: Uuid,
        input: StockTransferExceptionRequest,
    ) -> Result<ObjectResponse<StockTransferExceptionReceipt>, ApiError> {
        let actor = self.actor(ctx, deadline)?;
        let result = transfers::exceptions::apply(
            self.state.db_pool(),
            actor,
            transfer_id,
            transfers::exceptions::Command::Isolate(input),
        )
        .await
        .map_err(command_error)?
        .ok_or_else(exception_not_found)?;
        Ok(object(result))
    }

    pub(crate) async fn release_return(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        transfer_id: Uuid,
        input: StockTransferReturnRequest,
    ) -> Result<ObjectResponse<StockTransferExceptionReceipt>, ApiError> {
        let actor = self.actor(ctx, deadline)?;
        let result = transfers::exceptions::apply(
            self.state.db_pool(),
            actor,
            transfer_id,
            transfers::exceptions::Command::Release(input),
        )
        .await
        .map_err(command_error)?
        .ok_or_else(exception_not_found)?;
        Ok(object(result))
    }

    pub(crate) async fn exception_receipt(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        key: Uuid,
    ) -> Result<ObjectResponse<StockTransferExceptionReceipt>, ApiError> {
        let actor = self.actor(ctx, deadline)?;
        let result = transfers::exceptions::original_receipt(self.state.db_pool(), actor, key)
            .await
            .map_err(command_error)?
            .ok_or_else(exception_not_found)?;
        Ok(object(result))
    }

    fn actor(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
    ) -> Result<InventoryItemActor, ApiError> {
        let facility_id = self.state.facility_id();
        require_inventory_access(ctx, facility_id, PermissionCode::InventoryManage)?;
        Ok(InventoryItemActor {
            facility_id,
            user_id: ctx.user_id,
            request_id: ctx.request_id.clone(),
            authorization: authorization(ctx, deadline),
        })
    }
}

fn exception_not_found() -> ApiError {
    ApiError::not_found(
        "stock_transfer_exception_not_found",
        "Transfer or original custody command could not be found.",
    )
}

fn command_error(error: anyhow::Error) -> ApiError {
    if let Some(error) = error.downcast_ref::<TransferCommandError>() {
        return if matches!(error, TransferCommandError::Invalid) {
            ApiError::bad_request(error.code(), error.message())
        } else {
            ApiError::conflict(error.code(), error.message())
        };
    }
    if error.is::<InventoryItemError>()
        || error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>()
        || error.is::<hms_db::network::NetworkPublicationError>()
        || error.is::<hms_db::clinical::medication_access::MedicationAccessError>()
    {
        return ApiError::forbidden(
            "inventory_transfer_authority_required",
            "Current inventory authority, session and network proof are required.",
        );
    }
    ApiError::conflict(
        "stock_transfer_command_unconfirmed",
        "The transfer command could not be confirmed. Check its original receipt before submitting another command.",
    )
}
