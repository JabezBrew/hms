use hms_db::billing::cash_movements::{self, CashMovementError};
use hms_db::billing::cash_review::{self, CashReviewError};
use hms_db::billing::{CashSessionFilters, NewCashSession};
use hms_domain::billing::{
    CashDrawerListItem, CashMovement, CashMovementListQuery, CashMovementReceipt,
    CashSessionListItem, CashSessionListQuery, CashSessionReviewDetail, CloseCashSessionRequest,
    OpenCashSessionRequest, RecordCashMovementRequest, RecordCashSessionReviewRequest,
};
use hms_domain::deployment::PermissionCode;
use uuid::Uuid;

use super::common;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::services::auth_factor;
use crate::state::AppState;

#[derive(Clone)]
pub struct CashControlService {
    state: AppState,
}

impl CashControlService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_cash_drawers(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<ListResponse<CashDrawerListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let drawers = hms_db::billing::list_cash_drawers(self.pool(), self.facility_id())
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "cash_drawer_list_failed",
                    "Cash drawers could not be loaded.",
                )
            })?;

        Ok(common::static_list(drawers))
    }

    pub async fn list_cash_sessions(
        &self,
        ctx: &hms_access::RequestContext,
        query: CashSessionListQuery,
    ) -> Result<ListResponse<CashSessionListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_cash_sessions(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            CashSessionFilters {
                status: query.status,
                opened_by_user_id: query.mine.unwrap_or(false).then_some(ctx.user_id),
                search: query.search,
                is_flagged: query.is_flagged,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "cash_session_list_failed",
                "Cash sessions could not be loaded.",
            )
        })?;

        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.opened_at, item.id)
        }))
    }

    pub async fn get_cash_session(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<CashSessionListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let session = hms_db::billing::get_cash_session(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "cash_session_detail_failed",
                    "Cash session could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found("cash_session_not_found", "Cash session was not found.")
            })?;

        Ok(object(session))
    }

    pub async fn open_cash_session(
        &self,
        ctx: &hms_access::RequestContext,
        payload: OpenCashSessionRequest,
    ) -> Result<ObjectResponse<CashSessionListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_non_negative(payload.opening_float_minor, "opening_float_minor")?;
        let session = hms_db::billing::open_cash_session(
            self.pool(),
            NewCashSession {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                drawer_id: payload.drawer_id,
                opening_float_minor: payload.opening_float_minor,
                actor_user_id: ctx.user_id,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "cash_session_open_failed",
                "Cash session could not be opened.",
            )
        })?;

        Ok(object(session))
    }

    pub async fn close_cash_session(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: CloseCashSessionRequest,
    ) -> Result<ObjectResponse<CashSessionListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_non_negative(payload.counted_cash_minor, "counted_cash_minor")?;
        let session = hms_db::billing::close_cash_session(
            self.pool(),
            self.facility_id(),
            id,
            payload.counted_cash_minor,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "cash_session_close_failed",
                "Cash session could not be closed.",
            )
        })?
        .ok_or_else(|| {
            ApiError::not_found("cash_session_not_found", "Open cash session was not found.")
        })?;

        Ok(object(session))
    }

    pub async fn get_cash_session_review(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        request_id: Option<Uuid>,
    ) -> Result<ObjectResponse<CashSessionReviewDetail>, ApiError> {
        self.require_review_access(ctx)?;
        let actor = auth_factor::privileged_actor(ctx)?;
        Ok(object(
            cash_review::get(self.pool(), actor, id, request_id)
                .await
                .map_err(review_error)?,
        ))
    }

    pub async fn record_cash_session_review(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        request: RecordCashSessionReviewRequest,
    ) -> Result<ObjectResponse<CashSessionReviewDetail>, ApiError> {
        self.require_review_access(ctx)?;
        let actor = auth_factor::privileged_actor(ctx)?;
        Ok(object(
            cash_review::record(self.pool(), actor, id, request)
                .await
                .map_err(review_error)?,
        ))
    }

    pub async fn list_cash_movements(
        &self,
        ctx: &hms_access::RequestContext,
        session_id: Uuid,
        query: CashMovementListQuery,
    ) -> Result<ListResponse<CashMovement>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let actor = auth_factor::privileged_actor(ctx)?;
        let (cursor, size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let movements =
            cash_movements::list(self.pool(), actor, session_id, cursor, size as i64 + 1)
                .await
                .map_err(|error| movement_error(error, false))?;
        Ok(common::page_response(movements, size, |row| {
            common::encode_cursor(row.recorded_at, row.id)
        }))
    }

    pub async fn record_cash_movement(
        &self,
        ctx: &hms_access::RequestContext,
        session_id: Uuid,
        request: RecordCashMovementRequest,
    ) -> Result<ObjectResponse<CashMovementReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        hms_access::require_offsite_write_allowed(ctx)?;
        let mut actor = auth_factor::privileged_actor(ctx)?;
        if ctx.offsite == hms_access::OffsiteState::OffsiteFreshReauth {
            actor.identity.valid_until = actor.identity.valid_until.min(ctx.reauth.required_after);
        }
        Ok(object(
            cash_movements::record(self.pool(), actor, session_id, request)
                .await
                .map_err(|error| movement_error(error, true))?,
        ))
    }

    pub async fn own_cash_movement_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        session_id: Uuid,
        request_id: Uuid,
    ) -> Result<ObjectResponse<CashMovementReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        let actor = auth_factor::privileged_actor(ctx)?;
        Ok(object(
            cash_movements::own_receipt(self.pool(), actor, session_id, request_id)
                .await
                .map_err(|error| movement_error(error, false))?,
        ))
    }

    fn require_review_access(&self, ctx: &hms_access::RequestContext) -> Result<(), ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_billing_high_risk_access(ctx, self.facility_id())
    }
}

