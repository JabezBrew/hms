use hms_db::laboratory::{LabOrderListFilters, NewLabOrder, OrderContext};
use hms_domain::auth::PatientDataVisibility;
use hms_domain::deployment::PermissionCode;
use hms_domain::laboratory::{
    CancelLabOrderRequest, CreateLabOrderRequest, LabOrderDetail, LabOrderListItem,
    LaboratoryOrderListQuery,
};
use uuid::Uuid;

use super::common;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

const MAX_CLINICAL_NOTES_BYTES: usize = 4_000;

fn clinical_notes(value: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else { return Ok(None) };
    if value.len() > MAX_CLINICAL_NOTES_BYTES
        || value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
    {
        return Err(common::validation_error(
            "clinical_notes",
            "Enter up to 4,000 UTF-8 bytes of clinical notes without unsupported control characters.",
        ));
    }
    Ok((!value.trim().is_empty()).then_some(value))
}

fn detail_actor(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<hms_db::care::lifecycle::CareActor, ApiError> {
    let deadline = ctx.authorization_deadline.ok_or_else(|| {
        ApiError::forbidden(
            "laboratory_authority_required",
            "Current laboratory authority is required.",
        )
    })?;
    let permission = if ctx.has_permission(PermissionCode::LaboratoryOrderManage) {
        PermissionCode::LaboratoryOrderManage
    } else {
        PermissionCode::LaboratoryResultVerify
    };
    Ok(hms_db::care::lifecycle::CareActor {
        identity: hms_db::clinical::prescription_courses::PrescriptionActor {
            facility_id,
            user_id: ctx.user_id,
            request_id: Some(ctx.request_id.clone()),
            authorization: Some(
                crate::services::clinical::prescription_courses::authorization(ctx, deadline),
            ),
        },
        permission,
        feature: hms_domain::deployment::FeatureKey::Laboratory,
    })
}

#[derive(Clone)]
pub struct LabOrdersService {
    state: AppState,
}

impl LabOrdersService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_orders(
        &self,
        ctx: &hms_access::RequestContext,
        query: LaboratoryOrderListQuery,
    ) -> Result<ListResponse<LabOrderListItem>, ApiError> {
        common::require_laboratory_list_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::page_request(query.cursor, query.limit)?;
        let rows = hms_db::laboratory::list_orders_for_viewer(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            LabOrderListFilters {
                status: query.status,
                search: query.search,
                priority: query.priority,
                ordering_provider: query.ordering_provider,
                ordered_by_user_id: query.my_orders.unwrap_or(false).then_some(ctx.user_id),
            },
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "lab_order_list_failed",
                "Laboratory orders could not be loaded.",
            )
        })?;

        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.ordered_at, item.id)
        }))
    }

    pub async fn get_order(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<LabOrderDetail>, ApiError> {
        let scope = self.authorize_order_scope(ctx, id).await?;
        if ctx.has_patient_visibility(PatientDataVisibility::Laboratory)
            || ctx.has_patient_visibility(PatientDataVisibility::FullClinical)
        {
            let detail = hms_db::laboratory::get_order_detail_authorized(
                self.pool(),
                detail_actor(ctx, self.facility_id())?,
                id,
                scope.patient_id,
            )
            .await
            .map_err(|error| {
                common::repository_error(
                    error,
                    "lab_order_load_failed",
                    "Lab order could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found("lab_order_not_found", "Lab order was not found.")
            })?;
            return Ok(object(detail));
        }
        let order = hms_db::laboratory::get_order_by_id_for_viewer(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
        )
        .await
        .map_err(|_| ApiError::conflict("lab_order_load_failed", "Lab order could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("lab_order_not_found", "Lab order was not found."))?;

        Ok(object(LabOrderDetail {
            order,
            clinical_notes: None,
            selected_panels: None,
            patient_context: None,
        }))
    }

    pub(crate) async fn authorize_order_scope(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<OrderContext, ApiError> {
        common::require_laboratory_list_access(ctx, self.facility_id())?;
        common::load_order_for_access(&self.state, ctx, id).await
    }

    pub async fn create_order(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateLabOrderRequest,
    ) -> Result<ObjectResponse<LabOrderListItem>, ApiError> {
        common::require_laboratory_access(
            ctx,
            self.facility_id(),
            PermissionCode::LaboratoryOrderManage,
        )?;
        if payload.test_ids.is_empty() && payload.panel_ids.is_empty() {
            return Err(common::validation_error(
                "tests",
                "At least one test or panel is required.",
            ));
        }
        let _patient =
            common::load_patient_for_access(&self.state, ctx, payload.patient_id).await?;
        let clinical_notes = clinical_notes(payload.clinical_notes)?;
        let care_context = common::validate_care_context(
            &self.state,
            payload.patient_id,
            payload.encounter_id,
            payload.visit_id,
        )
        .await?;
        let order = hms_db::laboratory::create_order_with_notes_authorized(
            self.pool(),
            common::laboratory_order_actor(ctx, self.facility_id())?,
            NewLabOrder {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                patient_id: payload.patient_id,
                encounter_id: care_context.encounter_id,
                visit_id: care_context.visit_id,
                test_ids: payload.test_ids,
                panel_ids: payload.panel_ids,
                priority: payload.priority,
                actor_user_id: ctx.user_id,
            },
            clinical_notes.as_deref(),
        )
        .await
        .map_err(|error| {
            common::repository_error(
                error,
                "lab_order_create_failed",
                "Laboratory order could not be created.",
            )
        })?;

        self.state.invalidate_patient_chronicle_cache();
        self.state.invalidate_ward_board_cache();
        Ok(object(order))
    }

    pub async fn submit_order(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<LabOrderListItem>, ApiError> {
        common::require_laboratory_access(
            ctx,
            self.facility_id(),
            PermissionCode::LaboratoryOrderManage,
        )?;
        let _context = common::load_order_for_access(&self.state, ctx, id).await?;
        let order = hms_db::laboratory::submit_order_for_viewer(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "lab_order_submit_failed",
                "Lab order could not be submitted.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("lab_order_not_found", "Lab order was not found."))?;

        self.state.invalidate_ward_board_cache();
        Ok(object(order))
    }

    pub async fn collect_order(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<LabOrderListItem>, ApiError> {
        common::require_laboratory_access(
            ctx,
            self.facility_id(),
            PermissionCode::LaboratoryOrderManage,
        )?;
        let _context = common::load_order_for_access(&self.state, ctx, id).await?;
        let order = hms_db::laboratory::collect_order_for_viewer(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "lab_order_collect_failed",
                "Lab order could not be marked as collected.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("lab_order_not_found", "Lab order was not found."))?;

        self.state.invalidate_ward_board_cache();
        Ok(object(order))
    }

    pub async fn start_order_processing(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<LabOrderListItem>, ApiError> {
        common::require_laboratory_access(
            ctx,
            self.facility_id(),
            PermissionCode::LaboratoryOrderManage,
        )?;
        let _context = common::load_order_for_access(&self.state, ctx, id).await?;
        let order = hms_db::laboratory::start_order_processing_for_viewer(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "lab_order_processing_start_failed",
                "Lab order processing could not be started.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("lab_order_not_found", "Lab order was not found."))?;

        self.state.invalidate_ward_board_cache();
        Ok(object(order))
    }

    pub async fn cancel_order(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: CancelLabOrderRequest,
    ) -> Result<ObjectResponse<LabOrderListItem>, ApiError> {
        common::require_laboratory_access(
            ctx,
            self.facility_id(),
            PermissionCode::LaboratoryOrderManage,
        )?;
        let _context = common::load_order_for_access(&self.state, ctx, id).await?;
        let cancellation_reason =
            common::normalize_optional_text(payload.cancellation_reason, "cancellation_reason")?;
        let order = hms_db::laboratory::cancel_order(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            cancellation_reason,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "lab_order_cancel_failed",
                "Lab order could not be cancelled.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("lab_order_not_found", "Lab order was not found."))?;

        self.state.invalidate_patient_chronicle_cache();
        self.state.invalidate_ward_board_cache();
        Ok(object(order))
    }
}
