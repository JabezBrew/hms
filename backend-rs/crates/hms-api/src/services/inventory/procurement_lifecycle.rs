use super::common::{decode_page, encode_cursor, page_response, require_inventory_access};
use crate::{
    cursor_list::{self, CursorListError},
    error::ApiError,
    extractors::NetworkContext,
    response::{object, ListResponse, ObjectResponse},
    services::clinical::prescription_courses::authorization,
    state::AppState,
};
use hms_db::inventory::{
    items::{InventoryItemActor, InventoryItemError},
    procurement_lifecycle::{self as db, ProcurementError as E},
    read_access::{InventoryReadActor, InventoryReadError},
};
use hms_domain::{deployment::PermissionCode, inventory_procurement::*};
use uuid::Uuid;

pub async fn list(
    state: &AppState,
    network: &NetworkContext,
    query: ProcurementQuery,
) -> Result<ListResponse<ProcurementSummary>, ApiError> {
    let actor = reader(state, network)?;
    let (cursor, size) = decode_page(query.cursor.as_deref(), query.limit)?;
    let rows = db::list(state.db_pool(), actor, cursor, i64::from(size) + 1)
        .await
        .map_err(|error| problem(error, false))?;
    Ok(page_response(rows, size, |row| {
        encode_cursor(row.created_at, row.id)
    }))
}

pub async fn detail(
    state: &AppState,
    network: &NetworkContext,
    id: Uuid,
) -> Result<ObjectResponse<ProcurementCase>, ApiError> {
    let result = db::detail(state.db_pool(), reader(state, network)?, id)
        .await
        .map_err(|error| problem(error, false))?
        .ok_or_else(not_found)?;
    Ok(object(result))
}

pub async fn posted_deliveries(
    state: &AppState,
    network: &NetworkContext,
    id: Uuid,
    query: ProcurementQuery,
) -> Result<ListResponse<ProcurementPostedLot>, ApiError> {
    let actor = reader(state, network)?;
    let page = cursor_list::page_request_with(
        query.cursor.as_deref(),
        query.limit,
        25,
        100,
        posted_lot_cursor,
    )?;
    let fetch_limit = page.fetch_limit();
    let rows = db::list_posted_deliveries(state.db_pool(), actor, id, page.cursor, fetch_limit)
        .await
        .map_err(|error| problem(error, false))?
        .ok_or_else(not_found)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        format!("posted-lot:{}:{}", row.posted_version, row.item_id)
    }))
}

fn posted_lot_cursor(value: &str) -> Result<db::PostedLotCursor, CursorListError> {
    let (version, item) = value
        .strip_prefix("posted-lot:")
        .and_then(|position| position.split_once(':'))
        .ok_or(CursorListError::InvalidCursor)?;
    let posted_version = version
        .parse::<i32>()
        .ok()
        .filter(|version| *version > 0)
        .ok_or(CursorListError::InvalidCursor)?;
    let item_id = item.parse().map_err(|_| CursorListError::InvalidCursor)?;
    Ok(db::PostedLotCursor {
        posted_version,
        item_id,
    })
}

pub async fn command(
    state: &AppState,
    network: &NetworkContext,
    input: ProcurementCommand,
) -> Result<ObjectResponse<ProcurementCommandReceipt>, ApiError> {
    let result = db::apply(state.db_pool(), manager(state, network)?, input)
        .await
        .map_err(|error| problem(error, true))?
        .ok_or_else(not_found)?;
    Ok(object(result))
}

pub async fn receipt(
    state: &AppState,
    network: &NetworkContext,
    id: Uuid,
) -> Result<ObjectResponse<ProcurementCommandReceipt>, ApiError> {
    let result = db::original_receipt(state.db_pool(), manager(state, network)?, id)
        .await
        .map_err(|error| problem(error, false))?
        .ok_or_else(|| {
            ApiError::not_found(
                "procurement_receipt_not_found",
                "Original procurement command receipt could not be found.",
            )
        })?;
    Ok(object(result))
}

fn not_found() -> ApiError {
    ApiError::not_found(
        "procurement_not_found",
        "Purchase requisition could not be found.",
    )
}

fn manager(state: &AppState, network: &NetworkContext) -> Result<InventoryItemActor, ApiError> {
    let facility_id = state.facility_id();
    let context = &network.context;
    require_inventory_access(context, facility_id, PermissionCode::InventoryManage)?;
    Ok(InventoryItemActor {
        facility_id,
        user_id: context.user_id,
        request_id: context.request_id.clone(),
        authorization: authorization(context, network.authorization_deadline),
    })
}

fn reader(state: &AppState, network: &NetworkContext) -> Result<InventoryReadActor, ApiError> {
    let facility_id = state.facility_id();
    let context = &network.context;
    require_inventory_access(context, facility_id, PermissionCode::InventoryView)?;
    Ok(InventoryReadActor {
        facility_id,
        user_id: context.user_id,
        request_id: context.request_id.clone(),
        authorization: authorization(context, network.authorization_deadline),
    })
}

pub(crate) fn invalid() -> ApiError {
    ApiError::bad_request(
        "procurement_invalid",
        "Provide the required reviewed procurement fields.",
    )
}

fn problem(error: anyhow::Error, write: bool) -> ApiError {
    if let Some(error) = error.downcast_ref::<E>() {
        let (code, message) = match error {
            E::Invalid => return invalid(),
            E::Busy => (
                "procurement_busy",
                "The procurement record or a stock reference is in use. Review it again.",
            ),
            E::RequestConflict => (
                "procurement_request_conflict",
                "This request reference belongs to another command.",
            ),
            E::VersionConflict => (
                "procurement_version_conflict",
                "The procurement record changed. Review the latest version.",
            ),
            E::ReferencesUnavailable => (
                "procurement_reference_unavailable",
                "Select active local inventory references and review their current units.",
            ),
            E::ReceiptMismatch => (
                "procurement_receipt_mismatch",
                "Enter one lot per delivered item, up to its remaining ordered quantity.",
            ),
            E::ExpiredStock => (
                "procurement_expired_stock",
                "One or more lots are expired. Correct or reject the receipt before posting.",
            ),
            E::EvidenceUnavailable => (
                "procurement_evidence_unavailable",
                "This record requires inventory review before it can continue.",
            ),
        };
        return ApiError::conflict(code, message);
    }
    if error.is::<InventoryReadError>()
        || error.is::<InventoryItemError>()
        || error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>()
        || error.is::<hms_db::clinical::medication_access::MedicationAccessError>()
        || error.is::<hms_db::network::NetworkPublicationError>()
    {
        return ApiError::forbidden(
            "procurement_authority_required",
            "Current inventory authority, session and network proof are required.",
        );
    }
    if write {
        ApiError::conflict("procurement_command_unconfirmed", "The command could not be confirmed. Check its original receipt before submitting again.")
    } else {
        ApiError::conflict(
            "procurement_load_failed",
            "The procurement record could not be loaded.",
        )
    }
}
