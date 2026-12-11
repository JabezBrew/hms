use crate::{
    cursor_list,
    error::ApiError,
    response::{object, ListResponse, ObjectResponse},
    state::AppState,
};
use hms_domain::{appointment_series::*, deployment::PermissionCode};
use uuid::Uuid;

fn actor(
    state: &AppState,
    ctx: &hms_access::RequestContext,
) -> hms_db::appointment_series::SeriesActor {
    hms_db::appointment_series::SeriesActor {
        facility_id: state.facility_id(),
        user_id: ctx.user_id,
        request_id: Some(ctx.request_id.clone()),
    }
}
fn permission(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    code: PermissionCode,
) -> Result<(), ApiError> {
    hms_access::require_patient_workflow_access(ctx, state.facility_id(), code)
        .map_err(ApiError::from)
}
async fn patient(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    id: Uuid,
) -> Result<(), ApiError> {
    let value = hms_db::patients::get_patient(state.db_pool(), state.facility_id(), id)
        .await
        .map_err(|_| ApiError::conflict("patient_load_failed", "The patient could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("patient_not_found", "The patient was not found."))?;
    hms_access::require_patient_demographics_access(ctx, &value).map_err(ApiError::from)?;
    Ok(())
}
async fn authorize_series(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    id: Uuid,
    code: PermissionCode,
) -> Result<Uuid, ApiError> {
    permission(state, ctx, code)?;
    let id = hms_db::appointment_series::series_patient(state.db_pool(), state.facility_id(), id)
        .await
        .map_err(|_| {
            ApiError::conflict(
                "appointment_series_read_failed",
                "The appointment series could not be loaded.",
            )
        })?
        .ok_or_else(not_found)?;
    patient(state, ctx, id).await?;
    Ok(id)
}
fn not_found() -> ApiError {
    ApiError::not_found(
        "appointment_series_not_found",
        "The appointment series was not found.",
    )
}
fn write_error(error: anyhow::Error, operation: &str) -> ApiError {
    use hms_db::appointment_series::SeriesError as E;
    use hms_db::care::BookingRejection as B;
    if let Some(error) = publication_error(&error) {
        return error;
    }
    if let Some(reason) = error.downcast_ref::<E>() {
        return match reason {
            E::Invalid => ApiError::bad_request("invalid_appointment_series", reason.message()),
            E::References => ApiError::conflict(
                "appointment_series_references_unavailable",
                reason.message(),
            ),
            E::SlotChanged => {
                ApiError::conflict("appointment_series_slot_changed", reason.message())
            }
            E::RequestConflict => {
                ApiError::conflict("appointment_series_request_conflict", reason.message())
            }
            E::SnapshotChanged => {
                ApiError::conflict("appointment_series_snapshot_changed", reason.message())
            }
            E::Incomplete => ApiError::conflict("appointment_series_unconfirmed", reason.message()),
            E::RecurrenceUnavailable => ApiError::conflict(
                "appointment_series_recurrence_unavailable",
                reason.message(),
            ),
        };
    }
    // These are explicit booking-policy rejections before the transaction commits.
    if matches!(
        error.downcast_ref::<B>(),
        Some(
            B::OutsideSessionTime
                | B::PractitionerMismatch
                | B::AppointmentTypeRequired
                | B::AppointmentTypeNotAllowed
                | B::BlockedTime
                | B::CapacityFull
                | B::OverbookingReasonRequired
                | B::OverbookingLimitFull
                | B::InactivePractitioner
                | B::PatientOverlap
                | B::PractitionerOverlap
                | B::BookingBusy
        )
    ) {
        return ApiError::conflict("appointment_series_slot_unavailable","A selected slot no longer satisfies capacity, service or blocked-time rules. Refresh the selected dates before booking.");
    }
    ApiError::conflict(if operation=="create"{"appointment_series_create_unconfirmed"}else{"appointment_series_cancel_unconfirmed"},"This change may already be saved. Review the appointment series before making another change.")
}

fn publication_error(error: &anyhow::Error) -> Option<ApiError> {
    use hms_db::care::lifecycle::CareLifecycleError;

    ApiError::network_publication(error).or_else(|| match error.downcast_ref() {
        Some(CareLifecycleError::Unavailable) => Some(ApiError::forbidden(
            "care_authorization_expired",
            "Current scheduling authority is required.",
        )),
        Some(CareLifecycleError::NotFound) => Some(ApiError::not_found(
            "patient_not_found",
            "The patient was not found.",
        )),
        _ => None,
    })
}

pub async fn preview_recurrence(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    rule: AppointmentSeriesRecurrenceRequest,
) -> Result<ObjectResponse<AppointmentSeriesRecurrencePreview>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentManage)?;
    patient(state, ctx, rule.patient_id).await?;
    let actor = super::care::care_actor(ctx, PermissionCode::AppointmentManage)?;
    let preview = hms_db::appointment_series::preview_recurrence(state.db_pool(), actor, rule)
        .await
        .map_err(|error| {
            if let Some(error) = publication_error(&error) {
                return error;
            }
            use hms_db::appointment_series::SeriesError as E;
            match error.downcast_ref::<E>() {
                Some(reason @ E::Invalid) => {
                    ApiError::bad_request("invalid_appointment_series_recurrence", reason.message())
                }
                Some(reason @ E::RecurrenceUnavailable) => ApiError::conflict(
                    "appointment_series_recurrence_unavailable",
                    reason.message(),
                ),
                _ => ApiError::conflict(
                    "appointment_series_recurrence_failed",
                    "Matching session slots could not be loaded.",
                ),
            }
        })?;
    Ok(object(preview))
}
pub async fn create(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    data: CreateAppointmentSeriesRequest,
) -> Result<ObjectResponse<AppointmentSeriesDetail>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentManage)?;
    patient(state, ctx, data.patient_id).await?;
    let actor = super::care::care_actor(ctx, PermissionCode::AppointmentManage)?;
    let saved = hms_db::appointment_series::create_series_authorized(state.db_pool(), actor, data)
        .await
        .map_err(|e| write_error(e, "create"))?;
    Ok(object(saved))
}
pub async fn get(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    id: Uuid,
) -> Result<ObjectResponse<AppointmentSeriesDetail>, ApiError> {
    authorize_series(state, ctx, id, PermissionCode::AppointmentView).await?;
    let saved = hms_db::appointment_series::get_series(state.db_pool(), state.facility_id(), id)
        .await
        .map_err(|_| {
            ApiError::conflict(
                "appointment_series_read_failed",
                "The complete appointment series could not be loaded.",
            )
        })?
        .ok_or_else(not_found)?;
    Ok(object(saved))
}
pub async fn by_request(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    id: Uuid,
) -> Result<ObjectResponse<AppointmentSeriesDetail>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentView)?;
    let series =
        hms_db::appointment_series::series_by_request(state.db_pool(), &actor(state, ctx), id)
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "appointment_series_read_failed",
                    "The booking result could not be checked.",
                )
            })?
            .ok_or_else(not_found)?;
    get(state, ctx, series).await
}
pub async fn list(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    query: AppointmentSeriesListQuery,
) -> Result<ListResponse<AppointmentSeriesListItem>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentView)?;
    patient(state, ctx, query.patient_id).await?;
    let page = cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        25,
        100,
        |occurred_at, id| hms_db::care::CareCursor { occurred_at, id },
    )
    .map_err(|_| ApiError::bad_request("invalid_cursor", "The series cursor is invalid."))?;
    let fetch_limit = page.fetch_limit();
    let rows = hms_db::appointment_series::list_series(
        state.db_pool(),
        state.facility_id(),
        query.patient_id,
        page.cursor,
        fetch_limit,
    )
    .await
    .map_err(|_| {
        ApiError::conflict(
            "appointment_series_read_failed",
            "Appointment series could not be loaded.",
        )
    })?;
    Ok(cursor_list::page_response(rows, page.limit, |r| {
        cursor_list::encode_cursor(r.created_at, r.id)
    }))
}
pub async fn cancel_future(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    id: Uuid,
    data: CancelFutureAppointmentsRequest,
) -> Result<ObjectResponse<AppointmentSeriesCancellationReceipt>, ApiError> {
    let patient_id = authorize_series(state, ctx, id, PermissionCode::AppointmentManage).await?;
    let authority = super::care::care_actor(ctx, PermissionCode::AppointmentManage)?;
    let saved = hms_db::appointment_series::cancel_future_authorized(
        state.db_pool(),
        authority,
        id,
        patient_id,
        data,
    )
    .await
    .map_err(|e| write_error(e, "cancel"))?
    .ok_or_else(not_found)?;
    Ok(object(saved))
}

