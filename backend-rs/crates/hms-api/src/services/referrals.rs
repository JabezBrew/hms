mod response_records;
use chrono::{DateTime, Utc};
use hms_access::require_patient_demographics_access;
use hms_db::referrals::{NewClinicWaitlistEntry, NewReferral, ReferralCursor};
use hms_domain::care::CursorListQuery;
use hms_domain::deployment::PermissionCode;
use hms_domain::patients::PatientRecord;
use hms_domain::referrals::{
    AcceptReferralRequest, CancelClinicWaitlistEntryRequest, ClinicWaitlistEntryListItem,
    ClinicWaitlistListQuery, ClinicWaitlistStatus, CompleteReferralRequest,
    CreateClinicWaitlistEntryRequest, CreateReferralRequest, DeclineReferralRequest,
    OfferNextClinicWaitlistEntryRequest, PromoteClinicWaitlistEntryRequest,
    ReferralDestinationOption, ReferralDestinationsQuery, ReferralListItem, ReferralListQuery,
    ReferralMailbox, ReferralPriority, ReferralSlaDashboard, ReferralSlaState,
    ScheduleReferralAppointmentRequest,
};
use hms_domain::scheduling::BookAppointmentRequest;
use serde_json::json;
use uuid::Uuid;

use crate::cursor_list;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

const DEFAULT_LIMIT: u8 = 25;
const MAX_LIMIT: u8 = 100;

#[derive(Clone)]
pub struct ReferralsService {
    state: AppState,
}

