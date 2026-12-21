use axum::routing::{get, post};
use axum::Router;

use crate::handlers::care;
use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v2/care-areas/my-work", get(care::my_work))
        .route(
            "/api/v2/care-areas/outpatient/intake",
            post(care::outpatient_intake),
        )
        .route(
            "/api/v2/care-areas/inpatient/intake",
            post(care::inpatient_intake),
        )
        .route(
            "/api/v2/care-areas/emergency/intake",
            post(care::emergency_intake),
        )
        .route(
            "/api/v2/appointments",
            get(care::list_appointments).post(care::create_appointment),
        )
        .route(
            "/api/v2/appointments/upcoming",
            get(care::upcoming_appointments),
        )
        .route(
            "/api/v2/appointments/search",
            post(care::search_appointments),
        )
        .route(
            "/api/v2/appointments/:id",
            get(care::get_appointment).patch(care::update_appointment),
        )
        .route(
            "/api/v2/appointments/:id/cancel",
            post(care::cancel_appointment),
        )
        .route(
            "/api/v2/appointment-types",
            get(care::list_appointment_types),
        )
        .route(
            "/api/v2/clinics",
            get(care::list_clinics).post(care::create_clinic),
        )
        .route(
            "/api/v2/clinics/:id",
            get(care::get_clinic)
                .patch(care::update_clinic)
                .delete(care::delete_clinic),
        )
        .route("/api/v2/visits", get(care::list_visits))
        .route("/api/v2/visits/check-in", post(care::check_in_visit))
        .route("/api/v2/visits/:id", get(care::get_visit))
        .route("/api/v2/visits/:id/call", post(care::call_visit))
        .route(
            "/api/v2/visits/:id/start-consultation",
            post(care::start_visit_consultation),
        )
        .route("/api/v2/visits/:id/hold", post(care::hold_visit))
        .route(
            "/api/v2/visits/:id/ready-checkout",
            post(care::ready_checkout_visit),
        )
        .route("/api/v2/visits/:id/checkout", post(care::checkout_visit))
        .route("/api/v2/visits/:id/no-show", post(care::no_show_visit))
        .route(
            "/api/v2/triage",
            get(care::list_triage).post(care::create_triage),
        )
        .route("/api/v2/triage/:id", get(care::get_triage))
        .route("/api/v2/triage/:id/assessment", post(care::assess_triage))
        .route("/api/v2/triage/:id/assign", post(care::assign_triage))
        .route("/api/v2/triage/:id/cancel", post(care::cancel_triage))
        .route(
            "/api/v2/triage/:id/clinic-handoff",
            get(care::get_triage_clinic_handoff).post(care::book_triage_clinic_handoff),
        )
        .route(
            "/api/v2/triage/:id/clinic-handoff/receipts/:client_request_id",
            get(care::get_triage_clinic_handoff_receipt),
        )
        .route(
            "/api/v2/encounters",
            get(care::list_encounters).post(care::create_encounter),
        )
        .route("/api/v2/encounters/search", post(care::search_encounters))
        .route(
            "/api/v2/encounters/:id",
            get(care::get_encounter).patch(care::update_encounter),
        )
        .route(
            "/api/v2/encounters/:id/complete",
            post(care::complete_encounter),
        )
        .route(
            "/api/v2/encounters/:id/cancel",
            post(care::cancel_encounter),
        )
        .route(
            "/api/v2/encounters/:id/care-team",
            get(care::list_care_team).post(care::create_care_team_assignment),
        )
}
