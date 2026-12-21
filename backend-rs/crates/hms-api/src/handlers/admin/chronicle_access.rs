use super::*;
use crate::services::admin::chronicle_access::{
    ChronicleAccessPolicy, UpdateChronicleAccessRequest,
};
use serde::de::{value::MapAccessDeserializer, Deserialize, Deserializer, MapAccess, Visitor};

type PolicyResponse = (
    [(HeaderName, &'static str); 1],
    Json<ObjectResponse<ChronicleAccessPolicy>>,
);

#[utoipa::path(
    get, path = "/api/v2/admin/chronicle-access", operation_id = "getAdminChronicleAccess",
    tag = "admin", security(("bearerAuth" = [])),
    responses(
        (status = 200, body = ObjectResponse<ChronicleAccessPolicy>),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn get_chronicle_access(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<PolicyResponse, ApiError> {
    let policy = state.admin_service().get_chronicle_access(&user).await?;
    Ok(([(CACHE_CONTROL, "private, no-store")], Json(policy)))
}

// Serde also decodes structs from positional arrays. A policy change must
// name both fields. Keep duplicate-field detection on the original stream.
pub struct PolicyBody(UpdateChronicleAccessRequest);

impl<'de> Deserialize<'de> for PolicyBody {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct NamedFields;
        impl<'de> Visitor<'de> for NamedFields {
            type Value = PolicyBody;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a chart access settings object")
            }
            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                UpdateChronicleAccessRequest::deserialize(MapAccessDeserializer::new(map))
                    .map(PolicyBody)
            }
        }
        deserializer.deserialize_map(NamedFields)
    }
}

#[utoipa::path(
    put, path = "/api/v2/admin/chronicle-access", operation_id = "putAdminChronicleAccess",
    tag = "admin", security(("bearerAuth" = [])), request_body = UpdateChronicleAccessRequest,
    responses(
        (status = 200, body = ObjectResponse<ChronicleAccessPolicy>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn update_chronicle_access(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    input: Result<Json<PolicyBody>, JsonRejection>,
) -> Result<PolicyResponse, ApiError> {
    let Json(PolicyBody(input)) = input.map_err(|_| {
        ApiError::bad_request(
            "invalid_chronicle_access_request",
            "Provide the care team setting and the version you reviewed.",
        )
    })?;
    let policy = state
        .admin_service()
        .update_chronicle_access(&user, input)
        .await?;
    Ok(([(CACHE_CONTROL, "private, no-store")], Json(policy)))
}
