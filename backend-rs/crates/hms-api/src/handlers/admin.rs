pub mod chronicle_access;
pub mod organization_units;
use axum::extract::{
    rejection::{JsonRejection, PathRejection, QueryRejection},
    Path, Query, State,
};
use axum::http::header::{HeaderName, CACHE_CONTROL};
use axum::Json;
use hms_domain::admin::{
    AdminLimitQuery, AdminListQuery, AuditEventListGetQuery, AuditEventListItem,
    AuditEventListQuery, AuditEventStatistics, AuditExportDownload, AuditExportReceipt,
    AuthorityAppointmentListItem, AuthorityAppointmentStaff, AuthorityAppointmentStaffQuery,
    CommitteeListItem, CreateAuthorityAppointmentRequest, CreateCommitteeRequest,
    CreateDelegationRequest, CreateOrganizationUnitRequest, CreatePermissionAssignmentRequest,
    CreatePositionRequest, CreatePositionTemplateRequest, CreateStaffRequest, DelegationListItem,
    FeatureEntitlementListItem, OrganizationUnitListItem, OrganizationUnitListQuery,
    PermissionAssignmentListItem, PositionListItem, PositionTemplateListItem, PractitionerListItem,
    PractitionerListQuery, PrepareAuditExport, StaffDirectoryItem, StaffFilterFacetQuery,
    StaffFilterFacets, StaffListItem, StaffListQuery, StaffWardOption,
    UpdateFeatureEntitlementRequest, UpdateStaffRequest, UpsertPractitionerProfileRequest,
};
use hms_domain::deployment::FeatureKey;
use uuid::Uuid;

use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::RequestContext;
use crate::response::{ListResponse, ObjectResponse};
use crate::state::AppState;

fn invalid_organization_request() -> ApiError {
    ApiError::bad_request(
        "invalid_organization_unit_command",
        "Review the supported organization fields.",
    )
}

