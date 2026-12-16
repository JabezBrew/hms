use chrono::Utc;
use hms_db::billing::nhis_settlement::{self, NhisSettlementConflict};
use hms_db::billing::{
    ClaimListFilters, NewClaim, NewNhisArAdjustment, NewNhisBatch, NewNhisServiceMapping,
    NhisServiceMappingFilters, NhisWriteConflict, RemittanceLineFilters,
};
use hms_domain::billing::{
    BillingListQuery, ClaimListItem, ClaimListQuery, CreateClaimRequest, CreateNhisBatchRequest,
    CreateNhisServiceMappingRequest, CreateRemittanceImportRequest, NhisArAdjustmentEntry,
    NhisBatchExport, NhisBatchListItem, NhisBatchSettlementReview, NhisBatchSubmissionReceipt,
    NhisClaimArState, NhisExportJobListItem, NhisExportJobListQuery, NhisRemittanceReceipt,
    NhisServiceMappingListItem, NhisServiceMappingListQuery, RecordNhisArAdjustmentRequest,
    RecordNhisBatchSubmissionRequest, RemittanceImportListItem, RemittanceLineListItem,
    RemittanceLineListQuery,
};
use hms_domain::deployment::PermissionCode;
use uuid::Uuid;

use super::common;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

#[derive(Clone)]
pub struct NhisService {
    state: AppState,
}

fn nhis_write_error(
    error: anyhow::Error,
    fallback_code: &'static str,
    fallback_message: &'static str,
) -> ApiError {
    if let Some(conflict) = error.downcast_ref::<NhisWriteConflict>() {
        let code = match conflict {
            NhisWriteConflict::ServiceUnavailable => "nhis_service_unavailable",
            NhisWriteConflict::PayerUnavailable => "nhis_payer_unavailable",
            NhisWriteConflict::InvalidClaimSet => "nhis_batch_claim_set_invalid",
            NhisWriteConflict::ClaimsUnavailable => "nhis_batch_claims_unavailable",
            NhisWriteConflict::ClaimsIneligible => "nhis_batch_claims_ineligible",
            NhisWriteConflict::ClaimsAlreadyBatched => "nhis_batch_claims_already_batched",
            NhisWriteConflict::MixedCurrencies => "nhis_batch_currency_mismatch",
            NhisWriteConflict::AmountOutOfRange => "nhis_amount_out_of_range",
            NhisWriteConflict::MappingVersionExhausted => "nhis_mapping_version_exhausted",
            NhisWriteConflict::ExportStateLocked => "nhis_export_state_locked",
            NhisWriteConflict::ExportSnapshotInvalid => "nhis_export_snapshot_invalid",
            NhisWriteConflict::ExportClaimsIneligible => "nhis_export_claims_ineligible",
        };
        return ApiError::conflict(code, conflict.message());
    }
    ApiError::conflict(fallback_code, fallback_message)
}

