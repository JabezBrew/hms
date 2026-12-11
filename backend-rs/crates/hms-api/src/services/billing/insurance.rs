use hms_db::billing::insurance_admin::{self, InsuranceChangeError};
use hms_db::billing::{InsurancePlanFilters, InsuranceProviderFilters, PatientInsuranceFilters};
use hms_domain::billing::insurance_admin::{
    InsuranceChangeReceipt, InsuranceRecord, InsuranceRecordKind, RecordInsuranceChangeRequest,
};
use hms_domain::billing::{
    BillingListQuery, InsurancePlanListItem, InsurancePlanListQuery, InsuranceProviderListItem,
    InsuranceProviderListQuery, PatientInsuranceListItem, PatientInsuranceListQuery,
};
use hms_domain::deployment::PermissionCode;
use uuid::Uuid;

use super::common;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::services::auth_factor;
use crate::state::AppState;

fn mask_sensitive_identifier(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.chars().take(5).count() <= 4 {
        return "redacted".to_owned();
    }
    let suffix = trimmed
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<String>();
    format!("redacted-{suffix}")
}

fn redact_patient_insurance_identifiers(
    mut item: PatientInsuranceListItem,
) -> PatientInsuranceListItem {
    item.policy_number = mask_sensitive_identifier(&item.policy_number);
    item.member_id = None;
    item.subscriber_number = None;
    item
}

#[derive(Clone)]
pub struct InsuranceService {
    state: AppState,
}

impl InsuranceService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_providers(
        &self,
        ctx: &hms_access::RequestContext,
        query: InsuranceProviderListQuery,
    ) -> Result<ListResponse<InsuranceProviderListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_insurance_providers(
            self.pool(),
            self.facility_id(),
            cursor,
            i64::from(page_size) + 1,
            InsuranceProviderFilters {
                search: query.search,
                is_active: query.is_active,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "insurance_provider_list_failed",
                "Insurance providers could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_plans(
        &self,
        ctx: &hms_access::RequestContext,
        query: InsurancePlanListQuery,
    ) -> Result<ListResponse<InsurancePlanListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_insurance_plans(
            self.pool(),
            self.facility_id(),
            cursor,
            i64::from(page_size) + 1,
            InsurancePlanFilters {
                provider_id: query.provider_id,
                search: query.search,
                is_active: query.is_active,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "insurance_plan_list_failed",
                "Insurance plans could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_patient_insurances(
        &self,
        ctx: &hms_access::RequestContext,
        query: PatientInsuranceListQuery,
    ) -> Result<ListResponse<PatientInsuranceListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let patient_id = query.patient_id;
        let include_sensitive_identifiers = patient_id.is_some();
        if let Some(patient_id) = patient_id {
            let _patient = common::load_patient_for_access(&self.state, ctx, patient_id).await?;
        }
        let (cursor, page_size) = common::page_request(BillingListQuery {
            cursor: query.cursor,
            limit: query.limit,
            patient_id,
        })?;
        let rows = hms_db::billing::list_patient_insurances(
            self.pool(),
            self.facility_id(),
            cursor,
            i64::from(page_size) + 1,
            PatientInsuranceFilters {
                patient_id,
                search: query.search,
                is_active: query.is_active,
                search_sensitive_identifiers: include_sensitive_identifiers,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_insurance_list_failed",
                "Patient insurance records could not be loaded.",
            )
        })?;
        let rows = if include_sensitive_identifiers {
            rows
        } else {
            rows.into_iter()
                .map(redact_patient_insurance_identifiers)
                .collect()
        };
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn record_detail(
        &self,
        ctx: &hms_access::RequestContext,
        kind: InsuranceRecordKind,
        id: Uuid,
    ) -> Result<ObjectResponse<InsuranceRecord>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let detail =
            insurance_admin::detail(self.pool(), auth_factor::privileged_actor(ctx)?, kind, id)
                .await
                .map_err(|error| change_error(error, false))?;
        self.check_policy_patient(ctx, detail.fields.patient_id())
            .await?;
        Ok(object(detail))
    }

    pub async fn record_change(
        &self,
        ctx: &hms_access::RequestContext,
        request: RecordInsuranceChangeRequest,
    ) -> Result<ObjectResponse<InsuranceChangeReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        hms_access::require_offsite_write_allowed(ctx)?;
        self.check_policy_patient(ctx, request.fields.patient_id())
            .await?;
        let mut actor = auth_factor::privileged_actor(ctx)?;
        if ctx.offsite == hms_access::OffsiteState::OffsiteFreshReauth {
            actor.identity.valid_until = actor.identity.valid_until.min(ctx.reauth.required_after);
        }
        let receipt = insurance_admin::record_change(self.pool(), actor, request)
            .await
            .map_err(|error| change_error(error, true))?;
        Ok(object(receipt))
    }

    pub async fn own_change_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<InsuranceChangeReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        let receipt =
            insurance_admin::own_receipt(self.pool(), auth_factor::privileged_actor(ctx)?, id)
                .await
                .map_err(|error| change_error(error, false))?;
        self.check_policy_patient(ctx, receipt.result.fields.patient_id())
            .await?;
        Ok(object(receipt))
    }

    async fn check_policy_patient(
        &self,
        ctx: &hms_access::RequestContext,
        id: Option<Uuid>,
    ) -> Result<(), ApiError> {
        if let Some(id) = id {
            common::load_patient_for_access(&self.state, ctx, id).await?;
        }
        Ok(())
    }
}

fn change_error(error: anyhow::Error, write: bool) -> ApiError {
    use InsuranceChangeError::*;
    match error.downcast_ref::<InsuranceChangeError>() {
        Some(NotFound) => ApiError::not_found(
            "insurance_record_not_found",
            "The insurance record was not found.",
        ),
        Some(InvalidInput) => ApiError::bad_request(
            "insurance_change_invalid",
            "Review the insurance record fields.",
        ),
        Some(IdentityChanged) => ApiError::conflict(
            "insurance_identity_changed",
            "This record's original identity must remain associated with it.",
        ),
        Some(VersionChanged) => ApiError::conflict(
            "insurance_version_changed",
            "Reload the insurance record before saving.",
        ),
        Some(InactiveParent) => ApiError::conflict(
            "insurance_inactive_parent",
            "Choose an active provider and plan.",
        ),
        Some(IdentifierInUse) => ApiError::conflict(
            "insurance_identifier_used",
            "A record already uses this identifier.",
        ),
        Some(RequestConflict) => ApiError::conflict(
            "insurance_request_conflict",
            "This request was used for a different change.",
        ),
        None if auth_factor::is_authority_error(&error) => auth_factor::error(error),
        None if write => ApiError::conflict(
            "insurance_change_unconfirmed",
            "Check the original insurance change before submitting again.",
        ),
        None => ApiError::conflict(
            "insurance_record_unavailable",
            "The insurance record could not be loaded.",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::mask_sensitive_identifier;

    #[test]
    fn short_policy_identifiers_never_expose_the_entire_value() {
        assert_eq!(mask_sensitive_identifier("ABCD"), "redacted");
        assert_eq!(mask_sensitive_identifier("ABC12"), "redacted-BC12");
    }
}
