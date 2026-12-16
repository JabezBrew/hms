use hms_db::inventory::NewPharmacyDispense;
use hms_domain::deployment::PermissionCode;
use hms_domain::inventory::{
    CreatePharmacyDispenseRequest, InventoryListQuery, PharmacyDispenseListItem,
};
use uuid::Uuid;

use super::common::{
    encode_cursor, load_patient_for_access, page_request, page_response, require_inventory_access,
    require_pharmacy_dispense_list_access, require_positive,
};
use crate::error::ApiError;
use crate::response::{object, CachedJsonBytes, ObjectResponse};
use crate::state::AppState;

#[derive(Clone)]
pub struct PharmacyService {
    state: AppState,
}

impl PharmacyService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_dispenses(
        &self,
        ctx: &hms_access::RequestContext,
        query: InventoryListQuery,
    ) -> Result<CachedJsonBytes, ApiError> {
        require_pharmacy_dispense_list_access(ctx, self.facility_id())?;
        let (cursor, page_size) = page_request(query)?;
        let cacheable_hot_page = cursor.is_none();
        if cacheable_hot_page {
            if let Some(response) = self.state.cached_pharmacy_dispenses(ctx, page_size) {
                return Ok(response);
            }
        }
        let _cache_guard = if cacheable_hot_page {
            let lock = self.state.pharmacy_dispenses_cache_lock(ctx, page_size);
            let guard = lock.lock_owned().await;
            if let Some(response) = self.state.cached_pharmacy_dispenses(ctx, page_size) {
                return Ok(response);
            }
            Some(guard)
        } else {
            None
        };
        let generation = self.state.hot_read_generation();
        let rows = hms_db::inventory::list_dispenses(
            self.pool(),
            self.facility_id(),
            cursor,
            i64::from(page_size) + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "pharmacy_dispense_list_failed",
                "Dispenses could not be loaded.",
            )
        })?;
        let response = CachedJsonBytes::new(&page_response(rows, page_size, |item| {
            encode_cursor(item.dispensed_at, item.id)
        }))?;
        if cacheable_hot_page {
            self.state
                .put_cached_pharmacy_dispenses(ctx, page_size, response.clone(), generation);
        }
        Ok(response)
    }

    pub async fn create_dispense(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreatePharmacyDispenseRequest,
        authorization_deadline: chrono::DateTime<chrono::Utc>,
    ) -> Result<ObjectResponse<PharmacyDispenseListItem>, ApiError> {
        require_inventory_access(ctx, self.facility_id(), PermissionCode::PharmacyDispense)?;
        require_positive(payload.quantity, "quantity")?;
        let _patient = load_patient_for_access(&self.state, ctx, payload.patient_id).await?;
        let dispense = hms_db::inventory::create_dispense(
            self.pool(),
            NewPharmacyDispense {
                authorization: Some(
                    crate::services::clinical::prescription_courses::authorization(
                        ctx,
                        authorization_deadline,
                    ),
                ),
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                patient_id: payload.patient_id,
                item_id: payload.item_id,
                location_id: payload.location_id,
                quantity: payload.quantity,
                actor_user_id: ctx.user_id,
            },
        )
        .await
        .map_err(|error| {
            if let Some(error) = super::common::generic_stock_write_error(&error) {
                return error;
            }
            if error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>() {
                return crate::services::clinical::prescription_courses::write_error(error);
            }
            ApiError::conflict(
                "pharmacy_dispense_create_unconfirmed",
                "Dispense could not be saved.",
            )
        })?;
        self.state.invalidate_pharmacy_dispense_cache();
        Ok(object(dispense))
    }
}
