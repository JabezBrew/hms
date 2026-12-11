use chrono::{DateTime, Duration, Utc};
use hms_access::{OffsiteState, RequestContext};
use hms_db::{auth::WebAuthnActor, roster as db};
use hms_domain::roster::{
    AddRosterMembership, AmendRosterTeamCoverage, ApplyRosterTeamPlan, CancelRosterTeamDraft,
    CreateRosterDutyType, CreateRosterTeam, EndRosterMembership, OverrideRosterEntry,
    PublishRoster, RosterCommandReceipt, RosterDutyType, RosterEntry, RosterMembership,
    RosterPractitioner, RosterStatus, RosterTeam, RosterTeamCoverageReview, RosterTeamDraft,
    RosterTeamPlan, RosterTeamPreview, RosterUnit, SaveRosterEntry, MAX_WINDOW_DAYS,
};
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    cursor_list::{self, CursorPage},
    error::ApiError,
    response::{object, ListResponse, ObjectResponse},
    services::auth_factor,
    state::AppState,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RosterPurpose {
    #[default]
    View,
    Manage,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterUnitsQuery {
    pub purpose: Option<RosterPurpose>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterPageQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterPractitionersQuery {
    pub search: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterEntriesQuery {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub include_drafts: Option<bool>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterOnDutyQuery {
    pub at: DateTime<Utc>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

type RosterCursor = (DateTime<Utc>, Uuid);

fn authorize(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Option<Uuid>,
    purpose: RosterPurpose,
) -> Result<(), ApiError> {
    hms_access::require_roster_access(
        ctx,
        state.facility_id(),
        department_id,
        matches!(purpose, RosterPurpose::Manage),
    )
    .map_err(|_| denied())
}

fn denied() -> ApiError {
    ApiError::forbidden(
        "roster_scope_denied",
        "Current access to this department roster is required.",
    )
}

fn read_actor(ctx: &RequestContext) -> Result<WebAuthnActor, ApiError> {
    Ok(WebAuthnActor {
        facility_id: ctx.facility_id,
        user_id: ctx.user_id,
        session_id: ctx.session_id,
        session_version: ctx.session_version,
        permission_version: ctx.permission_version,
        active_profile: ctx.active_profile,
        valid_until: ctx
            .authorization_deadline
            .ok_or_else(ApiError::unauthorized)?,
        request_id: ctx.request_id.clone(),
    })
}

fn command_actor(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
) -> Result<hms_db::auth::assurance::BusinessFactorActor, ApiError> {
    authorize(state, ctx, Some(department_id), RosterPurpose::Manage)?;
    hms_access::require_offsite_write_allowed(ctx).map_err(ApiError::from)?;
    let mut actor = auth_factor::privileged_actor(ctx)?;
    if ctx.offsite == OffsiteState::OffsiteFreshReauth {
        actor.identity.valid_until = actor.identity.valid_until.min(ctx.reauth.required_after);
    }
    Ok(actor)
}

fn page(cursor: Option<&str>, limit: Option<u8>) -> Result<CursorPage<RosterCursor>, ApiError> {
    cursor_list::page_request(cursor, limit, 25, 100, |time, id| (time, id)).map_err(|_| {
        ApiError::bad_request("invalid_roster_cursor", "Use a valid roster page cursor.")
    })
}

fn read_error(error: anyhow::Error) -> ApiError {
    let code = error
        .downcast_ref::<sqlx::Error>()
        .and_then(sqlx::Error::as_database_error)
        .and_then(sqlx::error::DatabaseError::code);
    if matches!(code.as_deref(), Some("55P03" | "40P01" | "57014")) {
        return ApiError::conflict(
            "roster_read_busy",
            "The department roster is in use. Try again.",
        );
    }
    map_error(error, false)
}

fn write_error(error: anyhow::Error) -> ApiError {
    map_error(error, true)
}

fn map_error(error: anyhow::Error, write: bool) -> ApiError {
    if auth_factor::is_authority_error(&error) {
        return auth_factor::error(error);
    }
    use db::RosterError::*;
    match error.downcast_ref::<db::RosterError>() {
        Some(Denied) => denied(),
        Some(NotFound) => ApiError::not_found(
            "roster_not_found",
            "The roster item or original receipt was not found.",
        ),
        Some(Invalid) => ApiError::bad_request(
            "invalid_roster_request",
            "Review the required roster fields, dates and request reference.",
        ),
        Some(Conflict) => ApiError::conflict(
            "roster_conflict",
            "The reviewed roster command conflicts with existing roster data.",
        ),
        Some(Stale) => ApiError::conflict(
            "roster_version_conflict",
            "The roster changed. Review its current version before continuing.",
        ),
        Some(Overlap) => ApiError::conflict(
            "roster_overlap",
            "This shift overlaps an existing duty assignment.",
        ),
        None if write => ApiError::conflict(
            "roster_write_unconfirmed",
            "Check the original request receipt before trying another roster change.",
        ),
        None => ApiError::conflict(
            "roster_read_failed",
            "The department roster could not be loaded.",
        ),
    }
}

pub async fn units(
    state: &AppState,
    ctx: &RequestContext,
    query: RosterUnitsQuery,
) -> Result<ListResponse<RosterUnit>, ApiError> {
    let purpose = query.purpose.unwrap_or_default();
    authorize(state, ctx, None, purpose)?;
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::units(
        state.db_pool(),
        read_actor(ctx)?,
        matches!(purpose, RosterPurpose::Manage),
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.created_at, row.id)
    }))
}

pub async fn duty_types(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    query: RosterPageQuery,
) -> Result<ListResponse<RosterDutyType>, ApiError> {
    authorize(state, ctx, Some(department_id), RosterPurpose::View)?;
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::duty_types(
        state.db_pool(),
        read_actor(ctx)?,
        department_id,
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.created_at, row.id)
    }))
}

