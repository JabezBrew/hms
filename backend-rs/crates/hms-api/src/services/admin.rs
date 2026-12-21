mod audit_exports;
pub mod chronicle_access;
pub mod organization_units;
use axum::http::StatusCode;
use chrono::{DateTime, Datelike, Duration, Utc};
use hms_db::admin::{
    AdminCursor, AuditEventFilters, NewAuthorityAppointment, NewCommittee, NewDelegation,
    NewPermissionAssignment, NewPosition, NewPositionTemplate, NewPractitionerProfile,
    NewStaffAccount, OrganizationUnitFilters,
};
use hms_db::provision::{generate_secret_token, hash_refresh_token};
use hms_domain::admin::{
    AdminLimitQuery, AdminListQuery, AuditEventListItem, AuditEventListQuery, AuditEventStatistics,
    AuthorityAppointmentListItem, AuthorityAppointmentStaff, AuthorityAppointmentStaffQuery,
    CommitteeListItem, CreateAuthorityAppointmentRequest, CreateCommitteeRequest,
    CreateDelegationRequest, CreateOrganizationUnitRequest, CreatePermissionAssignmentRequest,
    CreatePositionRequest, CreatePositionTemplateRequest, CreateStaffRequest, DelegationListItem,
    FeatureEntitlementListItem, OrganizationUnitListItem, OrganizationUnitListQuery,
    PermissionAssignmentListItem, PositionListItem, PositionTemplateListItem, PractitionerListItem,
    PractitionerListQuery, StaffDirectoryItem, StaffFilterFacetQuery, StaffFilterFacets, StaffKind,
    StaffListItem, StaffListQuery, StaffWardOption, UpdateFeatureEntitlementRequest,
    UpdateStaffRequest, UpsertPractitionerProfileRequest,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use uuid::Uuid;

use crate::cursor_list;
use crate::error::ApiError;
use crate::response::{list, object, ListResponse, ObjectResponse, PageInfo};
use crate::state::{AccountSetupDeliveryPurpose, AppState, StaffAccountSetupDelivery};

const DEFAULT_LIMIT: u8 = 25;
const MAX_LIMIT: u8 = 100;
const MAX_CODE_LEN: usize = 48;
const MAX_NAME_LEN: usize = 160;
const MAX_TEXT_LEN: usize = 240;
const MAX_EMAIL_LEN: usize = 254;

static AUDIT_STATISTICS_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

fn privileged_write_error(
    error: anyhow::Error,
    definite_code: &'static str,
    definite_message: &'static str,
    unconfirmed_code: &'static str,
) -> ApiError {
    if super::auth_factor::is_authority_error(&error) {
        return super::auth_factor::error(error);
    }
    if let Some(conflict) = error.downcast_ref::<hms_db::admin::FeatureChangeConflict>() {
        use hms_db::admin::FeatureChangeConflict;
        return match conflict {
            FeatureChangeConflict::Dependency => ApiError::conflict(
                "feature_dependency_conflict",
                "This change would leave a required service unavailable.",
            ),
            FeatureChangeConflict::OpenWork => ApiError::conflict(
                "feature_open_work",
                "Resolve outstanding work before turning off this service.",
            ),
        };
    }
    let unique_conflict = error
        .downcast_ref::<sqlx::Error>()
        .and_then(sqlx::Error::as_database_error)
        .is_some_and(|database| database.is_unique_violation());
    if error.is::<hms_db::admin::AdminCommandConflict>() || unique_conflict {
        return ApiError::conflict(definite_code, definite_message);
    }
    ApiError::conflict(
        unconfirmed_code,
        "The administrative change could not be confirmed. Refresh its saved status before submitting another change.",
    )
}

#[derive(Clone)]
pub struct AdminService {
    state: AppState,
}

impl AdminService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    fn ensure_staff_setup_delivery(&self) -> Result<(), ApiError> {
        self.state
            .ensure_account_setup_delivery_available()
            .map_err(|_| {
                ApiError::conflict(
                    "staff_account_setup_delivery_unavailable",
                    "Staff account setup delivery is not configured.",
                )
            })
    }

    async fn deliver_staff_setup_token(
        &self,
        purpose: AccountSetupDeliveryPurpose,
        staff: &StaffListItem,
        token: String,
        expires_at: DateTime<Utc>,
    ) -> Result<(), ApiError> {
        self.state
            .deliver_staff_account_setup(StaffAccountSetupDelivery {
                purpose,
                staff_id: staff.id,
                user_id: staff.user_id,
                email: staff.email.clone(),
                display_name: staff.display_name.clone(),
                token,
                expires_at,
            })
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "staff_account_setup_delivery_failed",
                    "Staff account setup delivery could not be sent.",
                )
            })
    }

    pub async fn list_org_units(
        &self,
        ctx: &hms_access::RequestContext,
        query: OrganizationUnitListQuery,
    ) -> Result<ListResponse<OrganizationUnitListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(AdminListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_organization_units(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
            OrganizationUnitFilters {
                unit_type: query.unit_type,
                is_active: query.is_active,
                parent_unit_id: query.parent_unit_id,
                roots_only: query.roots_only.unwrap_or_default(),
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "org_unit_list_failed",
                "Organization units could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_org_unit(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateOrganizationUnitRequest,
    ) -> Result<
        ObjectResponse<hms_domain::organization_units::OrganizationUnitCommandReceipt>,
        ApiError,
    > {
        self.command_org_unit(
            ctx,
            hms_domain::organization_units::OrganizationUnitReviewedInput::Create {
                client_request_id: payload.client_request_id,
                code: payload.code,
                name: payload.name,
                unit_type: payload.unit_type,
                parent_unit_id: payload.parent_unit_id,
            },
        )
        .await
    }

    pub async fn get_org_unit(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<OrganizationUnitListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        Ok(object(self.load_org_unit(id).await?))
    }

    pub async fn list_org_unit_children(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        query: AdminListQuery,
    ) -> Result<ListResponse<OrganizationUnitListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        self.load_org_unit(id).await?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_organization_unit_children(
            self.pool(),
            self.facility_id(),
            id,
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "org_unit_children_failed",
                "Organization unit children could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_org_unit_ancestors(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        query: AdminLimitQuery,
    ) -> Result<ListResponse<OrganizationUnitListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        self.load_org_unit(id).await?;
        let page_size = query.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let rows = hms_db::admin::list_organization_unit_ancestors(
            self.pool(),
            self.facility_id(),
            id,
            page_size as i64,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "org_unit_ancestors_failed",
                "Organization unit ancestors could not be loaded.",
            )
        })?;
        Ok(list(
            rows,
            PageInfo {
                next_cursor: None,
                has_next: false,
                limit: page_size,
            },
        ))
    }

    pub async fn list_org_unit_descendants(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        query: AdminListQuery,
    ) -> Result<ListResponse<OrganizationUnitListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        self.load_org_unit(id).await?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_organization_unit_descendants(
            self.pool(),
            self.facility_id(),
            id,
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "org_unit_descendants_failed",
                "Organization unit descendants could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_position_templates(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<PositionTemplateListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_position_templates(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "position_template_list_failed",
                "Position templates could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_position_template(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreatePositionTemplateRequest,
    ) -> Result<ObjectResponse<PositionTemplateListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        validate_code(&payload.code)?;
        validate_text(&payload.title, MAX_NAME_LEN, "title")?;
        validate_text(&payload.description, MAX_TEXT_LEN, "description")?;
        ensure_supported_permissions(&self.state, &payload.permission_codes).await?;
        let template = hms_db::admin::create_position_template_authorized(
            self.pool(),
            NewPositionTemplate {
                facility_id: self.facility_id(),
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
                code: payload.code,
                title: payload.title,
                description: payload.description,
                permission_codes: payload.permission_codes,
            },
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "position_template_create_failed",
                "Position template could not be saved.",
                "position_template_create_write_unconfirmed",
            )
        })?;
        Ok(object(template))
    }

    pub async fn list_positions(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<PositionListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_positions(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("position_list_failed", "Positions could not be loaded.")
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_position(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreatePositionRequest,
    ) -> Result<ObjectResponse<PositionListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        validate_code(&payload.code)?;
        validate_text(&payload.title, MAX_NAME_LEN, "title")?;
        let position = hms_db::admin::create_position_authorized(
            self.pool(),
            NewPosition {
                facility_id: self.facility_id(),
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
                code: payload.code,
                title: payload.title,
                org_unit_id: payload.org_unit_id,
                template_id: payload.template_id,
            },
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "position_create_failed",
                "Position could not be saved.",
                "position_create_write_unconfirmed",
            )
        })?;
        Ok(object(position))
    }

    async fn load_org_unit(&self, id: Uuid) -> Result<OrganizationUnitListItem, ApiError> {
        hms_db::admin::get_organization_unit_by_id(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "org_unit_load_failed",
                    "Organization unit could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found("org_unit_not_found", "Organization unit was not found.")
            })
    }

    pub async fn list_authority_appointments(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<AuthorityAppointmentListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_authority_appointments(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "authority_appointment_list_failed",
                "Authority appointments could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_authority_appointment_staff(
        &self,
        ctx: &hms_access::RequestContext,
        query: AuthorityAppointmentStaffQuery,
    ) -> Result<ListResponse<AuthorityAppointmentStaff>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        super::auth_factor::privileged_actor(ctx)?;
        let search = query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if let Some(search) = search {
            validate_text(search, MAX_NAME_LEN, "search")?;
        }
        if query.user_id.is_some() && (query.cursor.is_some() || search.is_some()) {
            return Err(ApiError::bad_request(
                "invalid_authority_appointment_staff_query",
                "Use a staff reference or a name search.",
            ));
        }
        let page = cursor_list::CursorPage {
            cursor: query.cursor,
            limit: query.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, DEFAULT_LIMIT),
        };
        let rows = hms_db::admin::list_authority_appointment_staff(
            self.pool(),
            self.facility_id(),
            page.cursor,
            page.fetch_limit(),
            search,
            query.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "authority_appointment_staff_unavailable",
                "Staff for this appointment could not be loaded.",
            )
        })?;
        Ok(cursor_list::page_response(rows, page.limit, |row| {
            row.user_id.to_string()
        }))
    }

    pub async fn create_authority_appointment(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateAuthorityAppointmentRequest,
    ) -> Result<ObjectResponse<AuthorityAppointmentListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        validate_text(&payload.appointment_type, MAX_CODE_LEN, "appointment_type")?;
        validate_time_window(payload.starts_at, payload.ends_at)?;
        let facility_id = self.facility_id();
        let target_user_id = payload.user_id;
        self.state
            .invalidate_auth_cache_for_user(facility_id, target_user_id);
        let appointment = hms_db::admin::create_authority_appointment_authorized(
            self.pool(),
            NewAuthorityAppointment {
                facility_id,
                position_id: payload.position_id,
                user_id: target_user_id,
                appointed_by_user_id: ctx.user_id,
                appointment_type: payload.appointment_type,
                starts_at: payload.starts_at.unwrap_or_else(Utc::now),
                ends_at: payload.ends_at,
            },
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "authority_appointment_create_failed",
                "Authority appointment could not be saved.",
                "authority_appointment_create_write_unconfirmed",
            )
        })?;
        self.state
            .invalidate_auth_cache_for_user(facility_id, target_user_id);
        Ok(object(appointment))
    }

    pub async fn list_permission_assignments(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<PermissionAssignmentListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_permission_assignments(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "permission_assignment_list_failed",
                "Permission assignments could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_permission_assignment(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreatePermissionAssignmentRequest,
    ) -> Result<ObjectResponse<PermissionAssignmentListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        validate_text(&payload.scope_type, MAX_CODE_LEN, "scope_type")?;
        validate_text(&payload.reason_code, MAX_CODE_LEN, "reason_code")?;
        validate_time_window(payload.starts_at, payload.ends_at)?;
        ensure_supported_permissions(&self.state, &[payload.permission_code]).await?;
        let facility_id = self.facility_id();
        let grantee_user_id = payload.grantee_user_id;
        let services = hms_db::admin::ServiceAssignment {
            features: payload.service_features.unwrap_or_default(),
            visibility: payload.patient_visibility,
        };
        require_grant_authority(
            ctx,
            facility_id,
            grantee_user_id,
            payload.permission_code,
            !services.is_empty(),
        )?;
        if !services.is_empty()
            && (payload.scope_type != "facility"
                || payload.scope_id.is_some()
                || !services.matches(payload.permission_code))
        {
            return Err(ApiError::bad_request(
                "invalid_service_assignment",
                "Service access must match the facility permission.",
            ));
        }
        self.state
            .invalidate_auth_cache_for_user(facility_id, grantee_user_id);
        let assignment = hms_db::admin::create_permission_assignment_authorized(
            self.pool(),
            NewPermissionAssignment {
                facility_id,
                grantee_user_id,
                permission_code: payload.permission_code,
                scope_type: payload.scope_type,
                scope_id: payload.scope_id,
                granted_by_user_id: ctx.user_id,
                starts_at: payload.starts_at.unwrap_or_else(Utc::now),
                ends_at: payload.ends_at,
                reason_code: payload.reason_code,
            },
            services,
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "permission_assignment_create_failed",
                "Permission assignment could not be saved.",
                "permission_assignment_create_write_unconfirmed",
            )
        })?;
        self.state
            .invalidate_auth_cache_for_user(facility_id, grantee_user_id);
        Ok(object(assignment))
    }

    pub async fn list_feature_entitlements(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<ListResponse<FeatureEntitlementListItem>, ApiError> {
        require_feature_entitlement_access(ctx, self.facility_id())?;
        let rows = hms_db::admin::list_feature_entitlements(self.pool(), self.facility_id())
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "feature_entitlement_list_failed",
                    "Feature entitlements could not be loaded.",
                )
            })?;
        Ok(list(
            rows,
            PageInfo {
                next_cursor: None,
                has_next: false,
                limit: DEFAULT_LIMIT,
            },
        ))
    }

    pub async fn update_feature_entitlement(
        &self,
        ctx: &hms_access::RequestContext,
        key: FeatureKey,
        payload: UpdateFeatureEntitlementRequest,
    ) -> Result<ObjectResponse<FeatureEntitlementListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminFeatureEntitlementsManage,
        )?;
        let facility_id = self.facility_id();
        self.state.invalidate_auth_cache_for_facility(facility_id);
        let entitlement = hms_db::admin::update_feature_entitlement_authorized(
            self.pool(),
            facility_id,
            key,
            payload.enabled,
            ctx.user_id,
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "feature_entitlement_update_failed",
                "Feature entitlement could not be updated.",
                "feature_entitlement_update_write_unconfirmed",
            )
        })?
        .ok_or_else(|| ApiError::not_found("feature_not_found", "Feature was not found."))?;
        self.state.invalidate_auth_cache_for_facility(facility_id);
        Ok(object(entitlement))
    }

    pub async fn delete_feature_entitlement(
        &self,
        ctx: &hms_access::RequestContext,
        key: FeatureKey,
    ) -> Result<ObjectResponse<FeatureEntitlementListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminFeatureEntitlementsManage,
        )?;
        let facility_id = self.facility_id();
        self.state.invalidate_auth_cache_for_facility(facility_id);
        let entitlement = hms_db::admin::delete_feature_entitlement_authorized(
            self.pool(),
            facility_id,
            key,
            ctx.user_id,
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "feature_entitlement_delete_failed",
                "Feature entitlement override could not be removed.",
                "feature_entitlement_delete_write_unconfirmed",
            )
        })?
        .ok_or_else(|| ApiError::not_found("feature_not_found", "Feature was not found."))?;
        self.state.invalidate_auth_cache_for_facility(facility_id);
        Ok(object(entitlement))
    }

    pub async fn list_staff(
        &self,
        ctx: &hms_access::RequestContext,
        query: StaffListQuery,
    ) -> Result<ListResponse<StaffListItem>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        let search = query.search;
        let is_active = query.is_active;
        let staff_kind = if query.practitioners_only == Some(true) {
            Some(StaffKind::Clinical)
        } else {
            query.staff_kind
        };
        let department = query.department;
        let position = query.position;
        let page = page_request(AdminListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_staff_accounts(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
            search,
            is_active,
            staff_kind,
            department,
            position,
        )
        .await
        .map_err(|_| ApiError::conflict("staff_list_failed", "Staff could not be loaded."))?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn staff_filter_facets(
        &self,
        ctx: &hms_access::RequestContext,
        query: StaffFilterFacetQuery,
    ) -> Result<ObjectResponse<StaffFilterFacets>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        let facets = hms_db::admin::list_staff_filter_facets(
            self.pool(),
            self.facility_id(),
            query.is_active,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "staff_facets_failed",
                "Staff filter options could not be loaded.",
            )
        })?;
        Ok(object(facets))
    }

    pub async fn list_staff_directory(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<StaffDirectoryItem>, ApiError> {
        require_staff_directory_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_staff_directory(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "staff_directory_failed",
                "Staff directory could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.user_id)
        }))
    }

    pub async fn create_staff(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateStaffRequest,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_high_risk_admin_access(ctx, self.facility_id(), PermissionCode::AdminStaffManage)?;
        validate_staff_payload(&payload)?;
        self.ensure_staff_setup_delivery()?;
        let initial_secret = generate_secret_token();
        let initial_password_hash = self
            .state
            .hash_password_bounded(&initial_secret)
            .await
            .map_err(|_| {
                ApiError::conflict("staff_create_failed", "Staff account could not be saved.")
            })?;
        let setup_token = generate_secret_token();
        let setup_token_hash = hash_refresh_token(&setup_token);
        let setup_token_expires_at = Utc::now() + Duration::minutes(30);
        let staff = hms_db::admin::create_staff_account_authorized(
            self.pool(),
            NewStaffAccount {
                facility_id: self.facility_id(),
                email: payload.email,
                display_name: payload.display_name,
                initial_password_hash,
                setup_token_hash,
                setup_token_expires_at,
                department: payload.department,
                position: payload.position,
                workspace_role: payload.workspace_role,
                hire_date: payload.hire_date,
                created_by_user_id: ctx.user_id,
                practitioner_profile: payload.practitioner_profile.map(practitioner_profile),
            },
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "staff_create_failed",
                "Staff account could not be saved.",
                "staff_create_write_unconfirmed",
            )
        })?;
        if let Err(error) = self
            .deliver_staff_setup_token(
                AccountSetupDeliveryPurpose::StaffAccountSetup,
                &staff,
                setup_token,
                setup_token_expires_at,
            )
            .await
        {
            let removed = hms_db::admin::remove_failed_staff_account_setup(
                self.pool(),
                self.facility_id(),
                staff.id,
                staff.user_id,
                ctx.user_id,
                Some(ctx.request_id.clone()),
            )
            .await;
            if !matches!(removed, Ok(true)) {
                return Err(ApiError::conflict(
                    "staff_create_write_unconfirmed",
                    "The account outcome could not be confirmed after setup delivery failed. Refresh the saved staff account before submitting another change.",
                ));
            }
            return Err(error);
        }
        Ok(object(staff))
    }

    pub async fn get_staff(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        let staff = hms_db::admin::get_staff_account(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict("staff_load_failed", "Staff account could not be loaded.")
            })?
            .ok_or_else(|| {
                ApiError::not_found("staff_not_found", "Staff account was not found.")
            })?;
        Ok(object(staff))
    }

    pub async fn update_staff(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: UpdateStaffRequest,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        validate_staff_update_payload(&payload)?;
        let staff = hms_db::admin::update_staff_account(
            self.pool(),
            self.facility_id(),
            id,
            payload,
            ctx.user_id,
            Some(ctx.request_id.clone()),
        )
        .await
        .map_err(|_| {
            ApiError::conflict("staff_update_failed", "Staff account could not be updated.")
        })?
        .ok_or_else(|| ApiError::not_found("staff_not_found", "Staff account was not found."))?;
        self.state
            .invalidate_auth_cache_for_user(self.facility_id(), staff.user_id);
        Ok(object(staff))
    }

    pub async fn force_staff_password_reset(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_high_risk_admin_access(ctx, self.facility_id(), PermissionCode::AdminStaffManage)?;
        self.ensure_staff_setup_delivery()?;
        let setup_token = generate_secret_token();
        let setup_token_hash = hash_refresh_token(&setup_token);
        let setup_token_expires_at = Utc::now() + Duration::minutes(30);
        let staff = hms_db::admin::prepare_staff_password_reset_delivery_authorized(
            self.pool(),
            self.facility_id(),
            id,
            setup_token_hash.clone(),
            setup_token_expires_at,
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "staff_reset_failed",
                "Staff password reset could not be forced.",
                "staff_reset_write_unconfirmed",
            )
        })?
        .ok_or_else(|| ApiError::not_found("staff_not_found", "Staff account was not found."))?;
        if let Err(error) = self
            .deliver_staff_setup_token(
                AccountSetupDeliveryPurpose::StaffPasswordReset,
                &staff,
                setup_token,
                setup_token_expires_at,
            )
            .await
        {
            let _ = hms_db::admin::cancel_staff_password_reset_delivery(
                self.pool(),
                self.facility_id(),
                staff.user_id,
                &setup_token_hash,
            )
            .await;
            return Err(error);
        }
        let staff = hms_db::admin::finalize_staff_password_reset_authorized(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            Some(ctx.request_id.clone()),
            &setup_token_hash,
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "staff_reset_failed",
                "Staff password reset could not be forced.",
                "staff_reset_write_unconfirmed",
            )
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "staff_reset_failed",
                "Staff password reset could not be forced.",
            )
        })?;
        self.state
            .invalidate_auth_cache_for_user(self.facility_id(), staff.user_id);
        Ok(object(staff))
    }

    pub async fn deactivate_staff(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_high_risk_admin_access(ctx, self.facility_id(), PermissionCode::AdminStaffManage)?;
        let staff = hms_db::admin::deactivate_staff_account_authorized(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "staff_deactivate_failed",
                "Staff account could not be deactivated.",
                "staff_deactivate_write_unconfirmed",
            )
        })?
        .ok_or_else(|| ApiError::not_found("staff_not_found", "Staff account was not found."))?;
        self.state
            .invalidate_auth_cache_for_user(self.facility_id(), staff.user_id);
        Ok(object(staff))
    }

    pub async fn reactivate_staff(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_high_risk_admin_access(ctx, self.facility_id(), PermissionCode::AdminStaffManage)?;
        let staff = hms_db::admin::reactivate_staff_account_authorized(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "staff_reactivate_failed",
                "Staff account could not be reactivated.",
                "staff_reactivate_write_unconfirmed",
            )
        })?
        .ok_or_else(|| ApiError::not_found("staff_not_found", "Staff account was not found."))?;
        self.state
            .invalidate_auth_cache_for_user(self.facility_id(), staff.user_id);
        Ok(object(staff))
    }

    pub async fn upsert_staff_practitioner_profile(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: UpsertPractitionerProfileRequest,
    ) -> Result<ObjectResponse<StaffListItem>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        validate_practitioner_profile(&payload)?;
        let staff = hms_db::admin::upsert_practitioner_profile(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            practitioner_profile(payload),
            Some(ctx.request_id.clone()),
        )
        .await
        .map_err(|error| {
            if error.is::<hms_db::admin::PractitionerProfileScopeConflict>() {
                return ApiError::conflict(
                    "practitioner_profile_scope_conflict",
                    "The existing practitioner profile requires a facility scope review before it can be changed.",
                );
            }
            ApiError::conflict(
                "practitioner_profile_save_failed",
                "Practitioner profile could not be saved.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("staff_not_found", "Staff account was not found."))?;
        Ok(object(staff))
    }

    pub async fn list_staff_ward_options(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<StaffWardOption>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        let capabilities =
            self.state.deployment_capabilities().await.map_err(|_| {
                ApiError::conflict("capabilities_load_failed", "Capabilities failed.")
            })?;
        if capabilities.features.get(&FeatureKey::Wards) != Some(&true) {
            return Err(ApiError::forbidden(
                "feature_disabled",
                "Wards are unavailable.",
            ));
        }
        let page = page_request(query)?;
        let limit = page.fetch_limit();
        let rows = hms_db::admin::list_staff_ward_options(
            self.pool(),
            self.facility_id(),
            page.cursor,
            limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "staff_ward_options_failed",
                "Ward choices could not be loaded.",
            )
        })?;
        let result = page_response(rows, page.limit, |(created_at, option)| {
            encode_cursor(*created_at, option.id)
        });
        Ok(list(
            result.data.into_iter().map(|(_, option)| option).collect(),
            result.page,
        ))
    }

    pub async fn list_practitioners(
        &self,
        ctx: &hms_access::RequestContext,
        query: PractitionerListQuery,
    ) -> Result<ListResponse<PractitionerListItem>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        let search = query.search;
        let is_active = query.is_active;
        let page = page_request(AdminListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_practitioners(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
            search,
            is_active,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "practitioner_list_failed",
                "Practitioners could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn get_practitioner(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<PractitionerListItem>, ApiError> {
        require_staff_access(ctx, self.facility_id())?;
        let practitioner = hms_db::admin::get_practitioner(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict(
                    "practitioner_load_failed",
                    "Practitioner could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found("practitioner_not_found", "Practitioner was not found.")
            })?;
        Ok(object(practitioner))
    }

    pub async fn list_committees(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<CommitteeListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_committees(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("committee_list_failed", "Committees could not be loaded.")
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_committee(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateCommitteeRequest,
    ) -> Result<ObjectResponse<CommitteeListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        validate_code(&payload.code)?;
        validate_text(&payload.name, MAX_NAME_LEN, "name")?;
        validate_text(&payload.mandate, MAX_TEXT_LEN, "mandate")?;
        let committee = hms_db::admin::create_committee(
            self.pool(),
            NewCommittee {
                facility_id: self.facility_id(),
                code: payload.code,
                name: payload.name,
                mandate: payload.mandate,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict("committee_create_failed", "Committee could not be saved.")
        })?;
        Ok(object(committee))
    }

    pub async fn list_delegations(
        &self,
        ctx: &hms_access::RequestContext,
        query: AdminListQuery,
    ) -> Result<ListResponse<DelegationListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_delegations(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("delegation_list_failed", "Delegations could not be loaded.")
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_delegation(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateDelegationRequest,
    ) -> Result<ObjectResponse<DelegationListItem>, ApiError> {
        require_high_risk_admin_access(
            ctx,
            self.facility_id(),
            PermissionCode::AdminAuthorityManage,
        )?;
        validate_text(&payload.reason, MAX_TEXT_LEN, "reason")?;
        validate_time_window(payload.starts_at, payload.ends_at)?;
        ensure_supported_permissions(&self.state, &[payload.permission_code]).await?;
        let facility_id = self.facility_id();
        let delegate_user_id = payload.delegate_user_id;
        require_grant_authority(
            ctx,
            facility_id,
            delegate_user_id,
            payload.permission_code,
            false,
        )?;
        self.state
            .invalidate_auth_cache_for_user(facility_id, delegate_user_id);
        let delegation = hms_db::admin::create_delegation_authorized(
            self.pool(),
            NewDelegation {
                facility_id,
                actor_user_id: ctx.user_id,
                delegator_user_id: payload.delegator_user_id,
                delegate_user_id,
                permission_code: payload.permission_code,
                starts_at: payload.starts_at.unwrap_or_else(Utc::now),
                ends_at: payload.ends_at,
                reason: payload.reason,
            },
            Some(ctx.request_id.clone()),
            super::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            privileged_write_error(
                error,
                "delegation_create_failed",
                "Delegation could not be saved.",
                "delegation_create_write_unconfirmed",
            )
        })?;
        self.state
            .invalidate_auth_cache_for_user(facility_id, delegate_user_id);
        Ok(object(delegation))
    }

    pub async fn audit_event_statistics(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<ObjectResponse<AuditEventStatistics>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        let unavailable = || ApiError {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "audit_statistics_unavailable",
            message: "Audit statistics are temporarily unavailable.",
            details: serde_json::json!({}),
        };
        let _permit = AUDIT_STATISTICS_SLOTS
            .try_acquire()
            .map_err(|_| unavailable())?;
        match tokio::time::timeout(
            std::time::Duration::from_millis(175),
            hms_db::admin::audit_event_statistics(self.state.background_pool(), self.facility_id()),
        )
        .await
        {
            Ok(Ok(statistics)) => Ok(object(statistics)),
            _ => Err(unavailable()),
        }
    }

    pub async fn list_audit_events(
        &self,
        ctx: &hms_access::RequestContext,
        query: AuditEventListQuery,
    ) -> Result<ListResponse<AuditEventListItem>, ApiError> {
        require_admin_access(ctx, self.facility_id())?;
        if !hms_db::admin::audit_labels_supported(
            query.category.as_deref(),
            query.action.as_deref(),
        ) || query.resource_type.as_deref().is_some_and(|resource| {
            resource.trim().is_empty()
                || resource.len() > 128
                || resource.chars().any(char::is_control)
        }) {
            return Err(ApiError::bad_request(
                "invalid_audit_filter",
                "Use a supported audit category, action, and resource type.",
            ));
        }
        if [query.start_date, query.end_date]
            .into_iter()
            .flatten()
            .any(|date| !(1..=9999).contains(&date.year()))
            || query
                .start_date
                .zip(query.end_date)
                .is_some_and(|(start, end)| start > end)
        {
            return Err(ApiError::bad_request(
                "invalid_audit_date_range",
                "Choose dates within years 0001 through 9999, with the end on or after the start.",
            ));
        }
        let timestamp_desc = audit_timestamp_desc(query.ordering.as_deref())?;
        let filters = AuditEventFilters {
            search: query.search,
            category: query.category,
            action: query.action,
            actor_user_id: query.user_id,
            resource_type: query.resource_type,
            start_date: query.start_date,
            end_date: query.end_date,
            timestamp_desc,
        };
        let page = page_request(AdminListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let fetch_limit = page.fetch_limit();
        let rows = hms_db::admin::list_audit_events(
            self.state.background_pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
            filters,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "audit_event_list_failed",
                "Audit events could not be loaded.",
            )
        })?;
        Ok(page_response(rows, page.limit, |item| {
            encode_cursor(item.occurred_at, item.id)
        }))
    }
}

