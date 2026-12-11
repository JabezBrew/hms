use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post},
    Router,
};

use crate::{handlers::roster, state::AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v2/admin/department-rosters/units", get(roster::units))
        .route(
            "/api/v2/admin/department-rosters/:department_id/duty-types",
            get(roster::duty_types).post(roster::create_duty_type),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/practitioners",
            get(roster::practitioners),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/entries",
            get(roster::entries).post(roster::create_entry),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/entries/:entry_id",
            get(roster::entry),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/publish",
            post(roster::publish),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/entries/:entry_id/override",
            post(roster::override_entry),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/on-duty",
            get(roster::on_duty),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/commands/:client_request_id",
            get(roster::receipt),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/teams",
            get(roster::teams).post(roster::create_team),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/memberships",
            get(roster::memberships).post(roster::add_membership),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/memberships/:membership_id/end",
            post(roster::end_membership),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/team-roster-previews",
            post(roster::preview_team_plan).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/team-roster-applications",
            post(roster::apply_team_plan).layer(DefaultBodyLimit::max(128 * 1024)),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/team-drafts/:team_shift_id",
            get(roster::team_draft),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/team-drafts/:team_shift_id/cancel",
            post(roster::cancel_team_draft),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/team-coverage/:team_shift_id",
            get(roster::team_coverage),
        )
        .route(
            "/api/v2/admin/department-rosters/:department_id/team-coverage/:team_shift_id/amend",
            post(roster::amend_team_coverage),
        )
}
