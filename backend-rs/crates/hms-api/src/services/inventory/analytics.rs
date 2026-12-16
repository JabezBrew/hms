use chrono::TimeDelta;
use hms_db::inventory::{analytics, read_access::InventoryReadActor};
use hms_domain::{
    deployment::PermissionCode,
    inventory::{PostedDispensingItem, PostedDispensingQuery},
};

use super::common::{decode_page, encode_cursor, page_response, require_inventory_access};
use crate::{
    error::ApiError, extractors::NetworkContext, response::ListResponse,
    services::clinical::prescription_courses::authorization, state::AppState,
};

pub(crate) async fn posted_dispensing(
    state: &AppState,
    network: &NetworkContext,
    query: PostedDispensingQuery,
) -> Result<ListResponse<PostedDispensingItem>, ApiError> {
    let context = &network.context;
    let facility_id = state.facility_id();
    require_inventory_access(context, facility_id, PermissionCode::InventoryView)?;
    let duration = query.end_at - query.start_at;
    if duration <= TimeDelta::zero() || duration > TimeDelta::days(365) {
        return Err(invalid_query());
    }
    let (cursor, size) = decode_page(query.cursor.as_deref(), query.limit)?;
    if cursor.as_ref().is_some_and(|anchor| {
        anchor.occurred_at < query.start_at || anchor.occurred_at >= query.end_at
    }) {
        return Err(invalid_query());
    }
    let actor = InventoryReadActor {
        facility_id,
        user_id: context.user_id,
        request_id: context.request_id.clone(),
        authorization: authorization(context, network.authorization_deadline),
    };
    let rows = analytics::posted_dispensing(
        state.background_pool(),
        actor,
        query.start_at,
        query.end_at,
        cursor,
        i64::from(size) + 1,
    )
    .await
    .map_err(read_error)?;
    Ok(page_response(rows, size, |row| {
        encode_cursor(row.posted_at, row.id)
    }))
}

pub(crate) fn invalid_query() -> ApiError {
    ApiError::bad_request(
        "posted_dispensing_invalid_query",
        "Choose a valid report window of up to 365 days.",
    )
}

fn read_error(error: anyhow::Error) -> ApiError {
    use hms_db::{
        clinical::{
            medication_access::MedicationAccessError, prescription_courses::PrescriptionCourseError,
        },
        inventory::read_access::InventoryReadError,
        network::NetworkPublicationError,
    };

    if error.is::<InventoryReadError>()
        || error.is::<PrescriptionCourseError>()
        || error.is::<MedicationAccessError>()
        || error.is::<NetworkPublicationError>()
    {
        return ApiError::forbidden(
            "posted_dispensing_authority_required",
            "Current inventory read authority is required.",
        );
    }
    ApiError::conflict(
        "posted_dispensing_load_failed",
        "Posted dispensing could not be loaded.",
    )
}
