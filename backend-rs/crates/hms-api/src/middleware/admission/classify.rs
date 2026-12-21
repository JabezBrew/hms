//! HTTP admission uses Axum route templates only. This policy grants no access.
use axum::http::Method;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Lane {
    Critical,
    Operational,
    Probe,
    Bypass,
}

pub(super) fn classify(method: &Method, route: &str) -> Lane {
    let Some(path) = route.strip_prefix("/api/v2/") else {
        return Lane::Operational;
    };
    // Axum dispatches HEAD to GET. Only liveness is independent of the DB.
    let verb = if method == Method::HEAD {
        "GET"
    } else {
        method.as_str()
    };
    match (verb, path) {
        ("GET", "health/alive") => Lane::Bypass,
        ("GET", "health/ready" | "metrics") => Lane::Probe,
        ("GET" | "PUT", "admin/chronicle-access") => Lane::Operational,
        _ if critical(verb, path) => Lane::Critical,
        _ => Lane::Operational,
    }
}

// Admission precedes credential and network resolution, including for 405s.
// Reserve capacity only for reviewed verb/template pairs. In particular, POST
// alone does not distinguish commands from searches or reporting requests.
// The Ward Board's two transports both serve the same bedside workflow.
fn critical(verb: &str, path: &str) -> bool {
    match path {
        "admissions" => verb == "POST",
        "admissions/:id" => verb == "GET",
        "admissions/advisory-inbox" => verb == "GET",
        "admissions/cases" => matches!(verb, "GET" | "POST"),
        "admissions/cases/:id" => verb == "GET",
        "admissions/cases/:id/activate" => verb == "POST",
        "admissions/cases/:id/cancel" => verb == "POST",
        "admissions/cases/:id/nursing-release" => verb == "GET",
        "admissions/cases/:id/reserve-bed" => verb == "POST",
        "auth/assurance" => verb == "GET",
        "auth/assurance/options" => verb == "POST",
        "auth/assurance/verify" => verb == "POST",
        "auth/login" => verb == "POST",
        "auth/login/passkey/options" => verb == "POST",
        "auth/login/passkey/verify" => verb == "POST",
        "auth/login/recovery" => verb == "POST",
        "auth/login/setup/options" => verb == "POST",
        "auth/login/setup/verify" => verb == "POST",
        "auth/logout" => verb == "POST",
        "auth/me" => matches!(verb, "GET" | "PATCH"),
        "auth/mfa/passkeys" => verb == "GET",
        "auth/mfa/passkeys/:id" => verb == "PATCH",
        "auth/mfa/passkeys/:id/disable" => verb == "POST",
        "auth/mfa/recovery-codes" => verb == "POST",
        "auth/mfa/status" => verb == "GET",
        "auth/mfa/webauthn/authenticate/options" => verb == "POST",
        "auth/mfa/webauthn/authenticate/verify" => verb == "POST",
        "auth/mfa/webauthn/register/options" => verb == "POST",
        "auth/mfa/webauthn/register/verify" => verb == "POST",
        "auth/network-access" => verb == "GET",
        "auth/password" => verb == "POST",
        "auth/password-reset/complete" => verb == "POST",
        "auth/password-reset/request" => verb == "POST",
        "auth/reauthenticate" => verb == "POST",
        "auth/refresh" => verb == "POST",
        "auth/sessions" => verb == "GET",
        "auth/sessions/:session_id/revoke" => verb == "POST",
        "auth/sessions/revoke-all" => verb == "POST",
        "auth/setup/start" => verb == "POST",
        "care-areas/emergency/intake" => verb == "POST",
        "care-areas/inpatient/intake" => verb == "POST",
        "care-areas/my-work" => verb == "GET",
        "care-areas/outpatient/intake" => verb == "POST",
        "clinical/allergies/:id" => matches!(verb, "GET" | "PATCH" | "DELETE"),
        "clinical/configured-chart-templates" => verb == "GET",
        "clinical/configured-chart-templates/:id" => matches!(verb, "GET" | "PUT"),
        "clinical/configured-chart-templates/:id/versions/:version" => verb == "GET",
        "clinical/configured-chart-templates/publication-requests/:request_id" => verb == "GET",
        "clinical/medication-catalog" => verb == "GET",
        "clinical/note-templates" => matches!(verb, "GET" | "POST"),
        "clinical/note-templates/:id" => matches!(verb, "GET" | "PATCH" | "DELETE"),
        "clinical/note-templates/:id/changes" => verb == "POST",
        "clinical/note-templates/:id/history" => verb == "GET",
        "clinical/note-templates/:id/review" => matches!(verb, "GET" | "POST"),
        "clinical/note-templates/:id/versions/:version_id" => verb == "GET",
        "clinical/note-templates/record" => verb == "POST",
        "clinical/note-templates/requests/:request_id" => verb == "GET",
        "clinical/note-templates/review-requests/:request_id" => verb == "GET",
        "clinical/notes/:note_id" => verb == "GET",
        "clinical/notes/:note_id/amendments" => verb == "POST",
        "clinical/notes/:note_id/history" => verb == "GET",
        "clinical/notes/:note_id/versions" => matches!(verb, "GET" | "POST"),
        "clinical/notes/:note_id/versions/:version_id" => verb == "GET",
        "clinical/prescriptions/:id" => matches!(verb, "GET" | "PATCH"),
        "clinical/prescriptions/:id/documentation" => verb == "PATCH",
        "clinical/prescriptions/:id/documentation/requests/:request_id" => verb == "GET",
        "clinical/prescriptions/:id/generate-mar" => verb == "POST",
        "clinical/prescriptions/:id/new-course" => verb == "POST",
        "clinical/prescriptions/:id/new-course/requests/:request_id" => verb == "GET",
        "clinical/problem-links" => matches!(verb, "GET" | "POST"),
        "clinical/problem-links/:id" => verb == "DELETE",
        "clinical/problems/:id" => matches!(verb, "GET" | "PATCH"),
        "clinical/problems/:id/status" => verb == "POST",
        "consents" => matches!(verb, "GET" | "POST"),
        "consents/:id/revoke" => verb == "POST",
        "discharges" => matches!(verb, "GET" | "POST"),
        "discharges/:discharge_case_id/medical-summary" => verb == "POST",
        "discharges/:discharge_case_id/medical-summary/requests/:request_id" => verb == "GET",
        "discharges/:discharge_case_id/take-home" => verb == "GET",
        "discharges/:discharge_case_id/take-home/:prescription_id/review" => verb == "POST",
        "discharges/:id" => verb == "GET",
        "discharges/:id/blockers/hold" => verb == "POST",
        "discharges/:id/blockers/override" => verb == "POST",
        "discharges/:id/cancel" => verb == "POST",
        "discharges/:id/cancellation" => verb == "GET",
        "discharges/:id/complete" => verb == "POST",
        "discharges/:id/nursing-release" => verb == "POST",
        "encounters" => matches!(verb, "GET" | "POST"),
        "encounters/:id" => matches!(verb, "GET" | "PATCH"),
        "encounters/:id/cancel" => verb == "POST",
        "encounters/:id/care-team" => matches!(verb, "GET" | "POST"),
        "encounters/:id/complete" => verb == "POST",
        "laboratory/orders" => matches!(verb, "GET" | "POST"),
        "laboratory/orders/:id" => verb == "GET",
        "laboratory/orders/:id/cancel" => verb == "POST",
        "laboratory/orders/:id/collect" => verb == "POST",
        "laboratory/orders/:id/start-processing" => verb == "POST",
        "laboratory/orders/:id/submit" => verb == "POST",
        "laboratory/orders/:order_id/clinical-context" => verb == "GET",
        "laboratory/results" => matches!(verb, "GET" | "POST"),
        "laboratory/results/:id" => verb == "GET",
        "laboratory/results/:id/verify" => verb == "POST",
        "laboratory/results/bulk" => verb == "POST",
        "laboratory/results/bulk-verify" => verb == "POST",
        "laboratory/specimens" => matches!(verb, "GET" | "POST"),
        "laboratory/specimens/:id" => verb == "GET",
        "laboratory/specimens/:id/receive" => verb == "POST",
        "laboratory/specimens/:id/reject" => verb == "POST",
        "nursing/alerts" => matches!(verb, "GET" | "POST"),
        "nursing/alerts/:id/acknowledge" => verb == "POST",
        "nursing/fluid-balance" => matches!(verb, "GET" | "POST"),
        "nursing/fluid-balance/summary" => verb == "GET",
        "nursing/fluid-balance/trends" => verb == "GET",
        "nursing/fluid-monitoring/assessment" => verb == "GET",
        "nursing/fluid-monitoring/rules" => matches!(verb, "GET" | "POST"),
        "nursing/fluid-observations" => matches!(verb, "GET" | "POST"),
        "nursing/fluid-observations/:id" => verb == "GET",
        "nursing/fluid-observations/:id/corrections" => verb == "POST",
        "nursing/fluid-observations/:id/history" => verb == "GET",
        "nursing/fluid-observations/:id/void" => verb == "POST",
        "nursing/fluid-observations/context" => verb == "GET",
        "nursing/fluid-observations/summary" => verb == "GET",
        "nursing/handoffs" => matches!(verb, "GET" | "POST"),
        "nursing/handoffs/:id/complete" => verb == "POST",
        "nursing/medication-administrations" => matches!(verb, "GET" | "POST"),
        "nursing/medication-administrations/:id/administer" => verb == "POST",
        "nursing/medication-administrations/:id/outcome" => verb == "POST",
        "nursing/monitoring-events" => matches!(verb, "GET" | "POST"),
        "nursing/outpatient-handovers" => matches!(verb, "GET" | "POST"),
        "nursing/outpatient-handovers/:id" => verb == "GET",
        "nursing/outpatient-handovers/:id/amend" => verb == "POST",
        "nursing/outpatient-handovers/:id/history" => verb == "GET",
        "nursing/outpatient-handovers/:id/revisions/:revision_id" => verb == "GET",
        "nursing/outpatient-handovers/:id/void" => verb == "POST",
        "nursing/outpatient-handovers/recipients" => verb == "GET",
        "nursing/outpatient-handovers/requests/:request_id" => verb == "GET",
        "nursing/patient-handovers" => matches!(verb, "GET" | "POST"),
        "nursing/patient-handovers/:id" => verb == "GET",
        "nursing/patient-handovers/:id/amend" => verb == "POST",
        "nursing/patient-handovers/:id/history" => verb == "GET",
        "nursing/patient-handovers/:id/revisions/:revision_id" => verb == "GET",
        "nursing/patient-handovers/:id/void" => verb == "POST",
        "nursing/patient-handovers/recipients" => verb == "GET",
        "nursing/patient-handovers/requests/:request_id" => verb == "GET",
        "nursing/prn-dose-requests" => verb == "POST",
        "nursing/prn-orders" => verb == "GET",
        "nursing/tasks" => matches!(verb, "GET" | "POST"),
        "nursing/tasks/:id/cancel" => verb == "POST",
        "nursing/tasks/:id/complete" => verb == "POST",
        "nursing/treatment-sheets" => matches!(verb, "GET" | "POST"),
        "nursing/vitals" => matches!(verb, "GET" | "POST"),
        "nursing/ward-stock-requests" => matches!(verb, "GET" | "POST"),
        "nursing/ward-stock-requests/:id/approve" => verb == "POST",
        "nursing/ward-stock-requests/:id/fulfill" => verb == "POST",
        "patients" => verb == "POST",
        "patients/:id" => matches!(verb, "GET" | "PATCH"),
        "patients/:id/break-glass" => matches!(verb, "GET" | "POST"),
        "patients/:id/break-glass/end" => verb == "POST",
        "patients/:id/chronicle" => verb == "GET",
        "patients/:id/chronicle/print" => verb == "GET",
        "patients/:id/chronicle/timeline" => verb == "GET",
        "patients/:id/contact-details" => matches!(verb, "GET" | "PATCH"),
        "patients/:id/current-contexts" => verb == "GET",
        "patients/:patient_id/chronicle/admission-advisory-cases" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/:course_id" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/:course_id/doses" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/:course_id/requests/:client_request_id" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/:course_id/stop" => verb == "POST",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/:course_id/supply" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/:course_id/supply-windows" => verb == "POST",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/medication-courses/context" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/move-destinations" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/move-requests/:request_id" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/moves" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/chronicle/admissions/:admission_case_id/moves/:move_id" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:admission_case_id/placement" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:case_id/advisories" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/chronicle/admissions/:case_id/advisories/:advisory_id" => verb == "GET",
        "patients/:patient_id/chronicle/admissions/:case_id/advisories/:advisory_id/decision" => verb == "POST",
        "patients/:patient_id/chronicle/admissions/:case_id/advisories/requests/:request_id" => verb == "GET",
        "patients/:patient_id/chronicle/consents" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/chronicle/consents/:grant_id/revoke" => verb == "POST",
        "patients/:patient_id/chronicle/consents/requests/:request_id" => verb == "GET",
        "patients/:patient_id/chronicle/ward-rounds" => verb == "POST",
        "patients/:patient_id/chronicle/ward-rounds/:round_id" => matches!(verb, "GET" | "PATCH"),
        "patients/:patient_id/chronicle/ward-rounds/:round_id/actions" => verb == "POST",
        "patients/:patient_id/chronicle/ward-rounds/:round_id/actions/:action_id" => matches!(verb, "PATCH" | "DELETE"),
        "patients/:patient_id/chronicle/ward-rounds/:round_id/commit" => verb == "POST",
        "patients/:patient_id/chronicle/ward-rounds/current" => verb == "GET",
        "patients/:patient_id/chronicle/ward-rounds/draft" => verb == "POST",
        "patients/:patient_id/chronicle/ward-rounds/requests/:request_id" => verb == "GET",
        "patients/:patient_id/clinical/allergies" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/clinical/chart-entries" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/clinical/configured-charts" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/clinical/configured-charts/:id" => matches!(verb, "GET" | "PATCH"),
        "patients/:patient_id/clinical/configured-charts/:id/observations" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/clinical/configured-charts/:id/trend" => verb == "GET",
        "patients/:patient_id/clinical/configured-charts/command-requests/:kind/:request_id" => verb == "GET",
        "patients/:patient_id/clinical/note-requests/:request_id" => verb == "GET",
        "patients/:patient_id/clinical/note-template-previews" => verb == "POST",
        "patients/:patient_id/clinical/notes" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/clinical/notes/record" => verb == "POST",
        "patients/:patient_id/clinical/pharmacy-context" => verb == "GET",
        "patients/:patient_id/clinical/prescriptions" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/clinical/problems" => matches!(verb, "GET" | "POST"),
        "patients/:patient_id/referrals/:referral_id/consultation" => verb == "GET",
        "patients/:patient_id/referrals/:referral_id/consultation/requests/:request_id" => verb == "GET",
        "patients/:patient_id/referrals/:referral_id/consultation/start" => verb == "POST",
        "patients/:patient_id/referrals/:referral_id/response" => verb == "GET",
        "patients/:patient_id/referrals/:referral_id/response/commands" => verb == "POST",
        "patients/:patient_id/referrals/:referral_id/response/history" => verb == "GET",
        "patients/:patient_id/referrals/:referral_id/response/requests/:request_id" => verb == "GET",
        "patients/:patient_id/referrals/:referral_id/response/versions/:version_id" => verb == "GET",
        "patients/:patient_id/referrals/:referral_id/scheduling/commands" => verb == "POST",
        "patients/:patient_id/referrals/:referral_id/scheduling/requests/:request_id" => verb == "GET",
        "pharmacy/discharge-supply" => verb == "GET",
        "pharmacy/discharge-supply/:discharge_case_id/:prescription_id/issue" => verb == "POST",
        "pharmacy/discharge-supply/issue-requests/:request_id" => verb == "GET",
        "pharmacy/dispenses" => matches!(verb, "GET" | "POST"),
        "pharmacy/dispensing-issue-requests/:client_request_id" => verb == "GET",
        "pharmacy/dispensing-locations" => verb == "GET",
        "pharmacy/dispensing-queue" => verb == "GET",
        "pharmacy/dispensing-queue/:id" => verb == "GET",
        "pharmacy/dispensing-queue/:id/dispense" => verb == "POST",
        "referrals" => matches!(verb, "GET" | "POST"),
        "referrals/:id" => verb == "GET",
        "referrals/:id/accept" => verb == "POST",
        "referrals/:id/complete" => verb == "POST",
        "referrals/:id/decline" => verb == "POST",
        "referrals/:id/schedule" => verb == "POST",
        "referrals/:id/sla-state" => verb == "GET",
        "referrals/destinations" => verb == "GET",
        "system/deployment-capabilities" => verb == "GET",
        "triage" => matches!(verb, "GET" | "POST"),
        "triage/:id" => verb == "GET",
        "triage/:id/assessment" => verb == "POST",
        "triage/:id/assign" => verb == "POST",
        "triage/:id/cancel" => verb == "POST",
        "triage/:id/clinic-handoff" => matches!(verb, "GET" | "POST"),
        "triage/:id/clinic-handoff/receipts/:client_request_id" => verb == "GET",
        "visits" => verb == "GET",
        "visits/:id" => verb == "GET",
        "visits/:id/call" => verb == "POST",
        "visits/:id/checkout" => verb == "POST",
        "visits/:id/hold" => verb == "POST",
        "visits/:id/no-show" => verb == "POST",
        "visits/:id/ready-checkout" => verb == "POST",
        "visits/:id/start-consultation" => verb == "POST",
        "visits/check-in" => verb == "POST",
        "wards" => matches!(verb, "GET" | "POST"),
        "wards/:id" => matches!(verb, "GET" | "PATCH"),
        "wards/:id/bed-map" => verb == "GET",
        "wards/:id/beds" => matches!(verb, "GET" | "POST"),
        "wards/:id/sections" => matches!(verb, "GET" | "POST"),
        "wards/:id/staff" => verb == "GET",
        "wards/:ward_id/primary-team-allocations" => matches!(verb, "GET" | "POST"),
        "wards/:ward_id/primary-team-allocations/requests/:request_id" => verb == "GET",
        "wards/beds/:id" => matches!(verb, "GET" | "PATCH"),
        "wards/board" => verb == "GET",
        "wards/board/search" => verb == "POST",
        "wards/my-board-context" => verb == "GET",
        "wards/sections/:id" => matches!(verb, "GET" | "PATCH"),
        "wards/sections/:id/beds" => verb == "GET",
        "wards/staff-assignments" => matches!(verb, "GET" | "POST"),
        "wards/staff-assignments/:id" => matches!(verb, "GET" | "PATCH" | "DELETE"),
        "wards/staff-assignments/by_practitioner" => verb == "GET",
        "wards/staff-roles" => verb == "GET",
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::middleware::deadline::background_read;

    // Use handler metadata as an independent check of the template policy.
    // Template renames must not silently demote care to the operational queue.
    fn reviewed_lane(tag: &str, operation: &str) -> Lane {
        match (tag, operation) {
            ("health", "getHealthAlive") => Lane::Bypass,
            ("health", "getMetrics" | "getHealthReady") => Lane::Probe,
            ("wards", "getWardAnalytics")
            | ("referrals", "getReferralSlaDashboard")
            | ("care", "postEncountersSearch")
            | ("laboratory", "postLaboratoryOrdersSearch" | "postLaboratoryResultsSearch")
            | (
                "patients",
                "getPatients"
                | "getPatientContextList"
                | "postPatientContextSearch"
                | "postPatientIdentityLookup"
                | "getPatientIdentityLookup"
                | "postPatientsSearch"
                | "getPatientValidationRules",
            ) => Lane::Operational,
            ("care", id)
                if id.contains("Appointment")
                    || id.contains("Clinic") && !id.contains("Triage") =>
            {
                Lane::Operational
            }
            ("referrals", id) if id.contains("ClinicWaitlist") => Lane::Operational,
            ("pharmacy", id) if id.contains("Controlled") => Lane::Operational,
            ("laboratory", id)
                if id.contains("LaboratoryOrder")
                    || id.contains("LaboratoryResult")
                    || id.contains("LaboratorySpecimen") =>
            {
                Lane::Critical
            }
            (
                "auth" | "system" | "clinical" | "consent" | "nursing" | "wards" | "patients"
                | "care" | "referrals" | "pharmacy",
                _,
            ) => Lane::Critical,
            (
                "admin" | "inventory" | "billing" | "laboratory" | "nhis" | "ops" | "search"
                | "realtime" | "notifications" | "dashboards" | "observability" | "staff"
                | "scheduling",
                _,
            ) => Lane::Operational,
            _ => panic!("review admission for {operation}"),
        }
    }

    #[test]
    fn every_exported_operation_and_implicit_head_has_its_reviewed_lane() {
        let doc = crate::openapi::openapi_value();
        for (template, item) in doc["paths"].as_object().unwrap() {
            let path = template.replace('{', ":").replace('}', "");
            let methods = item.as_object().unwrap();
            for (key, operation) in methods {
                let Some(id) = operation["operationId"].as_str() else {
                    continue;
                };
                let method: Method = key.to_ascii_uppercase().parse().unwrap();
                let expected = reviewed_lane(operation["tags"][0].as_str().unwrap(), id);
                assert_eq!(classify(&method, &path), expected, "{id}");
                if method == Method::GET {
                    assert_eq!(classify(&Method::HEAD, &path), expected, "{id}");
                }
                if background_read(&method, &path) {
                    assert_eq!(expected, Lane::Operational, "{id}");
                }
            }

            // Unsupported methods on real templates can reach middleware before
            // Axum returns 405. They must never spend reserved capacity.
            for method in [
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
                Method::OPTIONS,
            ] {
                if !methods.contains_key(&method.as_str().to_ascii_lowercase()) {
                    assert_eq!(
                        classify(&method, &path),
                        Lane::Operational,
                        "{method} {path}"
                    );
                }
            }
        }
    }

    #[test]
    fn non_openapi_mounts_and_unrecognized_templates_do_not_get_priority() {
        for path in [
            crate::services::dashboard::realtime::ROUTE,
            "/api/v2/openapi.json",
            "/api/v2/billing/payment-intents/search",
            "/api/v2/billing/settlements/search",
            "/api/v2/billing/settlements/:id/lines/search",
            "/api/v2/nhis/remittance-imports/:id/lines/search",
            "_unmatched",
            "/api/v2/wards/board/extra",
            "/api/v2/auth/unknown",
            "/api/v2/health/alive/",
        ] {
            for method in [Method::GET, Method::HEAD, Method::POST] {
                assert_eq!(
                    classify(&method, path),
                    Lane::Operational,
                    "{method} {path}"
                );
            }
        }
    }
}
