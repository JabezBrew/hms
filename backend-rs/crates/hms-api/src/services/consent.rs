use chrono::{DateTime, Utc};
use hms_access::require_patient_demographics_access;
use hms_db::consent::patient::{self, ConsentCommandError, PatientConsentCommand};
use hms_db::consent::{ConsentCursor, ConsentGrantExpired, NewConsentGrant};
use hms_domain::care::CursorListQuery;
use hms_domain::consent::{
    ConsentGrantListItem, CreateConsentGrantRequest, CreatePatientConsentGrantRequest,
    PatientConsentCommandReceipt, PatientConsentGrant, RevokePatientConsentGrantRequest,
};
use hms_domain::deployment::PermissionCode;
use hms_domain::patients::PatientRecord;
use serde_json::json;
use uuid::Uuid;

use crate::cursor_list;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

const DEFAULT_LIMIT: u8 = 25;
const MAX_LIMIT: u8 = 100;

#[derive(Clone)]
pub struct ConsentService {
    state: AppState,
}

impl ConsentService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_patient_consent_grants(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        query: CursorListQuery,
    ) -> Result<ListResponse<PatientConsentGrant>, ApiError> {
        require_consent_list_access(ctx, self.facility_id())?;
        let (cursor, page_size) = page_request(query)?;
        let rows = patient::list(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            patient_id,
            cursor,
            i64::from(page_size) + 1,
        )
        .await
        .map_err(|error| scoped_consent_error(error, false))?;

        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_patient_consent_grant(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        payload: CreatePatientConsentGrantRequest,
    ) -> Result<ObjectResponse<PatientConsentCommandReceipt>, ApiError> {
        require_consent_permission(ctx, self.facility_id())?;
        require_request_id(payload.request_id)?;
        if payload.purpose.chars().count() > 500
            || payload.purpose.trim().chars().any(char::is_control)
        {
            return Err(validation_error(
                "purpose",
                "Enter up to 500 characters without control characters.",
            ));
        }
        let purpose = required_text(payload.purpose, "purpose")?;
        self.dispatch_patient_consent_command(
            ctx,
            patient_id,
            payload.request_id,
            PatientConsentCommand::Grant {
                scope: payload.scope,
                purpose,
                expires_at: payload.expires_at,
            },
        )
        .await
    }

    pub async fn revoke_patient_consent_grant(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        grant_id: Uuid,
        payload: RevokePatientConsentGrantRequest,
    ) -> Result<ObjectResponse<PatientConsentCommandReceipt>, ApiError> {
        require_consent_permission(ctx, self.facility_id())?;
        require_request_id(payload.request_id)?;
        self.dispatch_patient_consent_command(
            ctx,
            patient_id,
            payload.request_id,
            PatientConsentCommand::Revoke { grant_id },
        )
        .await
    }

    async fn dispatch_patient_consent_command(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        request_id: Uuid,
        command: PatientConsentCommand,
    ) -> Result<ObjectResponse<PatientConsentCommandReceipt>, ApiError> {
        patient::dispatch(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            patient_id,
            request_id,
            command,
        )
        .await
        .map(object)
        .map_err(|error| scoped_consent_error(error, true))
    }

    pub async fn get_patient_consent_command_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        request_id: Uuid,
    ) -> Result<ObjectResponse<PatientConsentCommandReceipt>, ApiError> {
        require_consent_permission(ctx, self.facility_id())?;
        require_request_id(request_id)?;
        patient::receipt(
            self.pool(),
            crate::services::auth_factor::privileged_actor(ctx)?,
            patient_id,
            request_id,
        )
        .await
        .map(object)
        .map_err(|error| scoped_consent_error(error, false))
    }

    pub async fn list_consent_grants(
        &self,
        ctx: &hms_access::RequestContext,
        query: CursorListQuery,
    ) -> Result<ListResponse<ConsentGrantListItem>, ApiError> {
        require_consent_list_access(ctx, self.facility_id())?;
        let (cursor, page_size) = page_request(query)?;
        let rows = hms_db::consent::list_consent_grants(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("consent_list_failed", "Consent grants could not be loaded.")
        })?;

        Ok(page_response(rows, page_size, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_consent_grant(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateConsentGrantRequest,
    ) -> Result<ObjectResponse<ConsentGrantListItem>, ApiError> {
        require_consent_permission(ctx, self.facility_id())?;
        let _patient = load_patient_for_access(&self.state, ctx, payload.patient_id).await?;
        let purpose = required_text(payload.purpose, "purpose")?;
        if let Some(expires_at) = payload.expires_at {
            if expires_at <= Utc::now() {
                return Err(validation_error(
                    "expires_at",
                    "Expiration must be in the future.",
                ));
            }
        }

        let grant = hms_db::consent::create_consent_grant_authorized(
            self.pool(),
            NewConsentGrant {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                patient_id: payload.patient_id,
                scope: payload.scope,
                purpose,
                expires_at: payload.expires_at,
                created_by_user_id: ctx.user_id,
            },
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            if error.is::<ConsentGrantExpired>() {
                return validation_error("expires_at", "Expiration must be in the future.");
            }
            ApiError::conflict(
                "consent_create_write_unconfirmed",
                "Consent grant could not be confirmed. Review existing grants before trying again.",
            )
        })?;

        Ok(object(grant))
    }

    pub async fn revoke_consent_grant(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ConsentGrantListItem>, ApiError> {
        require_consent_permission(ctx, self.facility_id())?;
        let existing = hms_db::consent::get_consent_grant(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict("consent_load_failed", "Consent grant could not be loaded.")
            })?
            .ok_or_else(|| {
                ApiError::not_found("consent_not_found", "Consent grant was not found.")
            })?;
        let _patient = load_patient_for_access(&self.state, ctx, existing.patient_id).await?;
        let grant = hms_db::consent::revoke_consent_grant_authorized(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            ApiError::conflict(
                "consent_revoke_write_unconfirmed",
                "Consent revocation could not be confirmed. Review its saved status before trying again.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("consent_not_found", "Consent grant was not found."))?;

        Ok(object(grant))
    }
}

impl AppState {
    pub fn consent_service(&self) -> ConsentService {
        ConsentService::new(self.clone())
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

fn require_consent_list_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_consent_access(ctx, facility_id).map_err(|error| match error {
        hms_access::AccessError::PatientWorkflowAccessDenied => ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to consent lists.",
        ),
        other => ApiError::from(other),
    })
}

fn require_consent_permission(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_high_risk_facility_permission(
        ctx,
        facility_id,
        PermissionCode::ConsentManage,
        Utc::now(),
    )?;
    hms_access::require_consent_access(ctx, facility_id).map_err(|_| {
        ApiError::forbidden(
            "permission_denied",
            "You do not have permission to perform this action.",
        )
    })
}

fn page_request(query: CursorListQuery) -> Result<(Option<ConsentCursor>, u8), ApiError> {
    let page = cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        DEFAULT_LIMIT,
        MAX_LIMIT,
        |occurred_at, id| ConsentCursor { occurred_at, id },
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

fn require_request_id(id: Uuid) -> Result<(), ApiError> {
    if id.is_nil() {
        return Err(validation_error(
            "request_id",
            "Enter a non-nil request UUID.",
        ));
    }
    Ok(())
}

fn scoped_consent_error(error: anyhow::Error, write: bool) -> ApiError {
    if crate::services::auth_factor::is_authority_error(&error) {
        return crate::services::auth_factor::error(error);
    }
    if error.is::<ConsentGrantExpired>() {
        return validation_error("expires_at", "Expiration must be in the future.");
    }
    match error.downcast_ref::<ConsentCommandError>() {
        Some(ConsentCommandError::PatientNotFound) => {
            ApiError::not_found("patient_not_found", "Patient was not found.")
        }
        Some(ConsentCommandError::GrantNotFound) => {
            ApiError::not_found("consent_not_found", "Consent grant was not found.")
        }
        Some(ConsentCommandError::ReceiptNotFound) => ApiError::not_found(
            "consent_receipt_not_found",
            "Consent receipt was not found.",
        ),
        Some(ConsentCommandError::RequestReused) => ApiError::conflict(
            "consent_request_reused",
            "This request reference was previously used for a different consent command.",
        ),
        None if write => ApiError::conflict(
            "consent_write_unconfirmed",
            "The consent write could not be confirmed. Check its original receipt.",
        ),
        None => ApiError::conflict(
            "consent_read_failed",
            "Consent information could not be loaded.",
        ),
    }
}