#[utoipa::path(get, path = "/api/v2/admin/org-units", operation_id = "getAdminOrgUnits", tag = "admin", security(("bearerAuth" = [])), params(OrganizationUnitListQuery), responses((status = 400, body = ApiErrorResponse), (status = 200, body = ListResponse<OrganizationUnitListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_org_units(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    query: Result<Query<OrganizationUnitListQuery>, QueryRejection>,
) -> Result<Json<ListResponse<OrganizationUnitListItem>>, ApiError> {
    let Query(query) = query.map_err(|_| invalid_organization_request())?;
    Ok(Json(
        state.admin_service().list_org_units(&user, query).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/org-units", operation_id = "postAdminOrgUnits", tag = "admin", security(("bearerAuth" = [])), request_body = CreateOrganizationUnitRequest, responses((status = 200, body = ObjectResponse<hms_domain::organization_units::OrganizationUnitCommandReceipt>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn create_org_unit(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    payload: Result<Json<CreateOrganizationUnitRequest>, JsonRejection>,
) -> Result<
    Json<ObjectResponse<hms_domain::organization_units::OrganizationUnitCommandReceipt>>,
    ApiError,
> {
    let Json(payload) = payload.map_err(|_| invalid_organization_request())?;
    Ok(Json(
        state
            .admin_service()
            .create_org_unit(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/org-units/{id}", operation_id = "getAdminOrgUnitById", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Organization unit ID")), responses((status = 400, body = ApiErrorResponse), (status = 200, body = ObjectResponse<OrganizationUnitListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_org_unit(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<ObjectResponse<OrganizationUnitListItem>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid_organization_request())?;
    Ok(Json(state.admin_service().get_org_unit(&user, id).await?))
}

#[utoipa::path(get, path = "/api/v2/admin/org-units/{id}/children", operation_id = "getAdminOrgUnitChildren", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery, ("id" = Uuid, Path, description = "Organization unit ID")), responses((status = 400, body = ApiErrorResponse), (status = 200, body = ListResponse<OrganizationUnitListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn list_org_unit_children(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<AdminListQuery>, QueryRejection>,
) -> Result<Json<ListResponse<OrganizationUnitListItem>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid_organization_request())?;
    let Query(query) = query.map_err(|_| invalid_organization_request())?;
    Ok(Json(
        state
            .admin_service()
            .list_org_unit_children(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/org-units/{id}/ancestors", operation_id = "getAdminOrgUnitAncestors", tag = "admin", security(("bearerAuth" = [])), params(AdminLimitQuery, ("id" = Uuid, Path, description = "Organization unit ID")), responses((status = 400, body = ApiErrorResponse), (status = 200, body = ListResponse<OrganizationUnitListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn list_org_unit_ancestors(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<AdminLimitQuery>, QueryRejection>,
) -> Result<Json<ListResponse<OrganizationUnitListItem>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid_organization_request())?;
    let Query(query) = query.map_err(|_| invalid_organization_request())?;
    Ok(Json(
        state
            .admin_service()
            .list_org_unit_ancestors(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/org-units/{id}/descendants", operation_id = "getAdminOrgUnitDescendants", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery, ("id" = Uuid, Path, description = "Organization unit ID")), responses((status = 400, body = ApiErrorResponse), (status = 200, body = ListResponse<OrganizationUnitListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn list_org_unit_descendants(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<AdminListQuery>, QueryRejection>,
) -> Result<Json<ListResponse<OrganizationUnitListItem>>, ApiError> {
    let Path(id) = path.map_err(|_| invalid_organization_request())?;
    let Query(query) = query.map_err(|_| invalid_organization_request())?;
    Ok(Json(
        state
            .admin_service()
            .list_org_unit_descendants(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/position-templates", operation_id = "getAdminPositionTemplates", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<PositionTemplateListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_position_templates(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<PositionTemplateListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_position_templates(&user, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/position-templates", operation_id = "postAdminPositionTemplates", tag = "admin", security(("bearerAuth" = [])), request_body = CreatePositionTemplateRequest, responses((status = 200, body = ObjectResponse<PositionTemplateListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn create_position_template(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreatePositionTemplateRequest>,
) -> Result<Json<ObjectResponse<PositionTemplateListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .create_position_template(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/positions", operation_id = "getAdminPositions", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<PositionListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_positions(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<PositionListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().list_positions(&user, query).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/positions", operation_id = "postAdminPositions", tag = "admin", security(("bearerAuth" = [])), request_body = CreatePositionRequest, responses((status = 200, body = ObjectResponse<PositionListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn create_position(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreatePositionRequest>,
) -> Result<Json<ObjectResponse<PositionListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .create_position(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/authority-appointments", operation_id = "getAdminAuthorityAppointments", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<AuthorityAppointmentListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_authority_appointments(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<AuthorityAppointmentListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_authority_appointments(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/authority-appointments/eligible-staff", operation_id = "getAdminAuthorityAppointmentStaff", tag = "admin", security(("bearerAuth" = [])), params(AuthorityAppointmentStaffQuery), responses((status = 200, body = ListResponse<AuthorityAppointmentStaff>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_authority_appointment_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    query: Result<Query<AuthorityAppointmentStaffQuery>, QueryRejection>,
) -> Result<
    (
        [(HeaderName, &'static str); 1],
        Json<ListResponse<AuthorityAppointmentStaff>>,
    ),
    ApiError,
> {
    let Query(query) = query.map_err(|_| {
        ApiError::bad_request(
            "invalid_authority_appointment_staff_query",
            "Review the staff search or reference.",
        )
    })?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(
            state
                .admin_service()
                .list_authority_appointment_staff(&user, query)
                .await?,
        ),
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/authority-appointments", operation_id = "postAdminAuthorityAppointments", tag = "admin", security(("bearerAuth" = [])), request_body = CreateAuthorityAppointmentRequest, responses((status = 200, body = ObjectResponse<AuthorityAppointmentListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn create_authority_appointment(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateAuthorityAppointmentRequest>,
) -> Result<Json<ObjectResponse<AuthorityAppointmentListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .create_authority_appointment(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/permission-assignments", operation_id = "getAdminPermissionAssignments", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<PermissionAssignmentListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_permission_assignments(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<PermissionAssignmentListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_permission_assignments(&user, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/permission-assignments", operation_id = "postAdminPermissionAssignments", tag = "admin", security(("bearerAuth" = [])), request_body = CreatePermissionAssignmentRequest, responses((status = 200, body = ObjectResponse<PermissionAssignmentListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn create_permission_assignment(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreatePermissionAssignmentRequest>,
) -> Result<Json<ObjectResponse<PermissionAssignmentListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .create_permission_assignment(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/features", operation_id = "getAdminFeatures", tag = "admin", security(("bearerAuth" = [])), responses((status = 200, body = ListResponse<FeatureEntitlementListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_feature_entitlements(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ListResponse<FeatureEntitlementListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_feature_entitlements(&user)
            .await?,
    ))
}

#[utoipa::path(patch, path = "/api/v2/admin/features/{key}", operation_id = "patchAdminFeature", tag = "admin", security(("bearerAuth" = [])), params(("key" = FeatureKey, Path, description = "Feature key")), request_body = UpdateFeatureEntitlementRequest, responses((status = 200, body = ObjectResponse<FeatureEntitlementListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn update_feature_entitlement(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(key): Path<FeatureKey>,
    Json(payload): Json<UpdateFeatureEntitlementRequest>,
) -> Result<Json<ObjectResponse<FeatureEntitlementListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .update_feature_entitlement(&user, key, payload)
            .await?,
    ))
}

#[utoipa::path(delete, path = "/api/v2/admin/features/{key}", operation_id = "deleteAdminFeature", tag = "admin", security(("bearerAuth" = [])), params(("key" = FeatureKey, Path, description = "Feature key")), responses((status = 200, body = ObjectResponse<FeatureEntitlementListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn delete_feature_entitlement(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(key): Path<FeatureKey>,
) -> Result<Json<ObjectResponse<FeatureEntitlementListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .delete_feature_entitlement(&user, key)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/staff", operation_id = "getAdminStaff", tag = "admin", security(("bearerAuth" = [])), params(StaffListQuery), responses((status = 200, body = ListResponse<StaffListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<StaffListQuery>,
) -> Result<Json<ListResponse<StaffListItem>>, ApiError> {
    Ok(Json(state.admin_service().list_staff(&user, query).await?))
}

#[utoipa::path(get, path = "/api/v2/admin/staff/ward-options", operation_id = "getAdminStaffWardOptions", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<StaffWardOption>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn list_staff_ward_options(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<
    (
        [(HeaderName, &'static str); 1],
        Json<ListResponse<StaffWardOption>>,
    ),
    ApiError,
> {
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(
            state
                .admin_service()
                .list_staff_ward_options(&user, query)
                .await?,
        ),
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/staff/filter-facets", operation_id = "getAdminStaffFilterFacets", tag = "admin", security(("bearerAuth" = [])), params(StaffFilterFacetQuery), responses((status = 200, body = ObjectResponse<StaffFilterFacets>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn staff_filter_facets(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<StaffFilterFacetQuery>,
) -> Result<Json<ObjectResponse<StaffFilterFacets>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .staff_filter_facets(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/staff/directory", operation_id = "getStaffDirectory", tag = "staff", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<StaffDirectoryItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_staff_directory(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<StaffDirectoryItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_staff_directory(&user, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/staff", operation_id = "postAdminStaff", tag = "admin", security(("bearerAuth" = [])), request_body = CreateStaffRequest, responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn create_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateStaffRequest>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().create_staff(&user, payload).await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/staff/{id}", operation_id = "getAdminStaffById", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Staff profile ID")), responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(state.admin_service().get_staff(&user, id).await?))
}

#[utoipa::path(patch, path = "/api/v2/admin/staff/{id}", operation_id = "patchAdminStaff", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Staff profile ID")), request_body = UpdateStaffRequest, responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn update_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdateStaffRequest>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .update_staff(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/staff/{id}/force-password-reset", operation_id = "postAdminStaffForcePasswordReset", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Staff profile ID")), responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn force_staff_password_reset(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .force_staff_password_reset(&user, id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/staff/{id}/deactivate", operation_id = "postAdminStaffDeactivate", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Staff profile ID")), responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn deactivate_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().deactivate_staff(&user, id).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/staff/{id}/reactivate", operation_id = "postAdminStaffReactivate", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Staff profile ID")), responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn reactivate_staff(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().reactivate_staff(&user, id).await?,
    ))
}

#[utoipa::path(put, path = "/api/v2/admin/staff/{id}/practitioner-profile", operation_id = "putAdminStaffPractitionerProfile", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Staff profile ID")), request_body = UpsertPractitionerProfileRequest, responses((status = 200, body = ObjectResponse<StaffListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn upsert_staff_practitioner_profile(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpsertPractitionerProfileRequest>,
) -> Result<Json<ObjectResponse<StaffListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .upsert_staff_practitioner_profile(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/practitioners", operation_id = "getAdminPractitioners", tag = "admin", security(("bearerAuth" = [])), params(PractitionerListQuery), responses((status = 200, body = ListResponse<PractitionerListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_practitioners(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<PractitionerListQuery>,
) -> Result<Json<ListResponse<PractitionerListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_practitioners(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/practitioners/{id}", operation_id = "getAdminPractitionerById", tag = "admin", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Practitioner profile or staff id")), responses((status = 200, body = ObjectResponse<PractitionerListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_practitioner(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<PractitionerListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().get_practitioner(&user, id).await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/committees", operation_id = "getAdminCommittees", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<CommitteeListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_committees(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<CommitteeListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().list_committees(&user, query).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/committees", operation_id = "postAdminCommittees", tag = "admin", security(("bearerAuth" = [])), request_body = CreateCommitteeRequest, responses((status = 200, body = ObjectResponse<CommitteeListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn create_committee(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateCommitteeRequest>,
) -> Result<Json<ObjectResponse<CommitteeListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .create_committee(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/delegations", operation_id = "getAdminDelegations", tag = "admin", security(("bearerAuth" = [])), params(AdminListQuery), responses((status = 200, body = ListResponse<DelegationListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_delegations(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminListQuery>,
) -> Result<Json<ListResponse<DelegationListItem>>, ApiError> {
    Ok(Json(
        state.admin_service().list_delegations(&user, query).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/delegations", operation_id = "postAdminDelegations", tag = "admin", security(("bearerAuth" = [])), request_body = CreateDelegationRequest, responses((status = 200, body = ObjectResponse<DelegationListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn create_delegation(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateDelegationRequest>,
) -> Result<Json<ObjectResponse<DelegationListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .create_delegation(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/audit-events", operation_id = "getAdminAuditEvents", tag = "admin", security(("bearerAuth" = [])), params(AuditEventListGetQuery), responses((status = 200, body = ListResponse<AuditEventListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_audit_events(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AuditEventListGetQuery>,
) -> Result<Json<ListResponse<AuditEventListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_audit_events(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/admin/audit-events/stats", operation_id = "getAdminAuditEventStatistics", tag = "admin", security(("bearerAuth" = [])), responses((status = 200, body = ObjectResponse<AuditEventStatistics>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 503, body = ApiErrorResponse)))]
pub async fn audit_event_statistics(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ObjectResponse<AuditEventStatistics>>, ApiError> {
    Ok(Json(
        state.admin_service().audit_event_statistics(&user).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/admin/audit-events/search", operation_id = "postAdminAuditEventsSearch", tag = "admin", security(("bearerAuth" = [])), request_body = AuditEventListQuery, responses((status = 200, body = ListResponse<AuditEventListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_audit_events(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<AuditEventListQuery>,
) -> Result<Json<ListResponse<AuditEventListItem>>, ApiError> {
    Ok(Json(
        state
            .admin_service()
            .list_audit_events(&user, query)
            .await?,
    ))
}

type AuditExportResponse<T> = ([(HeaderName, &'static str); 1], Json<ObjectResponse<T>>);

#[utoipa::path(post, path = "/api/v2/admin/audit-exports", operation_id = "postAdminAuditExport", tag = "admin", security(("bearerAuth" = [])), request_body = PrepareAuditExport, responses((status = 200, body = ObjectResponse<AuditExportReceipt>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse), (status = 429, body = ApiErrorResponse)))]
pub async fn prepare_audit_export(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(input): Json<PrepareAuditExport>,
) -> Result<AuditExportResponse<AuditExportReceipt>, ApiError> {
    let receipt = state
        .admin_service()
        .prepare_audit_export(&user, input)
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(receipt)))
}

#[utoipa::path(get, path = "/api/v2/admin/audit-exports/{request_id}", operation_id = "getAdminAuditExportReceipt", tag = "admin", security(("bearerAuth" = [])), params(("request_id" = Uuid, Path, description = "Original request UUID")), responses((status = 200, body = ObjectResponse<AuditExportReceipt>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_audit_export_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(request_id): Path<Uuid>,
) -> Result<AuditExportResponse<AuditExportReceipt>, ApiError> {
    let receipt = state
        .admin_service()
        .audit_export_receipt(&user, request_id)
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(receipt)))
}

#[utoipa::path(post, path = "/api/v2/admin/audit-exports/{request_id}/download", operation_id = "postAdminAuditExportDownload", tag = "admin", security(("bearerAuth" = [])), params(("request_id" = Uuid, Path, description = "Original request UUID")), responses((status = 200, body = ObjectResponse<AuditExportDownload>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn download_audit_export(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(request_id): Path<Uuid>,
) -> Result<AuditExportResponse<AuditExportDownload>, ApiError> {
    let download = state
        .admin_service()
        .download_audit_export(&user, request_id)
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(download)))
}
