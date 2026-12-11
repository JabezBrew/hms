use axum::{
    extract::{
        rejection::{JsonRejection, QueryRejection},
        Path, Query, State,
    },
    Json,
};
use hms_domain::roster::{
    AddRosterMembership, AmendRosterTeamCoverage, ApplyRosterTeamPlan, CancelRosterTeamDraft,
    CreateRosterDutyType, CreateRosterTeam, EndRosterMembership, OverrideRosterEntry,
    PublishRoster, RosterCommandReceipt, RosterDutyType, RosterEntry, RosterMembership,
    RosterPractitioner, RosterTeam, RosterTeamCoverageReview, RosterTeamDraft, RosterTeamPlan,
    RosterTeamPreview, RosterUnit, SaveRosterEntry,
};
use uuid::Uuid;

use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::RequestContext,
    response::{ListResponse, ObjectResponse},
    services::roster::{
        self, RosterEntriesQuery, RosterMembershipQuery, RosterOnDutyQuery, RosterPageQuery,
        RosterPractitionersQuery, RosterTeamCoverageQuery, RosterUnitsQuery,
    },
    state::AppState,
};

fn query<T>(value: Result<Query<T>, QueryRejection>) -> Result<T, ApiError> {
    value.map(|Query(query)| query).map_err(|_| {
        ApiError::bad_request(
            "invalid_roster_query",
            "Check the roster query fields and dates.",
        )
    })
}

