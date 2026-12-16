use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Response;
use hms_access::require_permission;
use hms_domain::capabilities::DeploymentCapabilities;
use hms_domain::deployment::PermissionCode;

use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::RequestContext;
use crate::response::{object, CachedJsonBytes, ObjectResponse};
use crate::state::AppState;

#[utoipa::path(
    get,
    path = "/api/v2/system/deployment-capabilities",
    operation_id = "getSystemDeploymentCapabilities",
    tag = "system",
    security(("bearerAuth" = [])),
    responses(
        (status = 200, description = "Deployment capabilities", body = ObjectResponse<DeploymentCapabilities>),
        (status = 304, description = "Not modified"),
        (status = 401, description = "Authentication required", body = ApiErrorResponse),
        (status = 403, description = "Permission denied", body = ApiErrorResponse)
    )
)]
pub async fn deployment_capabilities(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    require_permission(&user, PermissionCode::SystemDeploymentCapabilitiesView).map_err(|_| {
        ApiError::forbidden(
            "permission_denied",
            "You do not have permission to view deployment capabilities.",
        )
    })?;

    let unavailable = || {
        ApiError::conflict(
            "deployment_capabilities_failed",
            "Deployment capabilities could not be loaded.",
        )
    };
    let capabilities = state
        .deployment_capabilities()
        .await
        .map_err(|_| unavailable())?;
    // Features, capabilities and terminology are unordered maps. Keep their
    // wire order stable across independently authorized reads.
    let mut data = serde_json::to_value(capabilities).map_err(|_| unavailable())?;
    data.sort_all_objects();
    Ok(CachedJsonBytes::new(&object(data))?.into_response_for(&headers))
}
