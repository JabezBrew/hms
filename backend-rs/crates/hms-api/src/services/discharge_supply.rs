use hms_access::RequestContext;
use hms_db::{
    clinical::stock_basis::StockBasisError,
    ward::{discharge_supply as db, WardCursor},
};
use hms_domain::{
    auth::PatientDataVisibility,
    deployment::{FeatureKey, PermissionCode},
    discharge_supply::{
        DischargeSupplyIssueReceipt, DischargeSupplyItem, DischargeSupplyOrderReceipt,
        DischargeSupplyOriginalIssue, DischargeSupplyQueueQuery, IssueDischargeSupplyRequest,
        ReviewDischargeSupplyRequest,
    },
};
use uuid::Uuid;

use crate::{
    cursor_list,
    error::ApiError,
    extractors::NetworkContext,
    response::{object, ListResponse, ObjectResponse},
    services::clinical::medication_access,
    state::AppState,
};

pub struct DischargeSupplyService(AppState);

impl DischargeSupplyService {
    pub fn new(state: AppState) -> Self {
        Self(state)
    }

    pub async fn clinical_list(
        &self,
        proof: NetworkContext,
        discharge: Uuid,
        query: DischargeSupplyQueueQuery,
    ) -> Result<ListResponse<DischargeSupplyItem>, ApiError> {
        require_clinical(
            &proof.context,
            self.0.facility_id(),
            PermissionCode::ClinicalDocumentationView,
        )?;
        if query
            .discharge_case_id
            .is_some_and(|supplied| supplied != discharge)
        {
            return Err(invalid());
        }
        self.list(proof, false, Some(discharge), query).await
    }

    pub async fn pharmacy_queue(
        &self,
        proof: NetworkContext,
        query: DischargeSupplyQueueQuery,
    ) -> Result<ListResponse<DischargeSupplyItem>, ApiError> {
        require_pharmacy(&proof.context, self.0.facility_id())?;
        self.list(proof, true, query.discharge_case_id, query).await
    }

    async fn list(
        &self,
        proof: NetworkContext,
        pharmacy: bool,
        discharge: Option<Uuid>,
        query: DischargeSupplyQueueQuery,
    ) -> Result<ListResponse<DischargeSupplyItem>, ApiError> {
        let page = cursor_list::page_request(
            query.cursor.as_deref(),
            query.limit,
            25,
            50,
            |occurred_at, id| WardCursor { occurred_at, id },
        )
        .map_err(|_| ApiError::bad_request("invalid_cursor", "Cursor is invalid."))?;
        let limit = page.fetch_limit();
        let rows = db::list(
            self.0.db_pool(),
            medication_access::actor(&proof.context, proof.authorization_deadline),
            pharmacy,
            discharge,
            page.cursor,
            limit,
        )
        .await
        .map_err(|error| map_error(error, false))?;
        Ok(cursor_list::page_response(rows, page.limit, |item| {
            cursor_list::encode_cursor(item.prescribed_at, item.prescription_id)
        }))
    }

    pub async fn review(
        &self,
        proof: NetworkContext,
        discharge: Uuid,
        prescription: Uuid,
        input: ReviewDischargeSupplyRequest,
    ) -> Result<ObjectResponse<DischargeSupplyOrderReceipt>, ApiError> {
        require_clinical(
            &proof.context,
            self.0.facility_id(),
            PermissionCode::ClinicalDocumentationManage,
        )?;
        let receipt = db::review(
            self.0.db_pool(),
            medication_access::actor(&proof.context, proof.authorization_deadline),
            discharge,
            prescription,
            input,
        )
        .await
        .map_err(|error| map_error(error, true))?;
        Ok(object(receipt))
    }

    pub async fn issue(
        &self,
        proof: NetworkContext,
        discharge: Uuid,
        prescription: Uuid,
        input: IssueDischargeSupplyRequest,
    ) -> Result<ObjectResponse<DischargeSupplyIssueReceipt>, ApiError> {
        require_pharmacy(&proof.context, self.0.facility_id())?;
        let receipt = db::issue(
            self.0.db_pool(),
            medication_access::actor(&proof.context, proof.authorization_deadline),
            discharge,
            prescription,
            input,
        )
        .await
        .map_err(|error| map_error(error, true))?;
        self.0.invalidate_pharmacy_dispense_cache();
        self.0.invalidate_ward_board_cache();
        self.0.invalidate_patient_chronicle_cache();
        Ok(object(receipt))
    }

    pub async fn original_issue(
        &self,
        proof: NetworkContext,
        request: Uuid,
    ) -> Result<ObjectResponse<DischargeSupplyOriginalIssue>, ApiError> {
        require_pharmacy(&proof.context, self.0.facility_id())?;
        let receipt = db::original_issue(
            self.0.db_pool(),
            medication_access::actor(&proof.context, proof.authorization_deadline),
            request,
        )
        .await
        .map_err(|error| map_error(error, false))?
        .ok_or_else(|| {
            ApiError::not_found(
                "discharge_supply_issue_receipt_not_found",
                "The original take-home issue receipt was not found.",
            )
        })?;
        Ok(object(receipt))
    }
}

fn require_clinical(
    ctx: &RequestContext,
    facility: Uuid,
    permission: PermissionCode,
) -> Result<(), ApiError> {
    hms_access::require_patient_workflow_access(ctx, facility, permission)?;
    if !ctx.has_patient_visibility(PatientDataVisibility::FullClinical) {
        return Err(ApiError::forbidden(
            "medication_visibility_denied",
            "Full clinical access is required to review take-home prescriptions.",
        ));
    }
    Ok(())
}

fn require_pharmacy(ctx: &RequestContext, facility: Uuid) -> Result<(), ApiError> {
    hms_access::require_inventory_access(ctx, facility, PermissionCode::PharmacyDispense)?;
    hms_access::require_feature(ctx, FeatureKey::Patients)?;
    hms_access::require_feature(ctx, FeatureKey::Admissions)?;
    medication_access::require_pharmacy_purpose(ctx)
}

pub(crate) fn invalid() -> ApiError {
    ApiError::bad_request(
        "invalid_discharge_supply",
        "Review the take-home action and try again.",
    )
}

fn map_error(error: anyhow::Error, write: bool) -> ApiError {
    if let Some(reason) = error.downcast_ref::<db::DischargeSupplyError>() {
        use db::DischargeSupplyError::*;
        let code = match reason {
            NotFound => return ApiError::not_found("discharge_supply_not_found", reason.message()),
            InvalidInput => return invalid(),
            ContextChanged => "discharge_supply_context_changed",
            SourceChanged => "discharge_supply_source_changed",
            AlreadyReviewed => "discharge_supply_already_reviewed",
            AlreadyIssued => "discharge_supply_already_issued",
            RequestConflict => "discharge_supply_request_conflict",
        };
        return ApiError::conflict(code, reason.message());
    }
    if let Some(reason) = error.downcast_ref::<StockBasisError>() {
        return ApiError::conflict(reason.code(), reason.message());
    }
    let stock_error = error.to_string();
    if matches!(
        stock_error.as_str(),
        "insufficient_stock" | "pharmacy_issue_lot_limit" | "dispensing_location_not_actionable"
    ) {
        return ApiError::conflict(
            "discharge_supply_stock_unavailable",
            "This location cannot supply the reviewed quantity. Check available stock and select a location.",
        );
    }
    medication_access::error(error, write)
}