fn schedule_error(error: anyhow::Error, write: bool) -> ApiError {
    if let Some(error) = publication_error(&error) {
        return error;
    }
    use hms_db::appointment_series::SeriesScheduleError as E;
    match error.downcast_ref::<E>() {
        Some(E::Invalid) => ApiError::bad_request(
            "appointment_series_schedule_invalid",
            "Review the exact slots and choose a future booking time and expiry.",
        ),
        Some(E::Disabled) => ApiError::conflict(
            "appointment_series_automation_disabled",
            "Automatic appointment booking is disabled for this facility.",
        ),
        Some(E::ConfigurationChanged) => ApiError::conflict(
            "appointment_series_automation_changed",
            "The facility booking setting changed. Review the current setting.",
        ),
        Some(E::RequestConflict) => ApiError::conflict(
            "appointment_series_schedule_request_conflict",
            "This request reference was already used for a different booking plan.",
        ),
        Some(E::Final) => ApiError::conflict(
            "appointment_series_schedule_final",
            "This booking schedule is already final.",
        ),
        None if write => ApiError::conflict(
            "appointment_series_schedule_unconfirmed",
            "Review the saved booking schedule before trying again.",
        ),
        None => ApiError::conflict(
            "appointment_series_schedule_load_failed",
            "Booking schedules could not be loaded.",
        ),
    }
}