fn review_error(error: anyhow::Error) -> ApiError {
    match error.downcast_ref::<CashReviewError>() {
        Some(CashReviewError::NotFound) => ApiError::not_found(
            "cash_session_review_not_found",
            "Cash session or saved review was not found.",
        ),
        Some(CashReviewError::InvalidClose | CashReviewError::CloseChanged) => ApiError::conflict(
            "cash_session_close_changed",
            "Review the saved close balance for this session.",
        ),
        Some(CashReviewError::AlreadyReviewed) => ApiError::conflict(
            "cash_session_already_reviewed",
            "A review has already been recorded.",
        ),
        Some(CashReviewError::RequestConflict) => ApiError::conflict(
            "cash_session_review_request_conflict",
            "This request was used for a different review.",
        ),
        Some(CashReviewError::InvalidInput) => ApiError::bad_request(
            "invalid_cash_session_review",
            "Use a valid review reference and a note within 1,000 UTF-8 bytes.",
        ),
        None if auth_factor::is_authority_error(&error) => auth_factor::error(error),
        None => ApiError::conflict(
            "cash_session_review_unconfirmed",
            "Check the saved review before trying again.",
        ),
    }
}

fn movement_error(error: anyhow::Error, write: bool) -> ApiError {
    match error.downcast_ref::<CashMovementError>() {
        Some(CashMovementError::NotFound) => ApiError::not_found(
            "cash_movement_not_found",
            "The cash session or original movement was not found.",
        ),
        Some(CashMovementError::NotOwner) => ApiError::forbidden(
            "cash_movement_not_owner",
            "Only the cashier who opened this session can record its movements.",
        ),
        Some(CashMovementError::Closed) => ApiError::conflict(
            "cash_movement_session_closed",
            "The cash session is closed.",
        ),
        Some(CashMovementError::InvalidInput) => ApiError::bad_request(
            "cash_movement_invalid",
            "Review the movement type, direction, amount and optional details.",
        ),
        Some(CashMovementError::CurrencyChanged) => ApiError::conflict(
            "cash_movement_currency_changed",
            "The cash session currency changed. Reload the session.",
        ),
        Some(CashMovementError::InsufficientCash) => ApiError::conflict(
            "cash_movement_balance_invalid",
            "This amount would take the expected cash outside the valid balance.",
        ),
        Some(CashMovementError::RequestConflict) => ApiError::conflict(
            "cash_movement_request_conflict",
            "This request was used for a different movement.",
        ),
        None if auth_factor::is_authority_error(&error) => auth_factor::error(error),
        None if write => ApiError::conflict(
            "cash_movement_write_unconfirmed",
            "Check the original cash movement before trying again.",
        ),
        None => ApiError::conflict(
            "cash_movement_read_unavailable",
            "The cash movements could not be loaded.",
        ),
    }
}
