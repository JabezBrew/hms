use chrono::Utc;
use hms_db::inventory::controlled_stock_reconciliation::{self, ReconciliationError};
use hms_db::inventory::{
    ControlledRegisterFilters, ControlledWriteError, NewControlledCount, NewControlledMovement,
};
use hms_domain::deployment::PermissionCode;
use hms_domain::inventory::{
    ApproveControlledStockReconciliation, ControlledDiscrepancyListItem,
    ControlledDiscrepancyListQuery, ControlledRegisterListQuery,
    ControlledStockReconciliationBasis, ControlledStockReconciliationReview,
    ControlledSubstanceBalanceValidation, ControlledSubstanceRegisterEntryItem,
    ControlledSubstanceRegisterItem, CreateControlledSubstanceCountRequest,
    CreateControlledSubstanceMovementRequest, InventoryListQuery,
    PrepareControlledStockReconciliation,
};
use uuid::Uuid;

use super::common::{
    decode_page, encode_cursor, normalize_text, page_request, page_response,
    require_inventory_access, require_non_negative, validation_error,
};
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

#[derive(Clone)]
pub struct ControlledSubstancesService {
    state: AppState,
}

impl ControlledSubstancesService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_register(
        &self,
        ctx: &hms_access::RequestContext,
        query: ControlledRegisterListQuery,
    ) -> Result<ListResponse<ControlledSubstanceRegisterItem>, ApiError> {
        require_controlled_access(ctx, self.facility_id())?;
        let (cursor, page_size) = page_request(InventoryListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let rows = hms_db::inventory::list_controlled_register(
            self.pool(),
            self.facility_id(),
            cursor,
            i64::from(page_size) + 1,
            ControlledRegisterFilters {
                search: query.search,
                location_id: query.location,
                has_discrepancy: query.has_discrepancy,
                audit_due: query.audit_due,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "controlled_register_list_failed",
                "Controlled register could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn get_register_entry(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ControlledSubstanceRegisterItem>, ApiError> {
        require_controlled_access(ctx, self.facility_id())?;
        Ok(object(
            load_controlled_entry(self.pool(), self.facility_id(), id).await?,
        ))
    }

    pub async fn list_register_entries(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        query: InventoryListQuery,
    ) -> Result<ListResponse<ControlledSubstanceRegisterEntryItem>, ApiError> {
        require_controlled_access(ctx, self.facility_id())?;
        let _entry = load_controlled_entry(self.pool(), self.facility_id(), id).await?;
        let (cursor, page_size) = page_request(query)?;
        let rows = hms_db::inventory::list_controlled_register_entries(
            self.pool(),
            self.facility_id(),
            id,
            cursor,
            i64::from(page_size) + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "controlled_register_entries_failed",
                "Controlled register entries could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn validate_register_balance(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ControlledSubstanceBalanceValidation>, ApiError> {
        require_controlled_access(ctx, self.facility_id())?;
        let validation = hms_db::inventory::validate_controlled_register_balance(
            self.pool(),
            self.facility_id(),
            id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "controlled_balance_validation_failed",
                "Controlled register balance could not be validated.",
            )
        })?
        .ok_or_else(controlled_not_found)?;
        Ok(object(validation))
    }

    pub async fn list_discrepancies(
        &self,
        ctx: &hms_access::RequestContext,
        query: ControlledDiscrepancyListQuery,
    ) -> Result<ListResponse<ControlledDiscrepancyListItem>, ApiError> {
        require_controlled_access(ctx, self.facility_id())?;
        let (cursor, page_size) = decode_page(query.cursor.as_deref(), query.limit)?;
        let requested = i64::from(page_size) + 1;
        let rows = if let Some(register_id) = query.register_id {
            hms_db::inventory::list_controlled_register_discrepancies(
                self.pool(),
                self.facility_id(),
                register_id,
                cursor,
                requested,
            )
            .await
            .map_err(discrepancy_list_failed)?
            .ok_or_else(controlled_not_found)?
        } else {
            hms_db::inventory::list_controlled_discrepancies(
                self.pool(),
                self.facility_id(),
                cursor,
                requested,
            )
            .await
            .map_err(discrepancy_list_failed)?
        };
        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_count(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: CreateControlledSubstanceCountRequest,
    ) -> Result<ObjectResponse<ControlledSubstanceRegisterItem>, ApiError> {
        require_controlled_write_access(ctx, self.facility_id())?;
        require_non_negative(payload.actual_count, "actual_count")?;
        let witness_user_id = payload
            .witness_user_id
            .ok_or_else(|| validation_error("witness_user_id", "Witness is required."))?;
        let category = payload
            .category
            .ok_or_else(|| validation_error("category", "Discrepancy category is required."))?;
        let reason = normalize_text(
            payload.reason.or(payload.notes).unwrap_or_else(String::new),
            "reason",
        )?;
        let _entry = load_controlled_entry(self.pool(), self.facility_id(), id).await?;
        let entry = hms_db::inventory::create_controlled_count_authorized(
            self.pool(),
            NewControlledCount {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                register_entry_id: id,
                actual_count: payload.actual_count,
                witness_user_id,
                actor_user_id: ctx.user_id,
                category,
                reason,
                request_id: Some(ctx.request_id.clone()),
            },
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            controlled_write_error(
                error,
                "controlled_count_write_unconfirmed",
                "The controlled count outcome could not be confirmed. Review the saved register and stock before recording another count.",
            )
        })?;
        Ok(object(entry))
    }

    pub async fn create_movement(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateControlledSubstanceMovementRequest,
    ) -> Result<ObjectResponse<ControlledSubstanceRegisterItem>, ApiError> {
        require_controlled_write_access(ctx, self.facility_id())?;
        if payload.quantity_delta == 0 {
            return Err(validation_error(
                "quantity_delta",
                "This value cannot be zero.",
            ));
        }
        if payload.quantity_delta < 0 && payload.witness_user_id.is_none() {
            return Err(validation_error("witness_user_id", "Witness is required."));
        }
        let entry = hms_db::inventory::create_controlled_movement_authorized(
            self.pool(),
            NewControlledMovement {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                item_id: payload.item_id,
                location_id: payload.location_id,
                movement_type: payload.movement_type,
                quantity_delta: payload.quantity_delta,
                witness_user_id: payload.witness_user_id,
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
            },
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            controlled_write_error(
                error,
                "controlled_movement_write_unconfirmed",
                "The controlled movement outcome could not be confirmed. Review the saved register and stock before recording another movement.",
            )
        })?;
        Ok(object(entry))
    }

    pub async fn reconciliation_basis(
        &self,
        ctx: &hms_access::RequestContext,
        entry_id: Uuid,
    ) -> Result<ObjectResponse<ControlledStockReconciliationBasis>, ApiError> {
        require_controlled_write_access(ctx, self.facility_id())?;
        controlled_stock_reconciliation::basis(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            entry_id,
        )
        .await
        .map(object)
        .map_err(|error| reconciliation_error(error, false))
    }

    pub async fn prepare_reconciliation(
        &self,
        ctx: &hms_access::RequestContext,
        input: PrepareControlledStockReconciliation,
    ) -> Result<ObjectResponse<ControlledStockReconciliationReview>, ApiError> {
        require_controlled_write_access(ctx, self.facility_id())?;
        controlled_stock_reconciliation::prepare(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            input,
        )
        .await
        .map(object)
        .map_err(|error| reconciliation_error(error, true))
    }

    pub async fn reconciliation_review(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ControlledStockReconciliationReview>, ApiError> {
        require_controlled_write_access(ctx, self.facility_id())?;
        controlled_stock_reconciliation::review(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            id,
        )
        .await
        .map(object)
        .map_err(|error| reconciliation_error(error, false))
    }

    pub async fn approve_reconciliation(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        input: ApproveControlledStockReconciliation,
    ) -> Result<ObjectResponse<ControlledStockReconciliationReview>, ApiError> {
        require_controlled_write_access(ctx, self.facility_id())?;
        controlled_stock_reconciliation::approve(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            id,
            input,
        )
        .await
        .map(object)
        .map_err(|error| reconciliation_error(error, true))
    }
}

fn reconciliation_error(error: anyhow::Error, write: bool) -> ApiError {
    if crate::services::auth_factor::is_authority_error(&error) {
        return crate::services::auth_factor::error(error);
    }
    match error.downcast_ref::<ReconciliationError>() {
        Some(ReconciliationError::NotFound) => ApiError::not_found(
            "controlled_reconciliation_not_found", "The reconciliation record could not be found.",
        ),
        Some(ReconciliationError::InvalidInput) => ApiError::bad_request(
            "invalid_controlled_reconciliation", "Enter the physical count of the recorded stock and a distinct witness.",
        ),
        Some(ReconciliationError::InvalidWitness) => validation_error(
            "witness_user_id", "Choose an active local witness with controlled-stock authority.",
        ),
        Some(ReconciliationError::StaleBasis) => ApiError::conflict(
            "controlled_reconciliation_basis_changed", "Stock or register details changed. Review a fresh reconciliation.",
        ),
        Some(ReconciliationError::NoRecordedBatchBasis | ReconciliationError::InvalidRegisterHistory) => ApiError::conflict(
            "controlled_reconciliation_source_unavailable", "The recorded batches or register history require investigation.",
        ),
        Some(ReconciliationError::ReviewExpired) => ApiError::conflict(
            "controlled_reconciliation_review_expired", "This reconciliation review has expired. Prepare a fresh review.",
        ),
        Some(ReconciliationError::ReviewConflict) => ApiError::conflict(
            "controlled_reconciliation_review_conflict", "The submitted details differ from the saved review.",
        ),
        None if error.is::<ControlledWriteError>() => controlled_write_error(
            error, "controlled_reconciliation_write_unconfirmed", "The reconciliation outcome could not be confirmed.",
        ),
        None if write => ApiError::conflict(
            "controlled_reconciliation_write_unconfirmed", "The reconciliation outcome could not be confirmed. Check the exact review before submitting another command.",
        ),
        None => ApiError::conflict(
            "controlled_reconciliation_read_failed", "The reconciliation record could not be loaded.",
        ),
    }
}

fn controlled_write_error(
    error: anyhow::Error,
    unconfirmed_code: &'static str,
    unconfirmed_message: &'static str,
) -> ApiError {
    if crate::services::auth_factor::is_authority_error(&error) {
        return crate::services::auth_factor::error(error);
    }
    match error.downcast_ref::<ControlledWriteError>() {
        Some(ControlledWriteError::InvalidWitness) => validation_error(
            "witness_user_id",
            "Choose a distinct active witness in this facility.",
        ),
        Some(ControlledWriteError::InvalidLocation) => validation_error(
            "location_id",
            "Choose an active stock location in this facility.",
        ),
        Some(ControlledWriteError::BalanceReviewRequired) => ApiError::conflict(
            "controlled_balance_review_required",
            "The saved controlled register and physical stock do not agree. Review the records through a governed reconciliation process before another movement or count.",
        ),
        Some(ControlledWriteError::CountRequiresDedicatedCommand) => validation_error(
            "movement_type",
            "Record physical counts through the count form.",
        ),
        Some(ControlledWriteError::ReconciliationRequiresApproval) => validation_error(
            "movement_type",
            "Use the witnessed reconciliation workflow.",
        ),
        Some(ControlledWriteError::InvalidMovementQuantity) => validation_error(
            "quantity_delta",
            "Enter a positive quantity for a receipt or a negative quantity for a dispense.",
        ),
        None => ApiError::conflict(unconfirmed_code, unconfirmed_message),
    }
}

fn discrepancy_list_failed(_: anyhow::Error) -> ApiError {
    ApiError::conflict(
        "controlled_discrepancy_list_failed",
        "Controlled discrepancies could not be loaded.",
    )
}

fn require_controlled_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    require_inventory_access(ctx, facility_id, PermissionCode::ControlledSubstanceManage)
}

fn require_controlled_write_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    require_controlled_access(ctx, facility_id)?;
    hms_access::require_high_risk_facility_permission(
        ctx,
        facility_id,
        PermissionCode::ControlledSubstanceManage,
        Utc::now(),
    )
    .map_err(ApiError::from)
}

async fn load_controlled_entry(
    pool: &hms_db::PgPool,
    facility_id: Uuid,
    id: Uuid,
) -> Result<ControlledSubstanceRegisterItem, ApiError> {
    hms_db::inventory::get_controlled_register_entry(pool, facility_id, id)
        .await
        .map_err(|_| {
            ApiError::conflict(
                "controlled_register_load_failed",
                "Controlled register entry could not be loaded.",
            )
        })?
        .ok_or_else(controlled_not_found)
}

fn controlled_not_found() -> ApiError {
    ApiError::not_found(
        "controlled_register_not_found",
        "Controlled register entry could not be found.",
    )
}
