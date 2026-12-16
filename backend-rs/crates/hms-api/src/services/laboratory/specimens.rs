use hms_db::laboratory::{NewSpecimen, SpecimenRejectionError};
use hms_domain::deployment::PermissionCode;
use hms_domain::laboratory::{
    CreateSpecimenRequest, LaboratoryListQuery, RejectLaboratorySpecimenRequest, SpecimenListItem,
};
use uuid::Uuid;

use super::common;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

#[derive(Clone)]
pub struct LabSpecimensService {
    state: AppState,
}

impl LabSpecimensService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_specimens(
        &self,
        ctx: &hms_access::RequestContext,
        query: LaboratoryListQuery,
    ) -> Result<ListResponse<SpecimenListItem>, ApiError> {
        common::require_laboratory_list_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::page_request(query.cursor, query.limit)?;
        let rows = hms_db::laboratory::list_specimens(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict("specimen_list_failed", "Specimens could not be loaded.")
        })?;

        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.collected_at, item.id)
        }))
    }

    pub async fn get_specimen(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<SpecimenListItem>, ApiError> {
        common::require_laboratory_list_access(ctx, self.facility_id())?;
        let _context = common::load_specimen_for_access(&self.state, ctx, id).await?;
        let specimen = hms_db::laboratory::get_specimen_by_id(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| {
                ApiError::conflict("specimen_load_failed", "Specimen could not be loaded.")
            })?
            .ok_or_else(|| ApiError::not_found("specimen_not_found", "Specimen was not found."))?;

        Ok(object(specimen))
    }

    pub async fn create_specimen(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateSpecimenRequest,
    ) -> Result<ObjectResponse<SpecimenListItem>, ApiError> {
        common::require_laboratory_access(
            ctx,
            self.facility_id(),
            PermissionCode::LaboratoryOrderManage,
        )?;
        let specimen_type = common::normalize_text(payload.specimen_type, "specimen_type")?;
        let order = common::load_order_for_access(&self.state, ctx, payload.order_id).await?;
        let specimen = hms_db::laboratory::create_specimen(
            self.pool(),
            NewSpecimen {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                order_id: order.id,
                patient_id: order.patient_id,
                specimen_type,
                actor_user_id: ctx.user_id,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict("specimen_create_failed", "Specimen could not be saved.")
        })?;

        self.state.invalidate_ward_board_cache();
        Ok(object(specimen))
    }

    pub async fn receive_specimen(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<SpecimenListItem>, ApiError> {
        let actor = common::laboratory_order_actor(ctx, self.facility_id())?;
        let target = common::load_specimen_for_access(&self.state, ctx, id).await?;
        let specimen = hms_db::laboratory::receive_specimen_authorized(self.pool(), actor, target)
            .await
            .map_err(|error| {
                if error
                    .downcast_ref::<sqlx::Error>()
                    .and_then(sqlx::Error::as_database_error)
                    .is_some_and(|error| error.code().as_deref() == Some("55P03"))
                {
                    return ApiError::conflict(
                        "specimen_receive_failed",
                        "The specimen or order is being updated. Refresh before trying again.",
                    );
                }
                common::repository_error(
                    error,
                    "specimen_receive_failed",
                    "Specimen could not be received.",
                )
            })?
            .ok_or_else(|| ApiError::not_found("specimen_not_found", "Specimen was not found."))?;

        Ok(object(specimen))
    }

    pub async fn reject_specimen(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: RejectLaboratorySpecimenRequest,
    ) -> Result<ObjectResponse<SpecimenListItem>, ApiError> {
        let actor = common::laboratory_order_actor(ctx, self.facility_id())?;
        let target = common::load_specimen_for_access(&self.state, ctx, id).await?;
        let specimen = hms_db::laboratory::reject_specimen_authorized(
            self.pool(),
            actor,
            target,
            payload.reason,
        )
        .await
        .map_err(|error| {
            if let Some(error) = error.downcast_ref::<SpecimenRejectionError>() {
                return match error {
                    SpecimenRejectionError::InvalidReason => ApiError::bad_request(
                        "specimen_rejection_reason_invalid",
                        "Enter a reason for rejecting the specimen.",
                    ),
                    SpecimenRejectionError::Conflict => ApiError::conflict(
                        "specimen_rejection_conflict",
                        "This specimen cannot be rejected from its current state.",
                    ),
                };
            }
            if error
                .downcast_ref::<sqlx::Error>()
                .and_then(sqlx::Error::as_database_error)
                .is_some_and(|e| e.code().as_deref() == Some("55P03"))
            {
                return ApiError::conflict(
                    "specimen_rejection_busy",
                    "The specimen is being updated. Refresh it before trying again.",
                );
            }
            common::repository_error(
                error,
                "specimen_rejection_write_unconfirmed",
                "Specimen rejection could not be confirmed.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("specimen_not_found", "Specimen was not found."))?;
        Ok(object(specimen))
    }
}