impl AppState {
    pub fn admin_service(&self) -> AdminService {
        AdminService::new(self.clone())
    }
}

fn require_admin_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_admin_authority_access(ctx, facility_id).map_err(ApiError::from)
}

fn require_grant_authority(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
    target: Uuid,
    permission: PermissionCode,
    includes_service: bool,
) -> Result<(), ApiError> {
    // A temporary authority manager must not be able to create or extend
    // their own powers or acquire the second role through a delegation.
    if target == ctx.user_id {
        return Err(ApiError::forbidden(
            "service_self_assignment_denied",
            "Another authorized administrator must assign your access.",
        ));
    }
    if includes_service || permission == PermissionCode::AdminStaffManage {
        require_high_risk_admin_access(ctx, facility_id, PermissionCode::AdminStaffManage)?;
    }
    Ok(())
}

fn audit_timestamp_desc(ordering: Option<&str>) -> Result<bool, ApiError> {
    match ordering.map(str::trim).filter(|value| !value.is_empty()) {
        None | Some("-timestamp") | Some("-occurred_at") => Ok(true),
        Some("timestamp") | Some("occurred_at") => Ok(false),
        Some(_) => Err(ApiError::bad_request(
            "invalid_audit_ordering",
            "Audit log ordering is invalid.",
        )),
    }
}

