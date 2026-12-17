use chrono::Utc;
use hms_db::auth::assurance::{BusinessFactorActor, FactorError};
use hms_db::billing::payment_commands::{get_payment_command, PaymentCreateConflict};
use hms_db::billing::{
    InvoiceListFilters, NewInvoice, NewPayment, NewPaymentReversal, PaymentListFilters,
    PspPaymentIntentFilters, PspSettlementBatchFilters, PspSettlementLineFilters,
};
use hms_domain::billing::{
    AdmissionBillingBalance, AdmissionBillingQueueItem, PaymentCommandReceipt, PaymentCreateResult,
};
use hms_domain::billing::{
    BillingDischargeClearance, BillingListQuery, CreateInvoiceRequest, CreatePaymentRequest,
    FinalizeInvoiceRequest, InvoiceListItem, InvoiceListQuery, InvoicePrintDetail, PaymentListItem,
    PaymentListQuery, PaymentReversalLedgerEntry, PspPaymentIntentListItem,
    PspPaymentIntentListQuery, PspSettlementBatchListItem, PspSettlementBatchListQuery,
    PspSettlementLineListItem, PspSettlementLineListQuery, ReceiptListItem, ReversePaymentRequest,
};
use hms_domain::deployment::PermissionCode;
use uuid::Uuid;

use super::common;
use crate::error::ApiError;
use crate::response::{object, ListResponse, ObjectResponse};
use crate::state::AppState;

fn payment_authority_expired() -> ApiError {
    ApiError::forbidden(
        "payment_authorization_expired",
        "Current billing access is required. Sign in and review your access.",
    )
}

fn payment_authority_error(error: &anyhow::Error) -> Option<ApiError> {
    ApiError::disabled_service(error)
        .or_else(|| ApiError::network_publication(error))
        .or_else(|| error.is::<FactorError>().then(payment_authority_expired))
}

fn payment_actor(ctx: &hms_access::RequestContext) -> Result<BusinessFactorActor, ApiError> {
    if ctx.authorization_deadline.is_none() {
        return Err(payment_authority_expired());
    }
    // Reuse the exact identity/network snapshot. The repository retains it
    // with ordinary session authority, without requiring a privileged factor.
    let mut actor = crate::services::auth_factor::privileged_actor(ctx)?;
    if ctx.offsite == hms_access::OffsiteState::OffsiteFreshReauth {
        actor.identity.valid_until = actor.identity.valid_until.min(ctx.reauth.required_after);
    }
    Ok(actor)
}

fn payment_create_error(error: &anyhow::Error, keyed: bool) -> ApiError {
    if !keyed {
        return ApiError::conflict("payment_create_failed", "Payment could not be saved.");
    }
    if let Some(error) = payment_authority_error(error) {
        return error;
    }
    match error.downcast_ref::<PaymentCreateConflict>() {
        Some(PaymentCreateConflict::InvalidRequestId) => common::validation_error(
            "client_request_id",
            "Use a non-nil payment request identifier.",
        ),
        Some(reason) => ApiError::conflict(reason.code(), reason.message()),
        None => ApiError::conflict(
            "payment_create_unconfirmed",
            "Payment could not be confirmed. Review the saved payment before trying again.",
        ),
    }
}

#[derive(Clone)]
pub struct FinancialWorkflowService {
    state: AppState,
}

