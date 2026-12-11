use crate::{handlers::appointment_series as h, state::AppState};
use axum::{
    routing::{get, post},
    Router,
};
pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v2/scheduling/appointment-series",
            get(h::list).post(h::create),
        )
        .route(
            "/api/v2/scheduling/appointment-series/requests/:client_request_id",
            get(h::by_request),
        )
        .route(
            "/api/v2/scheduling/appointment-series/recurrence-preview",
            get(h::preview_recurrence),
        )
        .route(
            "/api/v2/scheduling/appointment-series/automation",
            get(h::get_automation).put(h::put_automation),
        )
        .route(
            "/api/v2/scheduling/appointment-series/schedules",
            get(h::list_schedules).post(h::create_schedule),
        )
        .route(
            "/api/v2/scheduling/appointment-series/schedules/requests/:client_request_id",
            get(h::schedule_by_request),
        )
        .route(
            "/api/v2/scheduling/appointment-series/schedules/:id/revoke",
            post(h::revoke_schedule),
        )
        .route("/api/v2/scheduling/appointment-series/:id", get(h::get))
        .route(
            "/api/v2/scheduling/appointment-series/:id/cancel-future",
            post(h::cancel_future),
        )
}