pub(super) fn require_high_risk_admin_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
    permission: PermissionCode,
) -> Result<(), ApiError> {
    hms_access::require_feature(ctx, FeatureKey::Admin).map_err(ApiError::from)?;
    hms_access::require_high_risk_facility_permission(ctx, facility_id, permission, Utc::now())
        .map_err(ApiError::from)
}

fn require_feature_entitlement_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_feature_entitlement_access(ctx, facility_id).map_err(|error| match error {
        hms_access::AccessError::AdminAuthorityAccessDenied => ApiError::forbidden(
            "permission_denied",
            "You do not have permission to manage feature entitlements.",
        ),
        other => ApiError::from(other),
    })
}

fn require_staff_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_staff_access(ctx, facility_id).map_err(|error| match error {
        hms_access::AccessError::AdminAuthorityAccessDenied => ApiError::forbidden(
            "permission_denied",
            "You do not have permission to manage staff.",
        ),
        other => ApiError::from(other),
    })
}

fn require_staff_directory_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_staff_directory_access(ctx, facility_id).map_err(|error| match error {
        hms_access::AccessError::MissingPermission => ApiError::forbidden(
            "permission_denied",
            "You do not have permission to view the staff directory.",
        ),
        other => ApiError::from(other),
    })
}

async fn ensure_supported_permissions(
    state: &AppState,
    permissions: &[PermissionCode],
) -> Result<(), ApiError> {
    let supported = state
        .deployment_capabilities()
        .await
        .map_err(|_| ApiError::conflict("capabilities_load_failed", "Capabilities failed."))?
        .permissions;
    if permissions
        .iter()
        .any(|permission| !supported.contains(permission))
    {
        return Err(ApiError::bad_request(
            "unsupported_permission",
            "Permission is not supported by this deployment profile.",
        ));
    }
    Ok(())
}