fn body<T>(value: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    value.map(|Json(body)| body).map_err(|_| {
        ApiError::bad_request(
            "invalid_roster_request",
            "Provide the required roster fields.",
        )
    })
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/units",
    operation_id = "getRosterUnits", tag = "admin", security(("bearerAuth" = [])),
    params(RosterUnitsQuery),
    responses(
        (status = 200, body = ListResponse<RosterUnit>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn units(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    input: Result<Query<RosterUnitsQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterUnit>>, ApiError> {
    Ok(Json(roster::units(&state, &ctx, query(input)?).await?))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/duty-types",
    operation_id = "getRosterDutyTypes", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), RosterPageQuery),
    responses(
        (status = 200, body = ListResponse<RosterDutyType>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn duty_types(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Query<RosterPageQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterDutyType>>, ApiError> {
    Ok(Json(
        roster::duty_types(&state, &ctx, department_id, query(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/practitioners",
    operation_id = "getRosterPractitioners", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), RosterPractitionersQuery),
    responses(
        (status = 200, body = ListResponse<RosterPractitioner>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn practitioners(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Query<RosterPractitionersQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterPractitioner>>, ApiError> {
    Ok(Json(
        roster::practitioners(&state, &ctx, department_id, query(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/entries",
    operation_id = "getRosterEntries", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), RosterEntriesQuery),
    responses(
        (status = 200, body = ListResponse<RosterEntry>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn entries(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Query<RosterEntriesQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterEntry>>, ApiError> {
    Ok(Json(
        roster::entries(&state, &ctx, department_id, query(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/entries/{entry_id}",
    operation_id = "getRosterEntry", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), ("entry_id" = Uuid, Path, description = "Exact roster entry UUID")),
    responses(
        (status = 200, body = ObjectResponse<RosterEntry>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn entry(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department_id, entry_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<ObjectResponse<RosterEntry>>, ApiError> {
    Ok(Json(
        roster::entry(&state, &ctx, department_id, entry_id).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/on-duty",
    operation_id = "getRosterOnDuty", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), RosterOnDutyQuery),
    responses(
        (status = 200, body = ListResponse<RosterEntry>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn on_duty(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Query<RosterOnDutyQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterEntry>>, ApiError> {
    Ok(Json(
        roster::on_duty(&state, &ctx, department_id, query(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/commands/{client_request_id}",
    operation_id = "getRosterCommandReceipt", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), ("client_request_id" = Uuid, Path, description = "Original reviewed request UUID")),
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn receipt(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department_id, client_request_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::receipt(&state, &ctx, department_id, client_request_id).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/duty-types",
    operation_id = "postRosterDutyType", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = CreateRosterDutyType,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn create_duty_type(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<CreateRosterDutyType>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::create_duty_type(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/entries",
    operation_id = "postRosterEntry", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = SaveRosterEntry,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn create_entry(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<SaveRosterEntry>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::create_entry(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/publish",
    operation_id = "postRosterPublish", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = PublishRoster,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn publish(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<PublishRoster>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::publish(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/entries/{entry_id}/override",
    operation_id = "postRosterEntryOverride", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), ("entry_id" = Uuid, Path, description = "Exact roster entry UUID")),
    request_body = OverrideRosterEntry,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn override_entry(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department_id, entry_id)): Path<(Uuid, Uuid)>,
    input: Result<Json<OverrideRosterEntry>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::override_entry(&state, &ctx, department_id, entry_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/teams",
    operation_id = "getRosterTeams", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), RosterPageQuery),
    responses(
        (status = 200, body = ListResponse<RosterTeam>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn teams(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Query<RosterPageQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterTeam>>, ApiError> {
    Ok(Json(
        roster::teams(&state, &ctx, department_id, query(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/memberships",
    operation_id = "getRosterMemberships", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), RosterMembershipQuery),
    responses(
        (status = 200, body = ListResponse<RosterMembership>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn memberships(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Query<RosterMembershipQuery>, QueryRejection>,
) -> Result<Json<ListResponse<RosterMembership>>, ApiError> {
    Ok(Json(
        roster::memberships(&state, &ctx, department_id, query(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/teams",
    operation_id = "postRosterTeam", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = CreateRosterTeam,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn create_team(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<CreateRosterTeam>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::create_team(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/memberships",
    operation_id = "postRosterMembership", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = AddRosterMembership,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn add_membership(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<AddRosterMembership>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::add_membership(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/memberships/{membership_id}/end",
    operation_id = "postRosterMembershipEnd", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"), ("membership_id" = Uuid, Path, description = "Membership UUID")),
    request_body = EndRosterMembership,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn end_membership(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department_id, membership_id)): Path<(Uuid, Uuid)>,
    input: Result<Json<EndRosterMembership>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::end_membership(&state, &ctx, department_id, membership_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/team-roster-previews",
    operation_id = "postRosterTeamPlanPreview", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = RosterTeamPlan,
    responses(
        (status = 200, body = ObjectResponse<RosterTeamPreview>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn preview_team_plan(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<RosterTeamPlan>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterTeamPreview>>, ApiError> {
    Ok(Json(
        roster::preview_team_plan(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/team-roster-applications",
    operation_id = "postRosterTeamPlanApply", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID")),
    request_body = ApplyRosterTeamPlan,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn apply_team_plan(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(department_id): Path<Uuid>,
    input: Result<Json<ApplyRosterTeamPlan>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::apply_team_plan(&state, &ctx, department_id, body(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/team-drafts/{team_shift_id}",
    operation_id = "getRosterTeamDraft", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"),
           ("team_shift_id" = Uuid, Path, description = "Exact draft team shift UUID")),
    responses(
        (status = 200, body = ObjectResponse<RosterTeamDraft>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn team_draft(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department, team_shift)): Path<(Uuid, Uuid)>,
) -> Result<Json<ObjectResponse<RosterTeamDraft>>, ApiError> {
    Ok(Json(
        roster::team_draft(&state, &ctx, department, team_shift).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/team-drafts/{team_shift_id}/cancel",
    operation_id = "postRosterTeamDraftCancel", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"),
           ("team_shift_id" = Uuid, Path, description = "Exact draft team shift UUID")),
    request_body = CancelRosterTeamDraft,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn cancel_team_draft(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department, team_shift)): Path<(Uuid, Uuid)>,
    input: Result<Json<CancelRosterTeamDraft>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::cancel_team_draft(&state, &ctx, department, team_shift, body(input)?).await?,
    ))
}

#[utoipa::path(
    get, path = "/api/v2/admin/department-rosters/{department_id}/team-coverage/{team_shift_id}",
    operation_id = "getRosterTeamCoverage", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"),
           ("team_shift_id" = Uuid, Path, description = "Published team shift UUID"),
           RosterTeamCoverageQuery),
    responses(
        (status = 200, body = ObjectResponse<RosterTeamCoverageReview>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn team_coverage(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department, team_shift)): Path<(Uuid, Uuid)>,
    input: Result<Query<RosterTeamCoverageQuery>, QueryRejection>,
) -> Result<Json<ObjectResponse<RosterTeamCoverageReview>>, ApiError> {
    Ok(Json(
        roster::team_coverage(&state, &ctx, department, team_shift, query(input)?).await?,
    ))
}

#[utoipa::path(
    post, path = "/api/v2/admin/department-rosters/{department_id}/team-coverage/{team_shift_id}/amend",
    operation_id = "postRosterTeamCoverageAmend", tag = "admin", security(("bearerAuth" = [])),
    params(("department_id" = Uuid, Path, description = "Department UUID"),
           ("team_shift_id" = Uuid, Path, description = "Published team shift UUID")),
    request_body = AmendRosterTeamCoverage,
    responses(
        (status = 200, body = ObjectResponse<RosterCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn amend_team_coverage(
    State(state): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path((department, team_shift)): Path<(Uuid, Uuid)>,
    input: Result<Json<AmendRosterTeamCoverage>, JsonRejection>,
) -> Result<Json<ObjectResponse<RosterCommandReceipt>>, ApiError> {
    Ok(Json(
        roster::amend_team_coverage(&state, &ctx, department, team_shift, body(input)?).await?,
    ))
}