impl FinancialWorkflowService {
    pub(super) fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn admission_billing_queue(
        &self,
        ctx: &hms_access::RequestContext,
        query: BillingListQuery,
    ) -> Result<ListResponse<AdmissionBillingQueueItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, limit) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let cursor = cursor.map(|value| (value.occurred_at, value.id));
        let rows = hms_db::billing::admission_balances::queue(
            self.pool(),
            self.facility_id(),
            cursor,
            limit as i64 + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "admission_billing_unavailable",
                "Discharge billing could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, limit, |row| {
            common::encode_cursor(row.requested_at, row.discharge_case_id)
        }))
    }

    pub async fn admission_billing_balance(
        &self,
        ctx: &hms_access::RequestContext,
        discharge: Uuid,
    ) -> Result<ObjectResponse<AdmissionBillingBalance>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let missing = || ApiError::not_found("discharge_not_found", "The discharge was not found.");
        let unavailable = |_| {
            ApiError::conflict(
                "admission_billing_unavailable",
                "Discharge billing could not be loaded.",
            )
        };
        let target =
            hms_db::billing::admission_balances::target(self.pool(), self.facility_id(), discharge)
                .await
                .map_err(unavailable)?
                .ok_or_else(missing)?;
        common::load_patient_for_access(&self.state, ctx, target.patient_id).await?;
        let balance = hms_db::billing::admission_balances::balances(
            self.pool(),
            self.facility_id(),
            discharge,
            target,
        )
        .await
        .map_err(unavailable)?
        .ok_or_else(missing)?;
        Ok(object(balance))
    }

    pub async fn list_invoices(
        &self,
        ctx: &hms_access::RequestContext,
        query: InvoiceListQuery,
    ) -> Result<ListResponse<InvoiceListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        if let Some(patient_id) = query.patient_id {
            let _patient = common::load_patient_for_access(&self.state, ctx, patient_id).await?;
        }
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_invoices(
            self.pool(),
            self.facility_id(),
            InvoiceListFilters {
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
        .map_err(|_| ApiError::conflict("invoice_list_failed", "Invoices could not be loaded."))?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.issued_at, item.id)
        }))
    }

    pub async fn get_invoice(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<InvoiceListItem>, ApiError> {
        let (invoice, _) = self.load_invoice_for_view(ctx, id).await?;
        Ok(object(invoice))
    }

    pub async fn invoice_print_detail(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<InvoicePrintDetail>, ApiError> {
        const MAX_PRINT_LINES: i64 = 100;

        let (invoice, patient) = self.load_invoice_for_view(ctx, id).await?;
        let lines = hms_db::billing::list_invoice_print_lines(
            self.pool(),
            self.facility_id(),
            invoice.id,
            MAX_PRINT_LINES + 1,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "invoice_print_load_failed",
                "Invoice lines could not be loaded.",
            )
        })?;
        if lines.len() > MAX_PRINT_LINES as usize {
            return Err(ApiError::conflict(
                "invoice_print_limit",
                "The invoice has too many lines to print from this view.",
            ));
        }
        Ok(object(InvoicePrintDetail {
            id: invoice.id,
            patient_code: invoice.patient_code,
            patient_display_name: patient.display_name(),
            invoice_number: invoice.invoice_number,
            status: invoice.status,
            gross_amount_minor: invoice.gross_amount_minor,
            paid_amount_minor: invoice.paid_amount_minor,
            balance_minor: invoice.balance_minor,
            currency: invoice.currency,
            issued_at: invoice.issued_at,
            lines,
        }))
    }

    async fn load_invoice_for_view(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<(InvoiceListItem, hms_domain::patients::PatientRecord), ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let invoice = hms_db::billing::get_invoice(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| ApiError::conflict("invoice_load_failed", "Invoice could not be loaded."))?
            .ok_or_else(|| ApiError::not_found("invoice_not_found", "Invoice was not found."))?;
        let patient = common::load_patient_for_access(&self.state, ctx, invoice.patient_id).await?;
        Ok((invoice, patient))
    }

    pub async fn create_invoice(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreateInvoiceRequest,
    ) -> Result<ObjectResponse<InvoiceListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_positive(payload.quantity, "quantity")?;
        let _patient =
            common::load_patient_for_access(&self.state, ctx, payload.patient_id).await?;
        let is_auto_generated = payload.is_auto_generated.unwrap_or(false);
        let source_context = common::validate_billing_source(
            &self.state,
            payload.patient_id,
            payload.source_type,
            payload.source_id,
            is_auto_generated,
        )
        .await?;
        let care_context = common::validate_billing_care_context(
            &self.state,
            payload.patient_id,
            payload.encounter_id,
            payload.visit_id,
            payload.admission_case_id,
        )
        .await?;
        let care_context = common::merge_billing_care_context(care_context, source_context)?;
        let id = Uuid::new_v4();
        let invoice = hms_db::billing::create_invoice(
            self.pool(),
            NewInvoice {
                id,
                facility_id: self.facility_id(),
                patient_id: payload.patient_id,
                encounter_id: care_context.encounter_id,
                visit_id: care_context.visit_id,
                admission_case_id: care_context.admission_case_id,
                service_price_id: payload.service_price_id,
                quantity: payload.quantity,
                invoice_number: format!("INV-{}", &id.simple().to_string()[..10].to_uppercase()),
                source_type: payload.source_type,
                source_id: payload.source_id,
                is_auto_generated,
                actor_user_id: ctx.user_id,
            },
        )
        .await
        .map_err(|error| {
            use hms_db::billing::price_versions::PriceVersionError;
            if let Some(denied) = ApiError::disabled_service(&error) {
                return denied;
            }
            if matches!(
                error.downcast_ref::<PriceVersionError>(),
                Some(PriceVersionError::QuoteChanged)
            ) {
                ApiError::conflict(
                    "invoice_service_price_changed",
                    "Select the current service price and review the invoice.",
                )
            } else {
                ApiError::conflict("invoice_create_failed", "Invoice could not be saved.")
            }
        })?;
        Ok(object(invoice))
    }

    pub async fn list_payments(
        &self,
        ctx: &hms_access::RequestContext,
        query: PaymentListQuery,
    ) -> Result<ListResponse<PaymentListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        if let Some(patient_id) = query.patient_id {
            let _patient = common::load_patient_for_access(&self.state, ctx, patient_id).await?;
        }
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_payments(
            self.pool(),
            self.facility_id(),
            PaymentListFilters {
                patient_id: query.patient_id,
                search: query.search,
                status: query.status,
                payment_method: query.payment_method,
                date_from: query.date_from,
                date_to: query.date_to,
            },
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| ApiError::conflict("payment_list_failed", "Payments could not be loaded."))?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.paid_at, item.id)
        }))
    }

    pub async fn list_payment_intents(
        &self,
        ctx: &hms_access::RequestContext,
        query: PspPaymentIntentListQuery,
    ) -> Result<ListResponse<PspPaymentIntentListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_psp_payment_intents(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            PspPaymentIntentFilters {
                status: query.status,
                search: query.search,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "payment_intent_list_failed",
                "Payment intents could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_settlement_batches(
        &self,
        ctx: &hms_access::RequestContext,
        query: PspSettlementBatchListQuery,
    ) -> Result<ListResponse<PspSettlementBatchListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_psp_settlement_batches(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
            PspSettlementBatchFilters {
                status: query.status,
                search: query.search,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "settlement_batch_list_failed",
                "Settlement batches could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn list_settlement_lines(
        &self,
        ctx: &hms_access::RequestContext,
        batch_id: Uuid,
        query: PspSettlementLineListQuery,
    ) -> Result<ListResponse<PspSettlementLineListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::decode_page(query.cursor.as_deref(), query.limit)?;
        let rows = hms_db::billing::list_psp_settlement_lines(
            self.pool(),
            self.facility_id(),
            batch_id,
            cursor,
            page_size as i64 + 1,
            PspSettlementLineFilters {
                match_status: query.match_status,
                search: query.search,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "settlement_line_list_failed",
                "Settlement lines could not be loaded.",
            )
        })?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.created_at, item.id)
        }))
    }

    pub async fn create_payment(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreatePaymentRequest,
    ) -> Result<ObjectResponse<PaymentCreateResult>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_positive(payload.amount_minor, "amount_minor")?;
        common::require_invoice_patient_access(&self.state, ctx, payload.invoice_id).await?;
        let id = Uuid::new_v4();
        let payment = NewPayment {
            id,
            facility_id: self.facility_id(),
            invoice_id: payload.invoice_id,
            receipt_id: Uuid::new_v4(),
            receipt_number: format!("RCT-{}", &id.simple().to_string()[..10].to_uppercase()),
            amount_minor: payload.amount_minor,
            method: payload.method,
            cash_session_id: payload.cash_session_id,
            actor_user_id: ctx.user_id,
        };
        let result = if let Some(request_id) = payload.client_request_id {
            hms_db::billing::create_payment_authorized(
                self.pool(),
                payment,
                request_id,
                payment_actor(ctx)?,
            )
            .await
            .map_err(|error| payment_create_error(&error, true))?
        } else {
            let payment = hms_db::billing::create_payment(self.pool(), payment)
                .await
                .map_err(|error| payment_create_error(&error, false))?;
            PaymentCreateResult {
                payment,
                command_receipt: None,
            }
        };
        Ok(object(result))
    }

    pub async fn get_invoice_payment_request(
        &self,
        ctx: &hms_access::RequestContext,
        invoice_id: Uuid,
        client_request_id: Uuid,
    ) -> Result<ObjectResponse<PaymentCommandReceipt>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        common::require_invoice_patient_access(&self.state, ctx, invoice_id).await?;
        let receipt = get_payment_command(
            self.pool(),
            payment_actor(ctx)?,
            invoice_id,
            client_request_id,
        )
        .await
        .map_err(|error| {
            if let Some(error) = payment_authority_error(&error) {
                return error;
            }
            if error.downcast_ref::<PaymentCreateConflict>()
                == Some(&PaymentCreateConflict::InvoiceUnavailable)
            {
                return ApiError::not_found("invoice_not_found", "Invoice was not found.");
            }
            ApiError::conflict(
                "payment_command_read_failed",
                "The saved payment could not be loaded.",
            )
        })?
        .ok_or_else(|| {
            ApiError::not_found(
                "payment_command_not_found",
                "The saved payment was not found.",
            )
        })?;
        Ok(object(receipt))
    }

    pub async fn finalize_invoice(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: FinalizeInvoiceRequest,
    ) -> Result<ObjectResponse<InvoiceListItem>, ApiError> {
        common::require_billing_high_risk_access(ctx, self.facility_id())?;
        let _reason = common::normalize_text(payload.approval.reason, "reason")?;
        common::require_invoice_patient_access(&self.state, ctx, id).await?;
        let invoice = hms_db::billing::finalize_invoice_authorized(
            self.pool(),
            self.facility_id(),
            id,
            ctx.user_id,
            payload.approval.supervisor_user_id,
            Utc::now(),
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if let Some(reason) = error.downcast_ref::<hms_db::billing::BillingApproverError>() {
                return ApiError::forbidden(reason.code(), reason.message());
            }
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            ApiError::conflict(
                "invoice_finalization_write_unconfirmed",
                "Invoice finalization could not be confirmed. Review the saved invoice before trying again.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("invoice_not_found", "Invoice was not found."))?;
        Ok(object(invoice))
    }

    pub async fn reverse_payment(
        &self,
        ctx: &hms_access::RequestContext,
        payment_id: Uuid,
        payload: ReversePaymentRequest,
    ) -> Result<ObjectResponse<PaymentReversalLedgerEntry>, ApiError> {
        common::require_billing_high_risk_access(ctx, self.facility_id())?;
        common::require_positive(payload.amount_minor, "amount_minor")?;
        let reason = common::normalize_text(payload.approval.reason, "reason")?;
        let invoice_id =
            hms_db::billing::payment_invoice_id(self.pool(), self.facility_id(), payment_id)
                .await
                .map_err(|_| {
                    ApiError::conflict("payment_load_failed", "Payment could not be loaded.")
                })?
                .ok_or_else(|| {
                    ApiError::not_found("payment_not_found", "Payment was not found.")
                })?;
        common::require_invoice_patient_access(&self.state, ctx, invoice_id).await?;
        let reversal = hms_db::billing::record_payment_reversal_authorized(
            self.pool(),
            NewPaymentReversal {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                payment_id,
                reversal_kind: payload.reversal_kind,
                amount_minor: payload.amount_minor,
                reason,
                approved_by_user_id: payload.approval.supervisor_user_id,
                recorded_by_user_id: ctx.user_id,
                reauthorized_at: Utc::now(),
                request_id: Some(ctx.request_id.clone()),
            },
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if let Some(reason) = error.downcast_ref::<hms_db::billing::BillingApproverError>() {
                return ApiError::forbidden(reason.code(), reason.message());
            }
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            if error.is::<hms_db::billing::FinancialWriteConflict>() {
                return ApiError::conflict(
                    "payment_reversal_failed",
                    "Payment reversal could not be recorded.",
                );
            }
            ApiError::conflict(
                "payment_reversal_write_unconfirmed",
                "Payment reversal could not be confirmed. Review the payment ledger before trying again.",
            )
        })?;
        Ok(object(reversal))
    }

    pub async fn record_discharge_clearance(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
    ) -> Result<ObjectResponse<BillingDischargeClearance>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingManage)?;
        let _patient = common::load_patient_for_access(&self.state, ctx, patient_id).await?;
        let clearance = hms_db::billing::record_discharge_billing_clearance(
            self.pool(),
            self.facility_id(),
            patient_id,
            ctx.user_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "billing_discharge_clearance_failed",
                "Billing clearance could not be recorded.",
            )
        })?;
        Ok(object(clearance))
    }

    pub async fn list_receipts(
        &self,
        ctx: &hms_access::RequestContext,
        query: BillingListQuery,
    ) -> Result<ListResponse<ReceiptListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let (cursor, page_size) = common::page_request(query)?;
        let rows = hms_db::billing::list_receipts(
            self.pool(),
            self.facility_id(),
            cursor,
            page_size as i64 + 1,
        )
        .await
        .map_err(|_| ApiError::conflict("receipt_list_failed", "Receipts could not be loaded."))?;
        Ok(common::page_response(rows, page_size, |item| {
            common::encode_cursor(item.issued_at, item.id)
        }))
    }

    pub async fn get_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<ReceiptListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let receipt = hms_db::billing::get_receipt(self.pool(), self.facility_id(), id)
            .await
            .map_err(|_| ApiError::conflict("receipt_load_failed", "Receipt could not be loaded."))?
            .ok_or_else(|| ApiError::not_found("receipt_not_found", "Receipt was not found."))?;
        common::require_invoice_patient_access(&self.state, ctx, receipt.invoice_id).await?;

        Ok(object(receipt))
    }

    pub async fn get_receipt_by_number(
        &self,
        ctx: &hms_access::RequestContext,
        receipt_number: String,
    ) -> Result<ObjectResponse<ReceiptListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let receipt = hms_db::billing::get_receipt_by_number(
            self.pool(),
            self.facility_id(),
            &receipt_number,
        )
        .await
        .map_err(|_| ApiError::conflict("receipt_load_failed", "Receipt could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("receipt_not_found", "Receipt was not found."))?;
        common::require_invoice_patient_access(&self.state, ctx, receipt.invoice_id).await?;

        Ok(object(receipt))
    }

    pub async fn get_receipt_by_payment(
        &self,
        ctx: &hms_access::RequestContext,
        payment_id: Uuid,
    ) -> Result<ObjectResponse<ReceiptListItem>, ApiError> {
        common::require_billing_access(ctx, self.facility_id(), PermissionCode::BillingView)?;
        let receipt =
            hms_db::billing::get_receipt_by_payment(self.pool(), self.facility_id(), payment_id)
                .await
                .map_err(|_| {
                    ApiError::conflict("receipt_load_failed", "Receipt could not be loaded.")
                })?
                .ok_or_else(|| {
                    ApiError::not_found("receipt_not_found", "Receipt was not found.")
                })?;
        common::require_invoice_patient_access(&self.state, ctx, receipt.invoice_id).await?;

        Ok(object(receipt))
    }
}