fn validate_staff_payload(payload: &CreateStaffRequest) -> Result<(), ApiError> {
    validate_email(&payload.email)?;
    validate_text(&payload.display_name, MAX_NAME_LEN, "display_name")?;
    if payload.employee_id.is_some()
        || payload.temporary_password.is_some()
        || payload.temp_password.is_some()
        || payload.password.is_some()
    {
        return Err(ApiError::bad_request(
            "staff_onboarding_server_managed",
            "Employee IDs and account setup credentials are generated by Ossal.",
        ));
    }
    validate_text(&payload.department, MAX_NAME_LEN, "department")?;
    validate_text(&payload.position, MAX_NAME_LEN, "position")?;
    if let Some(profile) = payload.practitioner_profile.as_ref() {
        validate_practitioner_profile(profile)?;
    }
    Ok(())
}

fn validate_staff_update_payload(payload: &UpdateStaffRequest) -> Result<(), ApiError> {
    if let Some(value) = payload.display_name.as_ref() {
        validate_text(value, MAX_NAME_LEN, "display_name")?;
    }
    if let Some(value) = payload.department.as_ref() {
        validate_text(value, MAX_NAME_LEN, "department")?;
    }
    if let Some(value) = payload.position.as_ref() {
        validate_text(value, MAX_NAME_LEN, "position")?;
    }
    Ok(())
}