impl NhisService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_claims(
        &self,
        ctx: &hms_access::RequestContext,
        query: ClaimListQuery,
    ) -> Result<ListResponse<ClaimListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        if let Some(patient_id) = query.patient_id {
            let _patient = common::load_patient_for_access(&self.state, ctx, patient_id).await?;
        }
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_claims(
            self.pool(),
            self.facility_id(),
            ClaimListFilters {
                patient_id: query.patient_id,
                search: query.search,
                status: query.status,
                date_from: query.date_from,
                date_to: query.date_to,
            },
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| ApiError::conflict("claim_list_failed", "Claims could not be loaded."))?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn get_claim(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ClaimListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let claim = hms_db::billing::get_claim(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| ApiError::conflict("claim_load_failed", "Claim could not be loaded."))?
            .ok_or_else(|| ApiError::not_found("claim_not_found", "Claim was not found."))?;
        let _patient = common::load_patient_for_access(&self.state, ctx, claim.patient_id).await?;

        Ok(object(claim))
    }

    pub async fn create_claim(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateClaimRequest,
    ) -> Result<ObjectResponse<ClaimListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        common::require_invoice_patient_access(&self.state, ctx, payload.invoice_id).await?;
        let id = Uuid::new_v4();
        let claim = hms_db::billing::create_claim(
            self.pool(),
            NewClaim {
                id,
                facility_id: self.facility_id(),
                invoice_id: payload.invoice_id,
                claim_number: format!("CLM-{}", &id.simple().to_string()[..10].to_uppercase()),
                actor_user_id: ctx.user_id,
            },
        )
        .await
        .map_err(|_| ApiError::conflict("claim_create_failed", "Claim could not be saved."))?;
        Ok(object(claim))
    }

    pub async fn create_service_mapping(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateNhisServiceMappingRequest,
    ) -> Result<ObjectResponse<NhisServiceMappingListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let nhis_code = common::normalize_text(payload.nhis_code, "nhis_code")?;
        if payload
            .effective_until
            .is_some_and(|until| until <= payload.effective_from)
        {
            return Err(common::validation_error(
                "effective_until",
                "Effective-until must be after effective-from.",
            ));
        }
        let mapping = hms_db::billing::create_nhis_service_mapping(
            self.pool(),
            NewNhisServiceMapping {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                payer_id: payload.payer_id,
                service_id: payload.service_id,
                nhis_code,
                effective_from: payload.effective_from,
                effective_until: payload.effective_until,
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
            },
        )
        .await
        .map_err(|error| {
            nhis_write_error(
                error,
                "nhis_mapping_create_failed",
                "NHIS service mapping could not be confirmed.",
            )
        })?;
        Ok(object(mapping))
    }

    pub async fn list_service_mappings(
        &self,
        ctx: &hms_access::RequestContext,
        query: NhisServiceMappingListQuery,
    ) -> Result<ListResponse<NhisServiceMappingListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_nhis_service_mappings(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            NhisServiceMappingFilters {
                payer_id: query.payer_id.or(query.payer),
                search: query.search,
                active: query.active,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "nhis_mapping_list_failed",
                "NHIS service mappings could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_batches(
        &self,
        ctx: &hms_access::RequestContext,
        query: BillingListQuery,
    ) -> Result<ListResponse<NhisBatchListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::page_request(query)?;
        let rows = hms_db::billing::list_nhis_batches(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "nhis_batch_list_failed",
                "NHIS batches could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_batch(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateNhisBatchRequest,
    ) -> Result<ObjectResponse<NhisBatchListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        common::validate_claim_ids(&payload.claim_ids)?;
        let contexts =
            hms_db::billing::claim_contexts(self.pool(), self.facility_id(), &payload.claim_ids)
                .await
                .map_err(|_| {
                    ApiError::conflict("claim_load_failed", "Claims could not be loaded.")
                })?;
        if contexts.len() != payload.claim_ids.len() {
            return Err(ApiError::not_found(
                "claim_not_found",
                "One or more claims were not found.",
            ));
        }
        for context in contexts {
            let _patient =
                common::load_patient_for_access(&self.state, ctx, context.patient_id).await?;
        }
        let id = Uuid::new_v4();
        let batch = hms_db::billing::create_nhis_batch(
            self.pool(),
            NewNhisBatch {
                id,
                facility_id: self.facility_id(),
                batch_number: format!("NHB-{}", &id.simple().to_string()[..10].to_uppercase()),
                claim_ids: payload.claim_ids,
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
            },
        )
        .await
        .map_err(|error| {
            nhis_write_error(
                error,
                "nhis_batch_create_failed",
                "NHIS batch could not be confirmed.",
            )
        })?;
        Ok(object(batch))
    }

    pub async fn export_batch(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<NhisBatchExport>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let exported = hms_db::billing::export_nhis_batch(
            self.state.background_pool(),
            hms_db::billing::NhisBatchExportCommand {
                facility_id: self.facility_id(),
                batch_id: id,
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
            },
        )
        .await
        .map_err(|error| {
            nhis_write_error(
                error,
                "nhis_batch_export_failed",
                "The export record could not be confirmed.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("nhis_batch_not_found", "NHIS batch was not found."))?;
        Ok(object(exported))
    }

    pub async fn list_export_jobs(
        &self,
        ctx: &hms_access::RequestContext,
        query: NhisExportJobListQuery,
    ) -> Result<ListResponse<NhisExportJobListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_nhis_export_jobs(
            self.state.background_pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "nhis_export_list_failed",
                "NHIS export jobs could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn get_claim_ar_state(
        &self,
        ctx: &hms_access::RequestContext,
        claim_id: Uuid,
    ) -> Result<ObjectResponse<NhisClaimArState>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let claim = hms_db::billing::get_claim(self.pool(), self.facility_id(), claim_id)
            .await
            .map_err(|_| ApiError::conflict("claim_load_failed", "Claim could not be loaded."))?
            .ok_or_else(|| ApiError::not_found("claim_not_found", "Claim was not found."))?;
        let _patient = common::load_patient_for_access(&self.state, ctx, claim.patient_id).await?;
        let state = hms_db::billing::nhis_claim_ar_state(self.pool(), self.facility_id(), claim_id)
            .await
            .map_err(|_| {
                ApiError::conflict("nhis_ar_load_failed", "NHIS AR state could not be loaded.")
            })?
            .ok_or_else(|| ApiError::not_found("claim_not_found", "Claim was not found."))?;
        Ok(object(state))
    }

    pub async fn record_claim_ar_adjustment(
        &self,
        ctx: &hms_access::RequestContext,
        claim_id: Uuid,
        payload: RecordNhisArAdjustmentRequest,
    ) -> Result<ObjectResponse<NhisArAdjustmentEntry>, ApiError> {
        hms_access::require_high_risk_facility_permission(
            ctx,
            self.facility_id(),
            PermissionCode::NhisClaimManage,
            Utc::now(),
        )?;
        common::require_positive(payload.amount_minor, "amount_minor")?;
        let reason = common::normalize_text(payload.reason, "reason")?;
        let claim = hms_db::billing::get_claim(self.pool(), self.facility_id(), claim_id)
            .await
            .map_err(|_| ApiError::conflict("claim_load_failed", "Claim could not be loaded."))?
            .ok_or_else(|| ApiError::not_found("claim_not_found", "Claim was not found."))?;
        let _patient = common::load_patient_for_access(&self.state, ctx, claim.patient_id).await?;
        let entry = hms_db::billing::record_nhis_ar_adjustment_authorized(
            self.pool(),
            NewNhisArAdjustment {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                claim_id,
                adjustment_kind: payload.adjustment_kind,
                amount_minor: payload.amount_minor,
                reason,
                recorded_by_user_id: ctx.user_id,
            },
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            use hms_db::billing::FinancialWriteConflict;
            if let Some(conflict) = error.downcast_ref::<FinancialWriteConflict>() {
                return match conflict {
                    FinancialWriteConflict::ClaimUsesBatchSettlement => {
                        ApiError::conflict(
                            "nhis_ar_adjustment_batch_controlled",
                            "This claim uses batch remittance. Open its NHIS batch to record an allocation.",
                        )
                    }
                    _ => ApiError::conflict(
                        "nhis_ar_adjustment_failed",
                        "NHIS AR adjustment could not be recorded.",
                    ),
                };
            }
            ApiError::conflict(
                "nhis_ar_adjustment_write_unconfirmed",
                "NHIS AR adjustment could not be confirmed. Review the saved ledger before trying again.",
            )
        })?;
        Ok(object(entry))
    }

    pub async fn list_remittance_imports(
        &self,
        ctx: &hms_access::RequestContext,
        query: BillingListQuery,
    ) -> Result<ListResponse<RemittanceImportListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::page_request(query)?;
        let rows = hms_db::billing::list_remittance_imports(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "remittance_list_failed",
                "Remittance imports could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.imported_at, item.id)
        }))
    }

    pub async fn list_remittance_lines(
        &self,
        ctx: &hms_access::RequestContext,
        import_id: Uuid,
        query: RemittanceLineListQuery,
    ) -> Result<ListResponse<RemittanceLineListItem>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_remittance_lines(
            self.pool(),
            self.facility_id(),
            import_id,
            cursor,
            page_size as i64 + 1,
            RemittanceLineFilters {
                match_status: query.match_status,
                search: query.search,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "remittance_line_list_failed",
                "Remittance lines could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn settlement_review(
        &self,
        ctx: &hms_access::RequestContext,
        batch_id: Uuid,
    ) -> Result<ObjectResponse<NhisBatchSettlementReview>, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        let review = nhis_settlement::review(self.pool(), self.facility_id(), batch_id)
            .await
            .map_err(|error| {
                settlement_error(
                    error,
                    true,
                    "nhis_settlement_review_failed",
                    "The NHIS batch review could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found("nhis_batch_not_found", "NHIS batch was not found.")
            })?;
        Ok(object(review))
    }

    pub async fn record_batch_submission(
        &self,
        ctx: &hms_access::RequestContext,
        batch_id: Uuid,
        payload: RecordNhisBatchSubmissionRequest,
    ) -> Result<ObjectResponse<NhisBatchSubmissionReceipt>, ApiError> {
        let actor = self.settlement_actor(ctx)?;
        let receipt = nhis_settlement::record_submission(
            self.pool(), actor, batch_id, payload, &ctx.request_id,
        )
        .await
        .map_err(|error| settlement_error(error, true, "nhis_submission_write_unconfirmed",
            "The submission record could not be confirmed. Check the original request before trying again."))?;
        Ok(object(receipt))
    }

    pub async fn own_batch_submission_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<NhisBatchSubmissionReceipt>, ApiError> {
        let actor = self.settlement_actor(ctx)?;
        let receipt = nhis_settlement::own_submission_receipt(self.pool(), actor, id)
            .await
            .map_err(|error| {
                settlement_error(
                    error,
                    true,
                    "nhis_submission_receipt_unavailable",
                    "The submission receipt could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found(
                    "nhis_submission_receipt_not_found",
                    "The original submission receipt was not found.",
                )
            })?;
        Ok(object(receipt))
    }

    pub async fn create_remittance_import(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateRemittanceImportRequest,
    ) -> Result<ObjectResponse<NhisRemittanceReceipt>, ApiError> {
        let actor = self.settlement_actor(ctx)?;
        let receipt = nhis_settlement::allocate_remittance(self.pool(), actor, payload, &ctx.request_id)
            .await
            .map_err(|error| settlement_error(error, false, "nhis_remittance_write_unconfirmed",
                "The remittance could not be confirmed. Check the original request before trying again."))?;
        Ok(object(receipt))
    }

    pub async fn own_remittance_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<NhisRemittanceReceipt>, ApiError> {
        let actor = self.settlement_actor(ctx)?;
        let receipt = nhis_settlement::own_remittance_receipt(self.pool(), actor, id)
            .await
            .map_err(|error| {
                settlement_error(
                    error,
                    false,
                    "nhis_remittance_receipt_unavailable",
                    "The remittance receipt could not be loaded.",
                )
            })?
            .ok_or_else(|| {
                ApiError::not_found(
                    "nhis_remittance_receipt_not_found",
                    "The original remittance receipt was not found.",
                )
            })?;
        Ok(object(receipt))
    }

    fn settlement_actor(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<hms_db::auth::assurance::BusinessFactorActor, ApiError> {
        common::require_nhis_access(ctx, self.facility_id())?;
        hms_access::require_high_risk_facility_permission(
            ctx,
            self.facility_id(),
            PermissionCode::NhisClaimManage,
            Utc::now(),
        )?;
        crate::services::auth_factor::privileged_actor(ctx)
    }
}

fn settlement_error(
    error: anyhow::Error,
    submission: bool,
    fallback_code: &'static str,
    fallback_message: &'static str,
) -> ApiError {
    use NhisSettlementConflict::*;
    if crate::services::auth_factor::is_authority_error(&error) {
        return crate::services::auth_factor::error(error);
    }
    let Some(conflict) = error.downcast_ref::<NhisSettlementConflict>() else {
        return ApiError::conflict(fallback_code, fallback_message);
    };
    let code = match (submission, conflict) {
        (_, BatchUnavailable) => {
            return ApiError::not_found("nhis_batch_not_found", "NHIS batch was not found.")
        }
        (true, InvalidInput) => {
            return ApiError::bad_request(
                "nhis_submission_invalid",
                "Review the export checksum and external submission reference.",
            )
        }
        (false, InvalidInput) => {
            return ApiError::bad_request(
                "nhis_remittance_allocations_invalid",
                "Review the current allocations, amounts and paid dates.",
            )
        }
        (true, BatchIneligible | ClaimIneligible) => "nhis_submission_batch_ineligible",
        (true, ReviewChanged) => "nhis_submission_review_changed",
        (true, RequestConflict) => "nhis_submission_request_conflict",
        (true, ReferenceUsed) => "nhis_submission_reference_used",
        (false, BatchIneligible) => "nhis_remittance_batch_ineligible",
        (false, ClaimIneligible) => "nhis_remittance_claim_ineligible",
        (false, ReviewChanged) => "nhis_remittance_review_changed",
        (false, RequestConflict) => "nhis_remittance_request_conflict",
        (false, ReferenceUsed) => "nhis_remittance_reference_used",
    };
    let message = match conflict {
        BatchIneligible => "The NHIS batch is not eligible for this action.",
        ClaimIneligible => "One or more selected claims are not eligible.",
        ReviewChanged => "The reviewed record changed. Load it again before continuing.",
        RequestConflict => "This request identifier cannot be used for these details.",
        ReferenceUsed => "This external reference has already been recorded.",
        _ => fallback_message,
    };
    ApiError::conflict(code, message)
}