impl ReferralsService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_referrals(
        &self,
        ctx: &hms_access::RequestContext,
        query: ReferralListQuery,
    ) -> Result<ListResponse<ReferralListItem>, ApiError> {
        require_patient_workflow_access(ctx, self.facility_id())?;
        let status = query.status;
        let (cursor, page_size) = page_request(CursorListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let rows = hms_db::referrals::list_referrals(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            status,
            ctx.user_id,
            query.mailbox,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("referral_list_failed", "Referrals could not be loaded.")
        })?;

        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_referral(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateReferralRequest,
    ) -> Result<ObjectResponse<ReferralListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let _patient = load_patient_for_access(&self.state, ctx, payload.patient_id).await?;
        let to_service = match &payload.destination {
            Some(destination) if !destination.id.is_nil() => String::new(),
            Some(_) => {
                return Err(ApiError::bad_request(
                    "invalid_referral_destination",
                    "Select a current referral destination.",
                ))
            }
            None => required_text(payload.to_service.unwrap_or_default(), "to_service")?,
        };
        let reason = optional_text(payload.reason);
        let referral = hms_db::referrals::create_referral_to(
            self.pool(),
            NewReferral {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                patient_id: payload.patient_id,
                to_service,
                priority: payload.priority,
                reason,
                sla_due_at: sla_due_at(payload.priority),
                created_by_user_id: ctx.user_id,
            },
            payload.destination,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("referral_create_failed", "Referral could not be created.")
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "referral_destination_unavailable",
                "The referral destination is no longer available.",
            )
        })?;

        Ok(object(referral))
    }

    pub async fn destination_options(
        &self,
        ctx: &hms_access::RequestContext,
        query: ReferralDestinationsQuery,
    ) -> Result<ObjectResponse<Vec<ReferralDestinationOption>>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let search = query.search.trim();
        if !(2..=80).contains(&search.chars().count()) || search.chars().any(char::is_control) {
            return Err(ApiError::bad_request(
                "invalid_referral_destination_search",
                "Enter 2 to 80 characters to find a recipient.",
            ));
        }
        Ok(object(
            hms_db::referrals::destinations::options(
                self.pool(),
                self.facility_id(),
                query.kind,
                search,
            )
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "referral_destinations_unavailable",
                    "Referral destinations could not be loaded.",
                )
            })?,
        ))
    }

    pub async fn get_referral(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        mailbox: Option<ReferralMailbox>,
    ) -> Result<ObjectResponse<ReferralListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let referral = load_referral_in_mailbox(&self.state, ctx, id, mailbox).await?;
        Ok(object(referral))
    }

    pub async fn accept_referral(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: AcceptReferralRequest,
    ) -> Result<ObjectResponse<ReferralListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let _existing = load_referral_for_access(&self.state, ctx, id).await?;
        let actor = response_records::routing_actor(ctx, self.facility_id())?;
        let referral = hms_db::referrals::response_records::route_transition(
            self.pool(),
            actor,
            id,
            hms_db::referrals::response_records::RoutingTransition::Accept(optional_text(
                payload.acceptance_notes,
            )),
        )
        .await
        .map_err(|e| response_records::response_error(e, true))?;

        Ok(object(referral))
    }

    pub async fn decline_referral(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: DeclineReferralRequest,
    ) -> Result<ObjectResponse<ReferralListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let _existing = load_referral_for_access(&self.state, ctx, id).await?;
        let decline_reason = required_text(payload.decline_reason, "decline_reason")?;
        let actor = response_records::routing_actor(ctx, self.facility_id())?;
        let referral = hms_db::referrals::response_records::route_transition(
            self.pool(),
            actor,
            id,
            hms_db::referrals::response_records::RoutingTransition::Decline(decline_reason),
        )
        .await
        .map_err(|e| response_records::response_error(e, true))?;

        Ok(object(referral))
    }

    pub async fn complete_referral(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        _payload: CompleteReferralRequest,
    ) -> Result<ObjectResponse<ReferralListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let _existing = load_referral_for_access(&self.state, ctx, id).await?;
        Err(ApiError::conflict("referral_response_review_required","Open this referral in Patient Chronicle and explicitly review its saved response before completing it."))
    }

    pub async fn schedule_referral_appointment(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: ScheduleReferralAppointmentRequest,
    ) -> Result<ObjectResponse<ReferralListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        require_appointment_manage(ctx, self.facility_id())?;
        validate_appointment_window(payload.starts_at, payload.ends_at)?;
        let actor = response_records::routing_actor(ctx, self.facility_id())?;
        Ok(object(
            hms_db::referrals::response_records::schedule(self.pool(), actor, id, payload)
                .await
                .map_err(|e| response_records::response_error(e, true))?,
        ))
    }

    pub async fn get_referral_sla_state(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ReferralSlaState>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let _existing = load_referral_for_access(&self.state, ctx, id).await?;
        let sla_state = hms_db::referrals::referral_sla_state(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "referral_sla_state_failed",
                    "Referral SLA state could not be loaded.",
                )
            })?
            .ok_or_else(|| ApiError::not_found("referral_not_found", "Referral was not found."))?;

        Ok(object(sla_state))
    }

    pub async fn get_referral_sla_dashboard(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<ObjectResponse<ReferralSlaDashboard>, ApiError> {
        require_patient_workflow_access(ctx, self.facility_id())?;
        let dashboard =
            hms_db::referrals::referral_sla_dashboard(self.pool(), self.facility_id(), ctx.user_id)
                .await
                .map_err(|_| {
                    ApiError::conflict(
                        "referral_sla_dashboard_failed",
                        "Referral SLA dashboard could not be loaded.",
                    )
                })?;

        Ok(object(dashboard))
    }

    pub async fn list_clinic_waitlist_entries(
        &self,
        ctx: &hms_access::RequestContext,
        query: ClinicWaitlistListQuery,
    ) -> Result<ListResponse<ClinicWaitlistEntryListItem>, ApiError> {
        require_patient_workflow_access(ctx, self.facility_id())?;
        let (cursor, page_size) = page_request(CursorListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let rows = hms_db::referrals::list_clinic_waitlist_entries(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            query.active_only.unwrap_or_default(),
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "clinic_waitlist_failed",
                "Clinic waitlist could not be loaded.",
            )
        })?;

        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn get_clinic_waitlist_entry(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ClinicWaitlistEntryListItem>, ApiError> {
        require_patient_workflow_access(ctx, self.facility_id())?;
        let entry =
            hms_db::referrals::get_clinic_waitlist_entry(self.pool(), self.facility_id(), id)
                .await
                .map_err(|_| {
                    ApiError::conflict(
                        "clinic_waitlist_load_failed",
                        "Clinic waitlist entry could not be loaded.",
                    )
                })?
                .filter(|entry| {
                    matches!(
                        entry.status,
                        ClinicWaitlistStatus::Waiting | ClinicWaitlistStatus::Offered
                    )
                })
                .ok_or_else(|| {
                    ApiError::not_found(
                        "clinic_waitlist_not_found",
                        "Clinic waitlist entry was not found.",
                    )
                })?;
        load_patient_for_access(&self.state, ctx, entry.patient_id).await?;
        Ok(object(entry))
    }

    pub async fn create_clinic_waitlist_entry(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateClinicWaitlistEntryRequest,
    ) -> Result<ObjectResponse<ClinicWaitlistEntryListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let _patient = load_patient_for_access(&self.state, ctx, payload.patient_id).await?;
        let service = required_text(payload.service, "service")?;
        let entry = hms_db::referrals::create_clinic_waitlist_entry(
            self.pool(),
            NewClinicWaitlistEntry {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                patient_id: payload.patient_id,
                service,
                priority: payload.priority,
                created_by_user_id: ctx.user_id,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "clinic_waitlist_create_failed",
                "Clinic waitlist entry could not be created.",
            )
        })?;

        Ok(object(entry))
    }

    pub async fn offer_next_clinic_waitlist_entry(
        &self,
        ctx: &hms_access::RequestContext,
        payload: OfferNextClinicWaitlistEntryRequest,
    ) -> Result<ObjectResponse<ClinicWaitlistEntryListItem>, ApiError> {
        require_patient_workflow_access(ctx, self.facility_id())?;
        let service = required_text(payload.service, "service")?;
        let entry = hms_db::referrals::offer_next_clinic_waitlist_entry(
            self.pool(),
            self.facility_id(),
            &service,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "clinic_waitlist_offer_failed",
                "Clinic waitlist entry could not be offered.",
            )
        })?
        .ok_or_else(|| {
            ApiError::not_found("clinic_waitlist_empty", "No waiting entry was available.")
        })?;

        Ok(object(entry))
    }

    pub async fn promote_clinic_waitlist_entry(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: PromoteClinicWaitlistEntryRequest,
    ) -> Result<ObjectResponse<ClinicWaitlistEntryListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        require_appointment_manage(ctx, self.facility_id())?;
        validate_appointment_window(payload.starts_at, payload.ends_at)?;
        let entry =
            hms_db::referrals::get_clinic_waitlist_entry(self.pool(), self.facility_id(), id)
                .await
                .map_err(|_| {
                    ApiError::conflict(
                        "clinic_waitlist_load_failed",
                        "Clinic waitlist entry could not be loaded.",
                    )
                })?
                .ok_or_else(|| {
                    ApiError::not_found(
                        "clinic_waitlist_not_found",
                        "Clinic waitlist entry was not found.",
                    )
                })?;
        let _patient = load_patient_for_access(&self.state, ctx, entry.patient_id).await?;
        if !matches!(
            entry.status,
            ClinicWaitlistStatus::Waiting | ClinicWaitlistStatus::Offered
        ) {
            return Err(ApiError::conflict(
                "clinic_waitlist_promote_failed",
                "Only waiting or offered entries can be promoted.",
            ));
        }
        let (booking, manual_reason) = self
            .state
            .scheduling_service()
            .prepare_booking(
                ctx,
                BookAppointmentRequest {
                    patient_id: entry.patient_id,
                    starts_at: payload.starts_at,
                    ends_at: payload.ends_at,
                    session_id: payload.session_id,
                    service_id: payload.service_id,
                    clinic_id: payload.clinic_id,
                    practitioner_user_id: payload.practitioner_user_id,
                    overbook_reason: payload.overbook_reason,
                    manual_booking_reason: payload.manual_booking_reason,
                },
            )
            .await?;

        let entry = hms_db::referrals::promote_clinic_waitlist_entry(
            self.pool(),
            id,
            booking,
            manual_reason.as_deref(),
            Some(ctx.request_id.clone()),
        )
        .await
        .map_err(|error| {
            if error.is::<hms_db::care::BookingRejection>() {
                return ApiError::conflict(
                    "appointment_booking_failed",
                    "Appointment could not be booked into the selected capacity.",
                );
            }
            ApiError::conflict(
                "clinic_waitlist_promote_failed",
                "Clinic waitlist entry could not be promoted.",
            )
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "clinic_waitlist_promote_failed",
                "Only waiting or offered entries can be promoted.",
            )
        })?;

        Ok(object(entry))
    }

    pub async fn cancel_clinic_waitlist_entry(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: CancelClinicWaitlistEntryRequest,
    ) -> Result<ObjectResponse<ClinicWaitlistEntryListItem>, ApiError> {
        require_referral_permission(ctx, self.facility_id())?;
        let reason = required_text(payload.reason, "reason")?;
        let entry =
            hms_db::referrals::get_clinic_waitlist_entry(self.pool(), self.facility_id(), id)
                .await
                .map_err(|_| {
                    ApiError::conflict(
                        "clinic_waitlist_load_failed",
                        "Clinic waitlist entry could not be loaded.",
                    )
                })?
                .ok_or_else(|| {
                    ApiError::not_found(
                        "clinic_waitlist_not_found",
                        "Clinic waitlist entry was not found.",
                    )
                })?;
        let _patient = load_patient_for_access(&self.state, ctx, entry.patient_id).await?;
        let entry = hms_db::referrals::cancel_clinic_waitlist_entry(
            self.pool(),
            self.facility_id(),
            id,
            entry.patient_id,
            ctx.user_id,
            reason,
            Some(ctx.request_id.clone()),
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "clinic_waitlist_cancel_failed",
                "Clinic waitlist entry could not be cancelled.",
            )
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "clinic_waitlist_cancel_failed",
                "Only waiting or offered entries can be cancelled.",
            )
        })?;

        Ok(object(entry))
    }
}