fn schedule_not_found() -> ApiError {
    ApiError::not_found(
        "appointment_series_schedule_not_found",
        "Booking schedule was not found.",
    )
}

pub async fn get_automation(
    state: &AppState,
    ctx: &hms_access::RequestContext,
) -> Result<ObjectResponse<AppointmentSeriesAutomation>, ApiError> {
    let admin = hms_access::require_admin_authority_access(ctx, state.facility_id()).is_ok();
    if !admin {
        permission(state, ctx, PermissionCode::AppointmentManage)?;
    }
    let mut value =
        hms_db::appointment_series::series_automation(state.db_pool(), state.facility_id())
            .await
            .map_err(|e| schedule_error(e, false))?;
    if !admin {
        value.service_identity_id = None;
    }
    Ok(object(value))
}

pub async fn put_automation(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    input: UpdateAppointmentSeriesAutomation,
) -> Result<ObjectResponse<AppointmentSeriesAutomation>, ApiError> {
    super::admin::require_high_risk_admin_access(
        ctx,
        state.facility_id(),
        PermissionCode::AdminAuthorityManage,
    )?;
    if ctx.offsite != hms_access::OffsiteState::Onsite {
        return Err(ApiError::forbidden(
            "appointment_series_automation_onsite_required",
            "Use the facility network to change automatic booking settings.",
        ));
    }
    let actor = super::auth_factor::privileged_actor(ctx)?;
    let value = hms_db::appointment_series::update_series_automation(state.db_pool(), actor, input)
        .await
        .map_err(|error| {
            if error.is::<hms_db::auth::assurance::FactorError>() {
                return ApiError::forbidden(
                    "passkey_verification_required",
                    "Verify your passkey again to change automatic booking settings.",
                );
            }
            schedule_error(error, true)
        })?;
    Ok(object(value))
}

pub async fn create_schedule(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    input: CreateAppointmentSeriesScheduleRequest,
) -> Result<ObjectResponse<AppointmentSeriesSchedule>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentManage)?;
    patient(state, ctx, input.patient_id).await?;
    let actor = super::care::care_actor(ctx, PermissionCode::AppointmentManage)?;
    let schedule =
        hms_db::appointment_series::schedule_appointment_series(state.db_pool(), actor, input)
            .await
            .map_err(|e| schedule_error(e, true))?;
    Ok(object(schedule))
}

pub async fn list_schedules(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    input: AppointmentSeriesScheduleListQuery,
) -> Result<ListResponse<AppointmentSeriesSchedule>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentManage)?;
    patient(state, ctx, input.patient_id).await?;
    let page = cursor_list::page_request(
        input.cursor.as_deref(),
        input.limit,
        25,
        100,
        |occurred_at, id| hms_db::care::CareCursor { occurred_at, id },
    )?;
    let fetch_limit = page.fetch_limit();
    let rows = hms_db::appointment_series::list_series_schedules(
        state.db_pool(),
        state.facility_id(),
        ctx.user_id,
        input.patient_id,
        page.cursor,
        fetch_limit,
    )
    .await
    .map_err(|e| schedule_error(e, false))?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.reviewed_at, row.id)
    }))
}

pub async fn schedule_by_request(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    client_request_id: Uuid,
    patient_id: Uuid,
) -> Result<ObjectResponse<AppointmentSeriesScheduleReceipt>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentManage)?;
    let actor = super::care::care_actor(ctx, PermissionCode::AppointmentManage)?;
    let saved = hms_db::appointment_series::series_schedule_receipt(
        state.db_pool(),
        actor,
        patient_id,
        client_request_id,
    )
    .await
    .map_err(|error| {
        if error.downcast_ref::<hms_db::care::lifecycle::CareLifecycleError>()
            == Some(&hms_db::care::lifecycle::CareLifecycleError::NotFound)
        {
            return schedule_not_found();
        }
        schedule_error(error, false)
    })?
    .ok_or_else(schedule_not_found)?;
    Ok(object(saved))
}

pub async fn revoke_schedule(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    id: Uuid,
) -> Result<ObjectResponse<AppointmentSeriesSchedule>, ApiError> {
    permission(state, ctx, PermissionCode::AppointmentManage)?;
    let patient_id = hms_db::appointment_series::series_schedule_patient(
        state.db_pool(),
        state.facility_id(),
        ctx.user_id,
        id,
    )
    .await
    .map_err(|e| schedule_error(e, false))?
    .ok_or_else(schedule_not_found)?;
    patient(state, ctx, patient_id).await?;
    let actor = super::care::care_actor(ctx, PermissionCode::AppointmentManage)?;
    let saved = hms_db::appointment_series::revoke_appointment_series_schedule(
        state.db_pool(),
        actor,
        id,
        patient_id,
    )
    .await
    .map_err(|e| schedule_error(e, true))?
    .ok_or_else(schedule_not_found)?;
    Ok(object(saved))
}