fn validate_practitioner_profile(
    payload: &UpsertPractitionerProfileRequest,
) -> Result<(), ApiError> {
    validate_text(&payload.license_number, MAX_CODE_LEN, "license_number")?;
    validate_text(&payload.specialization, MAX_NAME_LEN, "specialization")?;
    validate_text(&payload.qualification, MAX_NAME_LEN, "qualification")?;
    if let Some(value) = payload.fhir_practitioner_id.as_ref() {
        validate_text(value, MAX_TEXT_LEN, "fhir_practitioner_id")?;
    }
    Ok(())
}

fn practitioner_profile(payload: UpsertPractitionerProfileRequest) -> NewPractitionerProfile {
    NewPractitionerProfile {
        license_number: payload.license_number,
        specialization: payload.specialization,
        qualification: payload.qualification,
        fhir_practitioner_id: payload.fhir_practitioner_id,
    }
}

fn validate_code(value: &str) -> Result<(), ApiError> {
    validate_text(value, MAX_CODE_LEN, "code")?;
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(ApiError::bad_request(
            "invalid_code",
            "Code may only contain letters, numbers, dashes, and underscores.",
        ));
    }
    Ok(())
}

fn validate_email(value: &str) -> Result<(), ApiError> {
    let value = value.trim();
    if value.len() > MAX_EMAIL_LEN
        || !value.contains('@')
        || value.starts_with('@')
        || value.ends_with('@')
    {
        return Err(ApiError::bad_request(
            "invalid_email",
            "Email address is invalid.",
        ));
    }
    Ok(())
}