impl AppState {
    pub fn referrals_service(&self) -> ReferralsService {
        ReferralsService::new(self.clone())
    }
}

async fn load_patient_for_access(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    patient_id: Uuid,
) -> Result<PatientRecord, ApiError> {
    let patient = hms_db::patients::get_patient(state.db_pool(), state.facility_id(), patient_id)
        .await
        .map_err(|_| ApiError::conflict("patient_load_failed", "Patient could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("patient_not_found", "Patient was not found."))?;

    require_patient_demographics_access(ctx, &patient).map_err(|_| {
        ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to this patient.",
        )
    })?;
    Ok(patient)
}

async fn load_referral_for_access(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    referral_id: Uuid,
) -> Result<ReferralListItem, ApiError> {
    load_referral_in_mailbox(state, ctx, referral_id, None).await
}

async fn load_referral_in_mailbox(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    referral_id: Uuid,
    mailbox: Option<ReferralMailbox>,
) -> Result<ReferralListItem, ApiError> {
    let referral = hms_db::referrals::get_referral_for_view(
        state.db_pool(),
        state.facility_id(),
        referral_id,
        ctx.user_id,
        mailbox,
    )
    .await
    .map_err(|_| ApiError::conflict("referral_load_failed", "Referral could not be loaded."))?
    .ok_or_else(|| ApiError::not_found("referral_not_found", "Referral was not found."))?;
    let _patient = load_patient_for_access(state, ctx, referral.patient_id).await?;
    Ok(referral)
}

fn require_patient_workflow_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_referral_access(ctx, facility_id).map_err(|error| match error {
        hms_access::AccessError::PatientWorkflowAccessDenied => ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to patient workflow lists.",
        ),
        other => ApiError::from(other),
    })
}