pub async fn practitioners(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    query: RosterPractitionersQuery,
) -> Result<ListResponse<RosterPractitioner>, ApiError> {
    authorize(state, ctx, Some(department_id), RosterPurpose::Manage)?;
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::practitioners(
        state.db_pool(),
        read_actor(ctx)?,
        department_id,
        query.search.as_deref(),
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.created_at, row.id)
    }))
}

pub async fn entries(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    query: RosterEntriesQuery,
) -> Result<ListResponse<RosterEntry>, ApiError> {
    let (purpose, status) = if query.include_drafts == Some(true) {
        (RosterPurpose::Manage, None)
    } else {
        (RosterPurpose::View, Some(RosterStatus::Published))
    };
    authorize(state, ctx, Some(department_id), purpose)?;
    if query.from >= query.to
        || query.to.signed_duration_since(query.from) > Duration::days(MAX_WINDOW_DAYS)
    {
        return Err(ApiError::bad_request(
            "invalid_roster_window",
            "Choose a roster period of up to 31 days with an end after its start.",
        ));
    }
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::entries(
        state.db_pool(),
        read_actor(ctx)?,
        department_id,
        query.from,
        query.to,
        status,
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.starts_at, row.id)
    }))
}

pub async fn on_duty(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    query: RosterOnDutyQuery,
) -> Result<ListResponse<RosterEntry>, ApiError> {
    authorize(state, ctx, Some(department_id), RosterPurpose::View)?;
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::on_duty(
        state.db_pool(),
        read_actor(ctx)?,
        department_id,
        Some(query.at),
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.starts_at, row.id)
    }))
}

pub async fn entry(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    entry_id: Uuid,
) -> Result<ObjectResponse<RosterEntry>, ApiError> {
    authorize(state, ctx, Some(department_id), RosterPurpose::View)?;
    let entry = db::entry(state.db_pool(), read_actor(ctx)?, department_id, entry_id)
        .await
        .map_err(read_error)?;
    Ok(object(entry))
}

pub async fn receipt(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    client_request_id: Uuid,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    authorize(state, ctx, Some(department_id), RosterPurpose::Manage)?;
    Ok(object(
        db::receipt(
            state.db_pool(),
            auth_factor::privileged_actor(ctx)?,
            department_id,
            client_request_id,
        )
        .await
        .map_err(read_error)?,
    ))
}

pub async fn create_duty_type(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    input: CreateRosterDutyType,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    Ok(object(
        db::create_duty_type(
            state.db_pool(),
            command_actor(state, ctx, department_id)?,
            department_id,
            input,
        )
        .await
        .map_err(write_error)?,
    ))
}

pub async fn create_entry(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    input: SaveRosterEntry,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    Ok(object(
        db::create_entry(
            state.db_pool(),
            command_actor(state, ctx, department_id)?,
            department_id,
            input,
        )
        .await
        .map_err(write_error)?,
    ))
}

pub async fn publish(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    input: PublishRoster,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    Ok(object(
        db::publish(
            state.db_pool(),
            command_actor(state, ctx, department_id)?,
            department_id,
            input,
        )
        .await
        .map_err(write_error)?,
    ))
}