fn validate_text(value: &str, max_len: usize, field: &'static str) -> Result<(), ApiError> {
    if value.trim().is_empty() || value.len() > max_len {
        return Err(ApiError::bad_request("invalid_text", field));
    }
    Ok(())
}

fn validate_time_window(
    starts_at: Option<DateTime<Utc>>,
    ends_at: Option<DateTime<Utc>>,
) -> Result<(), ApiError> {
    if let (Some(starts_at), Some(ends_at)) = (starts_at, ends_at) {
        if ends_at <= starts_at {
            return Err(ApiError::bad_request(
                "invalid_time_window",
                "End time must be after start time.",
            ));
        }
    }
    Ok(())
}

fn page_request(query: AdminListQuery) -> Result<cursor_list::CursorPage<AdminCursor>, ApiError> {
    Ok(cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        DEFAULT_LIMIT,
        MAX_LIMIT,
        |occurred_at, id| AdminCursor { occurred_at, id },
    )?)
}

fn page_response<T>(
    rows: Vec<T>,
    page_size: u8,
    cursor_for: impl Fn(&T) -> String,
) -> ListResponse<T> {
    cursor_list::page_response(rows, page_size, cursor_for)
}

fn encode_cursor(occurred_at: DateTime<Utc>, id: Uuid) -> String {
    cursor_list::encode_cursor(occurred_at, id)
}
