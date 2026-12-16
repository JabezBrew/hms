use super::{require_high_risk_admin_access, AdminService};
use crate::{
    error::ApiError,
    response::{object, ObjectResponse},
    services::auth_factor,
};
use hms_db::admin::audit_exports::{self, AuditExportError};
use hms_domain::{
    admin::{AuditExportDownload, AuditExportReceipt, PrepareAuditExport},
    deployment::PermissionCode,
};
use uuid::Uuid;

fn map_error(error: anyhow::Error) -> ApiError {
    if auth_factor::is_authority_error(&error) {
        return auth_factor::error(error);
    }
    match error.downcast_ref::<AuditExportError>() {
        Some(AuditExportError::InvalidRange) => ApiError::bad_request(
            "audit_export_invalid_range",
            "Choose one to seven UTC dates ending today or earlier.",
        ),
        Some(AuditExportError::RequestConflict) => ApiError::conflict(
            "audit_export_request_conflict",
            "This request belongs to a different date range.",
        ),
        Some(AuditExportError::TooManyEvents) => ApiError::conflict(
            "audit_export_too_many_events",
            "More than 250 exportable events match. Choose a shorter date range.",
        ),
        Some(AuditExportError::Busy) => ApiError::too_many_requests(
            "audit_export_busy",
            "Try again after your current audit exports expire or finish preparing.",
        ),
        Some(AuditExportError::Missing) => ApiError::not_found(
            "audit_export_unavailable",
            "This audit export is unavailable or has expired.",
        ),
        None => ApiError::conflict(
            "audit_export_unconfirmed",
            "Check the original audit export request before preparing another.",
        ),
    }
}

impl AdminService {
    fn audit_export_actor(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<hms_db::auth::assurance::BusinessFactorActor, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        auth_factor::privileged_actor(ctx)
    }

    pub async fn prepare_audit_export(
        &self,
        ctx: &hms_access::RequestContext,
        input: PrepareAuditExport,
    ) -> Result<ObjectResponse<AuditExportReceipt>, ApiError> {
        let actor = self.audit_export_actor(ctx)?;
        // Keep the source scan, retained authority and audit writes on one connection.
        audit_exports::prepare(self.state.background_pool(), actor, input, &ctx.request_id)
            .await
            .map(object)
            .map_err(map_error)
    }

    pub async fn audit_export_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        request_id: Uuid,
    ) -> Result<ObjectResponse<AuditExportReceipt>, ApiError> {
        let actor = self.audit_export_actor(ctx)?;
        audit_exports::own_receipt(self.state.background_pool(), actor, request_id)
            .await
            .map(object)
            .map_err(map_error)
    }

    pub async fn download_audit_export(
        &self,
        ctx: &hms_access::RequestContext,
        request_id: Uuid,
    ) -> Result<ObjectResponse<AuditExportDownload>, ApiError> {
        let actor = self.audit_export_actor(ctx)?;
        let (download, expires_at) = audit_exports::download(
            self.state.background_pool(),
            actor,
            request_id,
            &ctx.request_id,
        )
        .await
        .map_err(map_error)?;
        if ctx.authorization_now().is_none_or(|now| now >= expires_at) {
            return Err(map_error(AuditExportError::Missing.into()));
        }
        Ok(object(download))
    }
}