pub async fn override_entry(
    state: &AppState,
    ctx: &RequestContext,
    department_id: Uuid,
    entry_id: Uuid,
    input: OverrideRosterEntry,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    Ok(object(
        db::override_entry(
            state.db_pool(),
            command_actor(state, ctx, department_id)?,
            department_id,
            entry_id,
            input,
        )
        .await
        .map_err(write_error)?,
    ))
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterMembershipQuery {
    pub team_id: Option<Uuid>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

pub async fn teams(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    query: RosterPageQuery,
) -> Result<ListResponse<RosterTeam>, ApiError> {
    authorize(state, ctx, Some(department), RosterPurpose::View)?;
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::teams(
        state.db_pool(),
        read_actor(ctx)?,
        department,
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.created_at, row.id)
    }))
}

pub async fn memberships(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    query: RosterMembershipQuery,
) -> Result<ListResponse<RosterMembership>, ApiError> {
    authorize(state, ctx, Some(department), RosterPurpose::Manage)?;
    let page = page(query.cursor.as_deref(), query.limit)?;
    let rows = db::memberships(
        state.db_pool(),
        read_actor(ctx)?,
        department,
        query.team_id,
        page.cursor,
        page.fetch_limit(),
    )
    .await
    .map_err(read_error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.created_at, row.id)
    }))
}

pub async fn create_team(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    body: CreateRosterTeam,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    let receipt = db::create_team(
        state.db_pool(),
        command_actor(state, ctx, department)?,
        department,
        body,
    )
    .await
    .map_err(write_error)?;
    Ok(object(receipt))
}

pub async fn add_membership(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    body: AddRosterMembership,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    let receipt = db::add_membership(
        state.db_pool(),
        command_actor(state, ctx, department)?,
        department,
        body,
    )
    .await
    .map_err(write_error)?;
    Ok(object(receipt))
}

pub async fn end_membership(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    membership_id: Uuid,
    body: EndRosterMembership,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    let receipt = db::end_membership(
        state.db_pool(),
        command_actor(state, ctx, department)?,
        department,
        membership_id,
        body,
    )
    .await
    .map_err(write_error)?;
    Ok(object(receipt))
}

pub async fn preview_team_plan(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    body: RosterTeamPlan,
) -> Result<ObjectResponse<RosterTeamPreview>, ApiError> {
    authorize(state, ctx, Some(department), RosterPurpose::Manage)?;
    let result = db::preview_team_plan(state.db_pool(), read_actor(ctx)?, department, body)
        .await
        .map_err(read_error)?;
    Ok(object(result))
}

pub async fn apply_team_plan(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    body: ApplyRosterTeamPlan,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    let receipt = db::apply_team_plan(
        state.db_pool(),
        command_actor(state, ctx, department)?,
        department,
        body,
    )
    .await
    .map_err(write_error)?;
    Ok(object(receipt))
}

pub async fn team_draft(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    team_shift: Uuid,
) -> Result<ObjectResponse<RosterTeamDraft>, ApiError> {
    authorize(state, ctx, Some(department), RosterPurpose::Manage)?;
    let result = db::team_draft(state.db_pool(), read_actor(ctx)?, department, team_shift)
        .await
        .map_err(read_error)?;
    Ok(object(result))
}

pub async fn cancel_team_draft(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    team_shift: Uuid,
    input: CancelRosterTeamDraft,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    let actor = command_actor(state, ctx, department)?;
    let result = db::cancel_team_draft(state.db_pool(), actor, department, team_shift, input)
        .await
        .map_err(write_error)?;
    Ok(object(result))
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RosterTeamCoverageQuery {
    pub replacement_team_id: Option<Uuid>,
}

pub async fn team_coverage(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    team_shift: Uuid,
    query: RosterTeamCoverageQuery,
) -> Result<ObjectResponse<RosterTeamCoverageReview>, ApiError> {
    authorize(state, ctx, Some(department), RosterPurpose::Manage)?;
    let result = db::team_coverage(
        state.db_pool(),
        read_actor(ctx)?,
        department,
        team_shift,
        query.replacement_team_id,
    )
    .await
    .map_err(read_error)?;
    Ok(object(result))
}

pub async fn amend_team_coverage(
    state: &AppState,
    ctx: &RequestContext,
    department: Uuid,
    team_shift: Uuid,
    body: AmendRosterTeamCoverage,
) -> Result<ObjectResponse<RosterCommandReceipt>, ApiError> {
    let actor = command_actor(state, ctx, department)?;
    let result = db::amend_team_coverage(state.db_pool(), actor, department, team_shift, body)
        .await
        .map_err(write_error)?;
    Ok(object(result))
}
