pub mod catalog_metadata;

use axum::extract::{rejection::JsonRejection, Path, Query, State};
use axum::http::header::{HeaderName, CACHE_CONTROL};
use axum::Json;
use hms_domain::billing::insurance_admin::{
    InsuranceChangeReceipt, InsuranceRecord, InsuranceRecordKind, RecordInsuranceChangeRequest,
};
use hms_domain::billing::{
    BillingDashboardSummary, BillingDischargeClearance, BillingListGetQuery, BillingRuleListItem,
    BillingRuleListQuery, CashDrawerListItem, CashSessionListItem, CashSessionListQuery,
    ClaimListGetQuery, ClaimListItem, ClaimListQuery, CloseCashSessionRequest, CreateClaimRequest,
    CreateInvoiceRequest, CreateNhisBatchRequest, CreateNhisServiceMappingRequest,
    CreatePaymentRequest, CreateRemittanceImportRequest, FinalizeInvoiceRequest,
    InsurancePlanListItem, InsurancePlanListQuery, InsuranceProviderListItem,
    InsuranceProviderListQuery, InvoiceListGetQuery, InvoiceListItem, InvoiceListQuery,
    InvoicePrintDetail, NhisArAdjustmentEntry, NhisBatchExport, NhisBatchListItem,
    NhisBatchSettlementReview, NhisBatchSubmissionReceipt, NhisClaimArState, NhisExportJobListItem,
    NhisExportJobListQuery, NhisRemittanceReceipt, NhisServiceMappingListItem,
    NhisServiceMappingListQuery, OpenCashSessionRequest, PatientInsuranceListGetQuery,
    PatientInsuranceListItem, PatientInsuranceListQuery, PaymentListGetQuery, PaymentListItem,
    PaymentListQuery, PaymentReversalLedgerEntry, PspPaymentIntentListGetQuery,
    PspPaymentIntentListItem, PspPaymentIntentListQuery, PspSettlementBatchListGetQuery,
    PspSettlementBatchListItem, PspSettlementBatchListQuery, PspSettlementLineListGetQuery,
    PspSettlementLineListItem, PspSettlementLineListQuery, ReceiptListItem,
    RecordNhisArAdjustmentRequest, RecordNhisBatchSubmissionRequest, RemittanceImportListItem,
    RemittanceLineListGetQuery, RemittanceLineListItem, RemittanceLineListQuery,
    ReversePaymentRequest, ServiceCatalogItem, ServiceCatalogQuery, ServicePriceListItem,
};
use hms_domain::billing::{
    CashMovement, CashMovementListQuery, CashMovementReceipt, CashSessionReviewDetail,
    CashSessionReviewQuery, RecordCashMovementRequest, RecordCashSessionReviewRequest,
};
use hms_domain::billing::{PaymentCommandReceipt, PaymentCreateResult};
use hms_domain::billing::{
    PublishServicePriceVersionRequest, ServicePriceBaseline, ServicePriceVersion,
    ServicePriceVersionReceipt,
};
use hms_domain::care::CursorListQuery;
use uuid::Uuid;

use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::RequestContext;
use crate::response::{ListResponse, ObjectResponse};
use crate::state::AppState;

