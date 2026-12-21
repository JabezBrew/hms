use super::{
    privileged_write_error, require_admin_access, require_high_risk_admin_access, AdminService,
};
use crate::error::ApiError;
use crate::response::{object, ObjectResponse};
use crate::services::auth_factor::privileged_actor;
use hms_access::{OffsiteState, RequestContext};
use hms_db::chronicle_access_policy as db;
use hms_domain::deployment::PermissionCode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Serialize, ToSchema)]
pub struct ChronicleAccessPolicy {
    /// A clinical relationship is required in addition to normal chart permissions.
    pub require_care_team: bool,
    #[schema(minimum = 0)]
    pub version: i64,
}

impl From<db::Policy> for ChronicleAccessPolicy {
    fn from(policy: db::Policy) -> Self {
        Self {
            require_care_team: policy.require_care_team,
            version: policy.version,
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateChronicleAccessRequest {
    pub require_care_team: bool,
    /// Use the version shown when the administrator reviewed this change.
    #[schema(minimum = 0)]
    pub expected_version: i64,
}

impl AdminService {
    pub async fn get_chronicle_access(
        &self,
        ctx: &RequestContext,
    ) -> Result<ObjectResponse<ChronicleAccessPolicy>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let policy = db::get(self.pool(), self.facility_id())
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "chronicle_access_unavailable",
                    "The current chart access setting could not be loaded.",
                )
            })?;
        Ok(object(policy.into()))
    }

    pub async fn update_chronicle_access(
        &self,
        ctx: &RequestContext,
        input: UpdateChronicleAccessRequest,
    ) -> Result<ObjectResponse<ChronicleAccessPolicy>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        if ctx.offsite != OffsiteState::Onsite {
            return Err(ApiError::forbidden(
                "chronicle_access_onsite_required",
                "Use the facility network to change chart access.",
            ));
        }
        if input.expected_version < 0 {
            return Err(ApiError::bad_request(
                "invalid_chronicle_access_request",
                "Refresh the chart access setting and review the change.",
            ));
        }
        let result = db::set(
            self.pool(),
            self.facility_id(),
            input.require_care_team,
            input.expected_version,
            ctx.user_id,
            Some(ctx.request_id.clone()),
            privileged_actor(ctx)?,
        )
        .await;
        // A commit can succeed even if its reply is lost. Fence all earlier
        // in-flight cache fills, including when the write outcome is unknown.
        self.state.invalidate_patient_chronicle_cache();
        let policy = result.map_err(|error| {
            if error.is::<db::VersionConflict>() {
                return ApiError::conflict(
                    "chronicle_access_version_conflict",
                    "Chart access has changed. Refresh and review the current setting.",
                );
            }
            privileged_write_error(
                error,
                "chronicle_access_update_failed",
                "Chart access could not be updated.",
                "chronicle_access_write_unconfirmed",
            )
        })?;
        Ok(object(policy.into()))
    }
}