fn require_referral_permission(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_referral_access(ctx, facility_id).map_err(|_| {
        ApiError::forbidden(
            "permission_denied",
            "You do not have permission to perform this action.",
        )
    })
}

fn require_appointment_manage(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_patient_workflow_access(ctx, facility_id, PermissionCode::AppointmentManage)
        .map_err(|_| {
            ApiError::forbidden(
                "permission_denied",
                "You do not have permission to schedule appointments.",
            )
        })
}

fn validate_appointment_window(
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
) -> Result<(), ApiError> {
    if ends_at <= starts_at {
        return Err(ApiError::bad_request(
            "invalid_appointment",
            "Appointment end time must be after start time.",
        ));
    }
    Ok(())
}

fn page_request(query: CursorListQuery) -> Result<(Option<ReferralCursor>, u8), ApiError> {
    let page = cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        DEFAULT_LIMIT,
        MAX_LIMIT,
        |occurred_at, id| ReferralCursor { occurred_at, id },
    )?;
    Ok((page.cursor, page.limit))
}

fn page_response<T, F>(rows: Vec<T>, page_size: u8, cursor_for: F) -> ListResponse<T>
where
    F: Fn(&T) -> String,
{
    cursor_list::page_response(rows, page_size, cursor_for)
}

fn encode_cursor(occurred_at: DateTime<Utc>, id: Uuid) -> String {
    cursor_list::encode_cursor(occurred_at, id)
}

fn required_text(value: String, field: &'static str) -> Result<String, ApiError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(validation_error(field, "This field is required."));
    }
    Ok(value.to_owned())
}

fn validation_error(field: &'static str, message: &'static str) -> ApiError {
    let mut error = ApiError::bad_request("invalid_request", "Request is invalid.");
    error.details = json!({ field: [message] });
    error
}

fn optional_text(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn sla_due_at(priority: ReferralPriority) -> DateTime<Utc> {
    let window = match priority {
        ReferralPriority::Emergency => chrono::Duration::hours(1),
        ReferralPriority::Urgent => chrono::Duration::hours(24),
        ReferralPriority::Routine => chrono::Duration::days(7),
    };
    Utc::now() + window
}