#[utoipa::path(get, path = "/api/v2/billing/service-catalog", operation_id = "getBillingServiceCatalog", tag = "billing", security(("bearerAuth" = [])), params(ServiceCatalogQuery), responses((status = 200, body = ListResponse<ServiceCatalogItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_service_catalog(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<ServiceCatalogQuery>,
) -> Result<Json<ListResponse<ServiceCatalogItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .list_service_catalog(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/service-catalog/{id}/price-baseline", operation_id = "getBillingServicePriceBaseline", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path)), responses((status = 200, body = ObjectResponse<ServicePriceBaseline>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_service_price_baseline(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ServicePriceBaseline>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .service_price_baseline(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/service-catalog/{id}/price-versions", operation_id = "getBillingServicePriceVersions", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path), CursorListQuery), responses((status = 200, body = ListResponse<ServicePriceVersion>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn get_service_price_versions(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Query(query): Query<CursorListQuery>,
) -> Result<Json<ListResponse<ServicePriceVersion>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .service_price_history(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/service-catalog/{id}/price-versions", operation_id = "postBillingServicePriceVersion", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path)), request_body = PublishServicePriceVersionRequest, responses((status = 200, body = ObjectResponse<ServicePriceVersionReceipt>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn publish_service_price_version(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(request): Json<PublishServicePriceVersionRequest>,
) -> Result<Json<ObjectResponse<ServicePriceVersionReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .publish_service_price(&user, id, request)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/service-catalog/{id}/price-versions/receipts/{request_id}", operation_id = "getBillingServicePriceReceipt", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path), ("request_id" = Uuid, Path)), responses((status = 200, body = ObjectResponse<ServicePriceVersionReceipt>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_service_price_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path((id, request_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<ObjectResponse<ServicePriceVersionReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .service_price_receipt(&user, id, request_id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/service-prices", operation_id = "getBillingServicePrices", tag = "billing", security(("bearerAuth" = [])), responses((status = 200, body = ListResponse<ServicePriceListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_service_prices(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ListResponse<ServicePriceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .list_service_prices(&user)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/rules", operation_id = "getBillingRules", tag = "billing", security(("bearerAuth" = [])), params(BillingRuleListQuery), responses((status = 200, body = ListResponse<BillingRuleListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_billing_rules(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<BillingRuleListQuery>,
) -> Result<Json<ListResponse<BillingRuleListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .list_billing_rules(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/rules/{id}", operation_id = "getBillingRuleById", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Billing rule ID")), responses((status = 200, body = ObjectResponse<BillingRuleListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_billing_rule(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<BillingRuleListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .catalog()
            .get_billing_rule(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/insurance-providers", operation_id = "getBillingInsuranceProviders", tag = "billing", security(("bearerAuth" = [])), params(InsuranceProviderListQuery), responses((status = 200, body = ListResponse<InsuranceProviderListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_insurance_providers(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<InsuranceProviderListQuery>,
) -> Result<Json<ListResponse<InsuranceProviderListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .list_providers(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/insurance-plans", operation_id = "getBillingInsurancePlans", tag = "billing", security(("bearerAuth" = [])), params(InsurancePlanListQuery), responses((status = 200, body = ListResponse<InsurancePlanListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_insurance_plans(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<InsurancePlanListQuery>,
) -> Result<Json<ListResponse<InsurancePlanListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .list_plans(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/patient-insurances", operation_id = "getBillingPatientInsurances", tag = "billing", security(("bearerAuth" = [])), params(PatientInsuranceListGetQuery), responses((status = 200, body = ListResponse<PatientInsuranceListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_patient_insurances(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<PatientInsuranceListGetQuery>,
) -> Result<Json<ListResponse<PatientInsuranceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .list_patient_insurances(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/patient-insurances/search", operation_id = "postBillingPatientInsurancesSearch", tag = "billing", security(("bearerAuth" = [])), request_body = PatientInsuranceListQuery, responses((status = 200, body = ListResponse<PatientInsuranceListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_patient_insurances(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<PatientInsuranceListQuery>,
) -> Result<Json<ListResponse<PatientInsuranceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .list_patient_insurances(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/insurance-administration/{kind}/{id}", operation_id = "getBillingInsuranceRecord", tag = "billing", security(("bearerAuth" = [])), params(("kind" = InsuranceRecordKind, Path, description = "Insurance record kind"), ("id" = Uuid, Path, description = "Insurance record id")), responses((status = 200, body = ObjectResponse<InsuranceRecord>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_insurance_record(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path((kind, id)): Path<(InsuranceRecordKind, Uuid)>,
) -> Result<Json<ObjectResponse<InsuranceRecord>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .record_detail(&user, kind, id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/insurance-administration/changes", operation_id = "postBillingInsuranceChange", tag = "billing", security(("bearerAuth" = [])), request_body = RecordInsuranceChangeRequest, responses((status = 200, body = ObjectResponse<InsuranceChangeReceipt>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn record_insurance_change(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(request): Json<RecordInsuranceChangeRequest>,
) -> Result<Json<ObjectResponse<InsuranceChangeReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .record_change(&user, request)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/insurance-administration/changes/{request_id}", operation_id = "getBillingInsuranceChangeReceipt", tag = "billing", security(("bearerAuth" = [])), params(("request_id" = Uuid, Path, description = "Original request id")), responses((status = 200, body = ObjectResponse<InsuranceChangeReceipt>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_insurance_change_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<InsuranceChangeReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .insurance()
            .own_change_receipt(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/dashboard-summary", operation_id = "getBillingDashboardSummary", tag = "billing", security(("bearerAuth" = [])), responses((status = 200, body = ObjectResponse<BillingDashboardSummary>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn dashboard_summary(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ObjectResponse<BillingDashboardSummary>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .overview()
            .dashboard_summary(&user)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/invoices", operation_id = "getBillingInvoices", tag = "billing", security(("bearerAuth" = [])), params(InvoiceListGetQuery), responses((status = 200, body = ListResponse<InvoiceListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_invoices(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<InvoiceListGetQuery>,
) -> Result<Json<ListResponse<InvoiceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_invoices(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/invoices/search", operation_id = "postBillingInvoicesSearch", tag = "billing", security(("bearerAuth" = [])), request_body = InvoiceListQuery, responses((status = 200, body = ListResponse<InvoiceListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_invoices(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<InvoiceListQuery>,
) -> Result<Json<ListResponse<InvoiceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_invoices(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/invoices/{id}", operation_id = "getBillingInvoiceById", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Invoice id")), responses((status = 200, body = ObjectResponse<InvoiceListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_invoice(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<InvoiceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .get_invoice(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/invoices/{id}/print-detail", operation_id = "getBillingInvoicePrintDetail", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Invoice id")), responses((status = 200, body = ObjectResponse<InvoicePrintDetail>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_invoice_print_detail(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<
    (
        [(HeaderName, &'static str); 1],
        Json<ObjectResponse<InvoicePrintDetail>>,
    ),
    ApiError,
> {
    let detail = state
        .billing_services()
        .financial_workflow()
        .invoice_print_detail(&user, id)
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(detail)))
}

#[utoipa::path(post, path = "/api/v2/billing/invoices", operation_id = "postBillingInvoices", tag = "billing", security(("bearerAuth" = [])), request_body = CreateInvoiceRequest, responses((status = 200, body = ObjectResponse<InvoiceListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn create_invoice(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateInvoiceRequest>,
) -> Result<Json<ObjectResponse<InvoiceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .create_invoice(&user, payload)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/invoices/{id}/finalize", operation_id = "postBillingInvoiceFinalize", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Invoice id")), request_body = FinalizeInvoiceRequest, responses((status = 200, body = ObjectResponse<InvoiceListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn finalize_invoice(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<FinalizeInvoiceRequest>,
) -> Result<Json<ObjectResponse<InvoiceListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .finalize_invoice(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/payments", operation_id = "getBillingPayments", tag = "billing", security(("bearerAuth" = [])), params(PaymentListGetQuery), responses((status = 200, body = ListResponse<PaymentListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_payments(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<PaymentListGetQuery>,
) -> Result<Json<ListResponse<PaymentListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_payments(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/payments/search", operation_id = "postBillingPaymentsSearch", tag = "billing", security(("bearerAuth" = [])), request_body = PaymentListQuery, responses((status = 200, body = ListResponse<PaymentListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_payments(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<PaymentListQuery>,
) -> Result<Json<ListResponse<PaymentListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_payments(&user, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/payments", operation_id = "postBillingPayments", tag = "billing", security(("bearerAuth" = [])), request_body = CreatePaymentRequest, responses((status = 200, body = ObjectResponse<PaymentCreateResult>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn create_payment(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreatePaymentRequest>,
) -> Result<Json<ObjectResponse<PaymentCreateResult>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .create_payment(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/invoices/{id}/payment-requests/{client_request_id}", operation_id = "getInvoicePaymentRequest", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path), ("client_request_id" = Uuid, Path)), responses((status = 200, body = ObjectResponse<PaymentCommandReceipt>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_invoice_payment_request(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path((invoice_id, client_request_id)): Path<(Uuid, Uuid)>,
) -> (
    [(HeaderName, &'static str); 1],
    Result<Json<ObjectResponse<PaymentCommandReceipt>>, ApiError>,
) {
    let result = state
        .billing_services()
        .financial_workflow()
        .get_invoice_payment_request(&user, invoice_id, client_request_id)
        .await
        .map(Json);
    ([(CACHE_CONTROL, "no-store")], result)
}

#[utoipa::path(get, path = "/api/v2/billing/payment-intents", operation_id = "getBillingPaymentIntents", tag = "billing", security(("bearerAuth" = [])), params(PspPaymentIntentListGetQuery), responses((status = 200, body = ListResponse<PspPaymentIntentListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_payment_intents(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<PspPaymentIntentListGetQuery>,
) -> Result<Json<ListResponse<PspPaymentIntentListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_payment_intents(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/payment-intents/search", operation_id = "postBillingPaymentIntentsSearch", tag = "billing", security(("bearerAuth" = [])), request_body = PspPaymentIntentListQuery, responses((status = 200, body = ListResponse<PspPaymentIntentListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_payment_intents(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<PspPaymentIntentListQuery>,
) -> Result<Json<ListResponse<PspPaymentIntentListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_payment_intents(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/settlements", operation_id = "getBillingSettlements", tag = "billing", security(("bearerAuth" = [])), params(PspSettlementBatchListGetQuery), responses((status = 200, body = ListResponse<PspSettlementBatchListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_settlement_batches(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<PspSettlementBatchListGetQuery>,
) -> Result<Json<ListResponse<PspSettlementBatchListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_settlement_batches(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/settlements/search", operation_id = "postBillingSettlementsSearch", tag = "billing", security(("bearerAuth" = [])), request_body = PspSettlementBatchListQuery, responses((status = 200, body = ListResponse<PspSettlementBatchListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_settlement_batches(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<PspSettlementBatchListQuery>,
) -> Result<Json<ListResponse<PspSettlementBatchListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_settlement_batches(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/settlements/{id}/lines", operation_id = "getBillingSettlementLines", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Settlement batch id"), PspSettlementLineListGetQuery), responses((status = 200, body = ListResponse<PspSettlementLineListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_settlement_lines(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Query(query): Query<PspSettlementLineListGetQuery>,
) -> Result<Json<ListResponse<PspSettlementLineListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_settlement_lines(&user, id, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/settlements/{id}/lines/search", operation_id = "postBillingSettlementLinesSearch", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Settlement batch id")), request_body = PspSettlementLineListQuery, responses((status = 200, body = ListResponse<PspSettlementLineListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_settlement_lines(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(query): Json<PspSettlementLineListQuery>,
) -> Result<Json<ListResponse<PspSettlementLineListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_settlement_lines(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/payments/{id}/reverse", operation_id = "postBillingPaymentReverse", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Payment id")), request_body = ReversePaymentRequest, responses((status = 200, body = ObjectResponse<PaymentReversalLedgerEntry>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn reverse_payment(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReversePaymentRequest>,
) -> Result<Json<ObjectResponse<PaymentReversalLedgerEntry>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .reverse_payment(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/discharge-balances", operation_id = "getAdmissionBillingQueue", tag = "billing", security(("bearerAuth" = [])), params(BillingListGetQuery), responses((status = 200, body = ListResponse<hms_domain::billing::AdmissionBillingQueueItem>), (status = 403, body = ApiErrorResponse)))]
pub async fn get_admission_billing_queue(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<BillingListGetQuery>,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let result = state
        .billing_services()
        .financial_workflow()
        .admission_billing_queue(&user, query.into())
        .await?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(result),
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/discharge-balances/{id}", operation_id = "getAdmissionBillingBalance", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path)), responses((status = 200, body = ObjectResponse<hms_domain::billing::AdmissionBillingBalance>), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_admission_billing_balance(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let result = state
        .billing_services()
        .financial_workflow()
        .admission_billing_balance(&user, id)
        .await?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(result),
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/discharge-clearances/{patient_id}", operation_id = "postBillingDischargeClearance", tag = "billing", security(("bearerAuth" = [])), params(("patient_id" = Uuid, Path, description = "Patient id")), responses((status = 200, body = ObjectResponse<BillingDischargeClearance>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn record_discharge_clearance(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(patient_id): Path<Uuid>,
) -> Result<Json<ObjectResponse<BillingDischargeClearance>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .record_discharge_clearance(&user, patient_id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/receipts", operation_id = "getBillingReceipts", tag = "billing", security(("bearerAuth" = [])), params(BillingListGetQuery), responses((status = 200, body = ListResponse<ReceiptListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_receipts(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<BillingListGetQuery>,
) -> Result<Json<ListResponse<ReceiptListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .list_receipts(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/receipts/{id}", operation_id = "getBillingReceiptById", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Receipt id")), responses((status = 200, body = ObjectResponse<ReceiptListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ReceiptListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .get_receipt(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/receipts/by-number/{receipt_number}", operation_id = "getBillingReceiptByNumber", tag = "billing", security(("bearerAuth" = [])), params(("receipt_number" = String, Path, description = "Receipt number")), responses((status = 200, body = ObjectResponse<ReceiptListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_receipt_by_number(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(receipt_number): Path<String>,
) -> Result<Json<ObjectResponse<ReceiptListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .get_receipt_by_number(&user, receipt_number)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/payments/{id}/receipt", operation_id = "getBillingReceiptByPaymentId", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Payment id")), responses((status = 200, body = ObjectResponse<ReceiptListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_receipt_by_payment(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ReceiptListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .financial_workflow()
            .get_receipt_by_payment(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/cash-drawers", operation_id = "getCashDrawers", tag = "billing", security(("bearerAuth" = [])), responses((status = 200, body = ListResponse<CashDrawerListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_cash_drawers(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ListResponse<CashDrawerListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .list_cash_drawers(&user)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/cash-sessions", operation_id = "getCashSessions", tag = "billing", security(("bearerAuth" = [])), params(CashSessionListQuery), responses((status = 200, body = ListResponse<CashSessionListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_cash_sessions(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<CashSessionListQuery>,
) -> Result<Json<ListResponse<CashSessionListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .list_cash_sessions(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/cash-sessions/{id}", operation_id = "getCashSessionById", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id")), responses((status = 200, body = ObjectResponse<CashSessionListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_cash_session(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<CashSessionListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .get_cash_session(&user, id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/cash-sessions", operation_id = "postCashSessions", tag = "billing", security(("bearerAuth" = [])), request_body = OpenCashSessionRequest, responses((status = 200, body = ObjectResponse<CashSessionListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn open_cash_session(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<OpenCashSessionRequest>,
) -> Result<Json<ObjectResponse<CashSessionListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .open_cash_session(&user, payload)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/cash-sessions/{id}/close", operation_id = "postCashSessionClose", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id")), request_body = CloseCashSessionRequest, responses((status = 200, body = ObjectResponse<CashSessionListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn close_cash_session(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<CloseCashSessionRequest>,
) -> Result<Json<ObjectResponse<CashSessionListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .close_cash_session(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/cash-sessions/{id}/review", operation_id = "getCashSessionReview", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id"), CashSessionReviewQuery), responses((status = 200, body = ObjectResponse<CashSessionReviewDetail>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_cash_session_review(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Query(query): Query<CashSessionReviewQuery>,
) -> Result<Json<ObjectResponse<CashSessionReviewDetail>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .get_cash_session_review(&user, id, query.request_id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/cash-sessions/{id}/review", operation_id = "postCashSessionReview", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id")), request_body = RecordCashSessionReviewRequest, responses((status = 200, body = ObjectResponse<CashSessionReviewDetail>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn record_cash_session_review(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(request): Json<RecordCashSessionReviewRequest>,
) -> Result<Json<ObjectResponse<CashSessionReviewDetail>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .record_cash_session_review(&user, id, request)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/claims", operation_id = "getNhisClaims", tag = "nhis", security(("bearerAuth" = [])), params(ClaimListGetQuery), responses((status = 200, body = ListResponse<ClaimListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_claims(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<ClaimListGetQuery>,
) -> Result<Json<ListResponse<ClaimListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_claims(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/claims/search", operation_id = "postNhisClaimsSearch", tag = "nhis", security(("bearerAuth" = [])), request_body = ClaimListQuery, responses((status = 200, body = ListResponse<ClaimListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_claims(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(query): Json<ClaimListQuery>,
) -> Result<Json<ListResponse<ClaimListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_claims(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/claims/{id}", operation_id = "getNhisClaimById", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "NHIS claim id")), responses((status = 200, body = ObjectResponse<ClaimListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_claim(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ClaimListItem>>, ApiError> {
    Ok(Json(
        state.billing_services().nhis().get_claim(&user, id).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/claims", operation_id = "postNhisClaims", tag = "nhis", security(("bearerAuth" = [])), request_body = CreateClaimRequest, responses((status = 200, body = ObjectResponse<ClaimListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn create_claim(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateClaimRequest>,
) -> Result<Json<ObjectResponse<ClaimListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .create_claim(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/service-mappings", operation_id = "getNhisServiceMappings", tag = "nhis", security(("bearerAuth" = [])), params(NhisServiceMappingListQuery), responses((status = 200, body = ListResponse<NhisServiceMappingListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_nhis_service_mappings(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<NhisServiceMappingListQuery>,
) -> Result<Json<ListResponse<NhisServiceMappingListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_service_mappings(&user, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/service-mappings", operation_id = "postNhisServiceMappings", tag = "nhis", security(("bearerAuth" = [])), request_body = CreateNhisServiceMappingRequest, responses((status = 200, body = ObjectResponse<NhisServiceMappingListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn create_nhis_service_mapping(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateNhisServiceMappingRequest>,
) -> Result<Json<ObjectResponse<NhisServiceMappingListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .create_service_mapping(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/exports", operation_id = "getNhisExports", tag = "nhis", security(("bearerAuth" = [])), params(NhisExportJobListQuery), responses((status = 200, body = ListResponse<NhisExportJobListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_nhis_export_jobs(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<NhisExportJobListQuery>,
) -> Result<Json<ListResponse<NhisExportJobListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_export_jobs(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/claims/{id}/ar-state", operation_id = "getNhisClaimArState", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "NHIS claim id")), responses((status = 200, body = ObjectResponse<NhisClaimArState>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_claim_ar_state(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<NhisClaimArState>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .get_claim_ar_state(&user, id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/claims/{id}/ar-adjustments", operation_id = "postNhisClaimArAdjustment", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "NHIS claim id")), request_body = RecordNhisArAdjustmentRequest, responses((status = 200, body = ObjectResponse<NhisArAdjustmentEntry>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn record_claim_ar_adjustment(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<RecordNhisArAdjustmentRequest>,
) -> Result<Json<ObjectResponse<NhisArAdjustmentEntry>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .record_claim_ar_adjustment(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/batches", operation_id = "getNhisBatches", tag = "nhis", security(("bearerAuth" = [])), params(BillingListGetQuery), responses((status = 200, body = ListResponse<NhisBatchListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_batches(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<BillingListGetQuery>,
) -> Result<Json<ListResponse<NhisBatchListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_batches(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/batches", operation_id = "postNhisBatches", tag = "nhis", security(("bearerAuth" = [])), request_body = CreateNhisBatchRequest, responses((status = 200, body = ObjectResponse<NhisBatchListItem>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn create_batch(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Json(payload): Json<CreateNhisBatchRequest>,
) -> Result<Json<ObjectResponse<NhisBatchListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .create_batch(&user, payload)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/batches/{id}/export", operation_id = "postNhisBatchExport", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "NHIS batch id")), responses((status = 200, body = ObjectResponse<NhisBatchExport>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn export_batch(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<NhisBatchExport>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .export_batch(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/remittance-imports", operation_id = "getNhisRemittanceImports", tag = "nhis", security(("bearerAuth" = [])), params(BillingListGetQuery), responses((status = 200, body = ListResponse<RemittanceImportListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_remittance_imports(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<BillingListGetQuery>,
) -> Result<Json<ListResponse<RemittanceImportListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_remittance_imports(&user, query.into())
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/remittance-imports/{id}/lines", operation_id = "getNhisRemittanceLines", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Remittance import id"), RemittanceLineListGetQuery), responses((status = 200, body = ListResponse<RemittanceLineListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_remittance_lines(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Query(query): Query<RemittanceLineListGetQuery>,
) -> Result<Json<ListResponse<RemittanceLineListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_remittance_lines(&user, id, query.into())
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/remittance-imports/{id}/lines/search", operation_id = "postNhisRemittanceLinesSearch", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Remittance import id")), request_body = RemittanceLineListQuery, responses((status = 200, body = ListResponse<RemittanceLineListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn search_remittance_lines(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(query): Json<RemittanceLineListQuery>,
) -> Result<Json<ListResponse<RemittanceLineListItem>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .list_remittance_lines(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/batches/{id}/settlement-review", operation_id = "getNhisBatchSettlementReview", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "NHIS batch id")), responses((status = 200, body = ObjectResponse<NhisBatchSettlementReview>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn nhis_batch_settlement_review(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<NhisBatchSettlementReview>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .settlement_review(&user, id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/batches/{id}/record-submission", operation_id = "postNhisBatchRecordSubmission", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "NHIS batch id")), request_body = RecordNhisBatchSubmissionRequest, responses((status = 200, body = ObjectResponse<NhisBatchSubmissionReceipt>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn record_nhis_batch_submission(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    payload: Result<Json<RecordNhisBatchSubmissionRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<NhisBatchSubmissionReceipt>>, ApiError> {
    let Json(payload) = payload.map_err(|_| ApiError::bad_request(
        "nhis_submission_invalid", "The original request identifier, export checksum and external submission reference are required."
    ))?;
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .record_batch_submission(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/submission-receipts/{request_id}", operation_id = "getNhisBatchSubmissionReceipt", tag = "nhis", security(("bearerAuth" = [])), params(("request_id" = Uuid, Path, description = "Original client request id")), responses((status = 200, body = ObjectResponse<NhisBatchSubmissionReceipt>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_nhis_batch_submission_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(request_id): Path<Uuid>,
) -> Result<Json<ObjectResponse<NhisBatchSubmissionReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .own_batch_submission_receipt(&user, request_id)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/nhis/remittance-imports", operation_id = "postNhisRemittanceImports", tag = "nhis", security(("bearerAuth" = [])), request_body = CreateRemittanceImportRequest, responses((status = 200, body = ObjectResponse<NhisRemittanceReceipt>), (status = 400, body = ApiErrorResponse), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn create_remittance_import(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    payload: Result<Json<CreateRemittanceImportRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<NhisRemittanceReceipt>>, ApiError> {
    let Json(payload) = payload.map_err(|_| {
        ApiError::bad_request(
            "nhis_remittance_allocations_required",
            "Record reviewed claim allocations rather than a batch summary.",
        )
    })?;
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .create_remittance_import(&user, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/nhis/remittance-imports/{id}/receipt", operation_id = "getNhisRemittanceImportReceipt", tag = "nhis", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Original client request id")), responses((status = 200, body = ObjectResponse<NhisRemittanceReceipt>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn get_nhis_remittance_import_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<NhisRemittanceReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .nhis()
            .own_remittance_receipt(&user, id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/cash-sessions/{id}/movements", operation_id = "getBillingCashSessionMovements", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id"), CashMovementListQuery), responses((status = 200, body = ListResponse<CashMovement>), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn list_cash_movements(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Query(query): Query<CashMovementListQuery>,
) -> Result<Json<ListResponse<CashMovement>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .list_cash_movements(&user, id, query)
            .await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/billing/cash-sessions/{id}/movements", operation_id = "postBillingCashSessionMovement", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id")), request_body = RecordCashMovementRequest, responses((status = 200, body = ObjectResponse<CashMovementReceipt>), (status = 400, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse), (status = 409, body = ApiErrorResponse)))]
pub async fn record_cash_movement(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    payload: Result<Json<RecordCashMovementRequest>, JsonRejection>,
) -> Result<Json<ObjectResponse<CashMovementReceipt>>, ApiError> {
    let Json(request) = payload.map_err(|_| {
        ApiError::bad_request(
            "cash_movement_invalid",
            "Review the movement type, direction, amount and optional details.",
        )
    })?;
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .record_cash_movement(&user, id, request)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/billing/cash-sessions/{id}/movements/receipts/{request_id}", operation_id = "getBillingCashMovementReceipt", tag = "billing", security(("bearerAuth" = [])), params(("id" = Uuid, Path, description = "Cash session id"), ("request_id" = Uuid, Path, description = "Original request id")), responses((status = 200, body = ObjectResponse<CashMovementReceipt>), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn get_cash_movement_receipt(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path((id, request_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<ObjectResponse<CashMovementReceipt>>, ApiError> {
    Ok(Json(
        state
            .billing_services()
            .cash_control()
            .own_cash_movement_receipt(&user, id, request_id)
            .await?,
    ))
}
