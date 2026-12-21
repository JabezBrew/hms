import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { billingApi } from '@/features/billing/api';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { hasMeaningfulQueryParams, immutableMetadataQueryOptions } from '@/lib/react-query';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

// Query keys
const billingKeyFactory = createKeyFactory('billing');
const INVOICE_DENIAL_COOLDOWN_MS = 15_000;

function normalizeKeyValue(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeKeyValue);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((accumulator, key) => {
        const normalized = normalizeKeyValue(value[key]);
        if (normalized !== undefined) {
          accumulator[key] = normalized;
        }
        return accumulator;
      }, {});
  }
  if (value === undefined || typeof value === 'function') {
    return undefined;
  }
  return value;
}

function fingerprintQueryParams(params = {}) {
  const normalized = normalizeKeyValue(params) ?? {};
  const stable = JSON.stringify(normalized);
  return stable === '{}' ? 'empty' : hashQueryValue(stable);
}

function fingerprintPrivateScope(value) {
  if (value === undefined || value === null || value === '') {
    return 'none';
  }
  return hashQueryValue(String(value));
}

export const billingKeys = {
  all: billingKeyFactory.all,
  // Dashboard
  dashboard: () => [...billingKeys.all, 'dashboard'],
  dashboardMetrics: (params) => [...billingKeys.dashboard(), 'metrics', fingerprintQueryParams(params)],
  recentInvoices: (params) => [...billingKeys.dashboard(), 'recentInvoices', fingerprintQueryParams(params)],
  recentPayments: (params) => [...billingKeys.dashboard(), 'recentPayments', fingerprintQueryParams(params)],
  // Invoices
  invoices: () => [...billingKeys.all, 'invoices'],
  invoiceList: (filters) => [...billingKeys.invoices(), 'list', fingerprintQueryParams(filters)],
  invoiceDetail: (id) => [...billingKeys.invoices(), 'detail', id],
  invoiceWithItems: (id, scope) => [...billingKeys.invoiceDetail(id), 'items', scope],
  patientInvoices: (patientId, params) => [...billingKeys.invoices(), 'patient', fingerprintPrivateScope(patientId), fingerprintQueryParams(params)],
  chronicleInvoiceDenial: () => [...billingKeys.all, 'chronicle-invoice-denial'],
  // Claims
  claims: () => [...billingKeys.all, 'claims'],
  claimList: (filters) => [...billingKeys.claims(), 'list', fingerprintQueryParams(filters)],
  claimDetail: (id) => [...billingKeys.claims(), 'detail', id],
  // Payments
  payments: () => [...billingKeys.all, 'payments'],
  paymentList: (filters) => [...billingKeys.payments(), 'list', fingerprintQueryParams(filters)],
  // PSP
  psp: () => [...billingKeys.all, 'psp'],
  paymentIntents: () => [...billingKeys.psp(), 'paymentIntents'],
  paymentIntentList: (filters) => [...billingKeys.paymentIntents(), 'list', fingerprintQueryParams(filters)],
  settlementBatches: () => [...billingKeys.psp(), 'settlements'],
  settlementBatchList: (filters) => [...billingKeys.settlementBatches(), 'list', fingerprintQueryParams(filters)],
  settlementLines: (batchId, filters) => [...billingKeys.settlementBatches(), batchId, 'lines', fingerprintQueryParams(filters)],
  // Cash Controls
  cash: () => [...billingKeys.all, 'cash'],
  cashSessions: () => [...billingKeys.cash(), 'sessions'],
  cashSessionList: (filters) => [...billingKeys.cashSessions(), 'list', fingerprintQueryParams(filters)],
  currentCashSession: (scope) => [...billingKeys.cashSessions(), 'current', scope],
  ownedOpenCashSessions: (scope) => [...billingKeys.cashSessions(), 'owned-open', scope],
  cashDrawers: (scope) => [...billingKeys.cash(), 'drawers', scope],
  cashSessionTotals: (sessionId) => [...billingKeys.cashSessions(), 'totals', sessionId],
  cashMovements: () => [...billingKeys.cash(), 'movements'],
  cashMovementList: (filters) => [...billingKeys.cashMovements(), 'list', fingerprintQueryParams(filters)],
  // Services
  services: () => [...billingKeys.all, 'services'],
  serviceList: (params) => [...billingKeys.services(), 'list', fingerprintQueryParams(params)],
  servicesByCategory: () => [...billingKeys.services(), 'byCategory'],
  serviceCategories: () => [...billingKeys.services(), 'categories'],
  serviceCategoryList: (params) => [...billingKeys.serviceCategories(), 'list', fingerprintQueryParams(params)],
  payerServiceCodes: () => [...billingKeys.services(), 'payerServiceCodes'],
  payerServiceCodeList: (params) => [...billingKeys.payerServiceCodes(), 'list', fingerprintQueryParams(params)],
  // Billing Rules
  billingRules: () => [...billingKeys.all, 'billingRules'],
  billingRuleList: (filters) => [...billingKeys.billingRules(), 'list', fingerprintQueryParams(filters)],
  billingRuleDetail: (id) => [...billingKeys.billingRules(), 'detail', id],
  // Facility Settings
  facilitySettings: () => [...billingKeys.all, 'facilitySettings'],
  facilityBillingSettings: (facilityId) => [...billingKeys.facilitySettings(), facilityId],
  activeFacilityBillingSettings: () => [...billingKeys.facilitySettings(), 'active'],
  // Insurance
  insurance: () => [...billingKeys.all, 'insurance'],
  patientInsurances: () => [...billingKeys.insurance(), 'patientInsurances'],
  patientInsuranceList: (filters) => [...billingKeys.patientInsurances(), 'list', fingerprintQueryParams(filters)],
  patientInsuranceDetail: (id) => [...billingKeys.patientInsurances(), 'detail', id],
  patientInsurance: (patientId, params) => [...billingKeys.insurance(), 'patient', fingerprintPrivateScope(patientId), fingerprintQueryParams(params)],
  insuranceProviders: (params) => [...billingKeys.insurance(), 'providers', fingerprintQueryParams(params)],
  insurancePlans: (params) => [...billingKeys.insurance(), 'plans', fingerprintQueryParams(params)],
  // NHIS / AR
  nhis: () => [...billingKeys.all, 'nhis'],
  nhisBatches: () => [...billingKeys.nhis(), 'batches'],
  nhisBatchList: (filters) => [...billingKeys.nhisBatches(), 'list', fingerprintQueryParams(filters)],
  nhisExports: () => [...billingKeys.nhis(), 'exports'],
  nhisExportJobList: (filters) => [...billingKeys.nhisExports(), 'list', fingerprintQueryParams(filters)],
  nhisRemittances: () => [...billingKeys.nhis(), 'remittances'],
  nhisRemittanceJobList: (filters) => [...billingKeys.nhisRemittances(), 'list', fingerprintQueryParams(filters)],
  nhisRemittanceLines: (jobId, filters) => [...billingKeys.nhisRemittances(), jobId, 'lines', fingerprintQueryParams(filters)],
  nhisMappingImports: () => [...billingKeys.nhis(), 'mappingImports'],
  nhisMappingImportJobList: (filters) => [...billingKeys.nhisMappingImports(), 'list', fingerprintQueryParams(filters)],
  nhisMappingImportJobDetail: (id) => [...billingKeys.nhisMappingImports(), 'detail', id],
  nhisAr: () => [...billingKeys.nhis(), 'ar'],
  nhisInsuranceAging: (params) => [...billingKeys.nhisAr(), 'insuranceAging', fingerprintQueryParams(params)],
  nhisInsuranceDso: (params) => [...billingKeys.nhisAr(), 'insuranceDso', fingerprintQueryParams(params)],
  nhisRemittanceQueue: () => [...billingKeys.nhisAr(), 'remittanceQueue'],
};

// =========================================================================
// Dashboard Queries
// =========================================================================

/**
 * Get billing dashboard metrics
 * @param {Object} params - Query parameters (facility filter)
 * @returns {Object} Query result
 */
export function useBillingDashboardMetrics(params = {}) {
  return useQuery({
    queryKey: billingKeys.dashboardMetrics(params),
    queryFn: ({ signal }) => billingApi.getDashboardMetrics(params, { signal }),
    staleTime: 30 * 1000, // 30 seconds - dashboard data refreshes frequently
  });
}

/**
 * Get recent invoices for dashboard
 * @param {Object} params - Query parameters
 * @returns {Object} Query result
 */
export function useRecentInvoices(params = {}) {
  return useQuery({
    queryKey: billingKeys.recentInvoices(params),
    queryFn: ({ signal }) => billingApi.getRecentInvoices(params, { signal }),
    staleTime: 30 * 1000,
  });
}

/**
 * Get recent payments for dashboard
 * @param {Object} params - Query parameters
 * @returns {Object} Query result
 */
export function useRecentPayments(params = {}) {
  return useQuery({
    queryKey: billingKeys.recentPayments(params),
    queryFn: ({ signal }) => billingApi.getRecentPayments(params, { signal }),
    staleTime: 30 * 1000,
  });
}

// =========================================================================
// Invoice Queries & Mutations
// =========================================================================

/**
 * Get invoices list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function useInvoices(filters = {}) {
  return useQuery({
    queryKey: billingKeys.invoiceList(filters),
    queryFn: ({ signal }) => billingApi.getInvoices(filters, { signal }),
  });
}

/**
 * Get a single invoice by ID
 * @param {string} id - Invoice ID
 * @returns {Object} Query result
 */
export function useInvoice(id) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const includeLines = isRustV2ApiMode();
  return useQuery({
    queryKey: includeLines ? billingKeys.invoiceWithItems(id, scope) : billingKeys.invoiceDetail(id),
    queryFn: ({ signal }) => billingApi.getInvoice(id, includeLines ? { signal, includeLines } : { signal }),
    enabled: !!id,
    gcTime: 0,
  });
}

/**
 * Get invoices for a specific patient
 * @param {string} patientId - Patient ID
 * @param {Object} params - Additional query parameters
 * @returns {Object} Query result
 */
export function usePatientInvoices(patientId, params = {}, options = {}) {
  const { enabled = true } = options;
  const optionalCard = isRustV2ApiMode() && Boolean(params.authorization_scope && params.observer_scope);
  return useQuery({
    queryKey: billingKeys.patientInvoices(patientId, params),
    queryFn: ({ signal, client, queryKey }) => {
      if (!optionalCard) return billingApi.getPatientInvoices(patientId, params, { signal });
      // A 403 suspends the clinical workspace. Its fresh network check can
      // immediately remount this optional card with a different observer ID.
      // Keep one opaque negative marker across that remount, never invoices.
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const key = billingKeys.chronicleInvoiceDenial();
      const scope = hashQueryValue(JSON.stringify([params.authorization_scope, patientId]));
      const denied = client.getQueryData(key);
      if (denied?.scope === scope) {
        // Explicit invalidation (e.g. an invoice update) calls for a fresh read.
        if (performance.now() < denied.until && !client.getQueryState(queryKey)?.isInvalidated) {
          throw new Error('The billing summary is unavailable.');
        }
        client.removeQueries({ queryKey: key, exact: true });
      }
      return billingApi.getPatientInvoices(patientId, params, {
        signal,
        onReadDenied: () => client.setQueryData(key, { scope, until: performance.now() + INVOICE_DENIAL_COOLDOWN_MS }),
      });
    },
    ...(optionalCard && { retry: false }),
    enabled: !!patientId && enabled,
  });
}

/**
 * Create a new invoice
 * @returns {Object} Mutation result
 */
export function useCreateInvoice() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.createInvoice(data),
    onSuccess: () => {
      // Invalidate invoice lists and dashboard
      queryClient.invalidateQueries({ queryKey: billingKeys.invoices() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

/**
 * Update an existing invoice
 * @returns {Object} Mutation result
 */
export function useUpdateInvoice() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updateInvoice(id, data),
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: billingKeys.invoiceDetail(id) });
      const previousInvoice = queryClient.getQueryData(billingKeys.invoiceDetail(id));
      queryClient.setQueryData(billingKeys.invoiceDetail(id), (old) => ({
        ...old,
        ...data,
      }));
      return { previousInvoice, id };
    },
    onError: (err, variables, context) => {
      if (context?.previousInvoice) {
        queryClient.setQueryData(
          billingKeys.invoiceDetail(context.id),
          context.previousInvoice
        );
      }
    },
    onSettled: (data, error, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.invoiceDetail(variables.id) });
      queryClient.invalidateQueries({ queryKey: billingKeys.invoices() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

/**
 * Record a payment for an invoice
 * @returns {Object} Mutation result
 */
export function useRecordPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ invoiceId, data, actorId }) => billingApi.recordPayment(invoiceId, data, { actorId }),
    retry: false,
    gcTime: 0,
    onSuccess: (data, variables) => {
      // Invalidate the specific invoice
      queryClient.invalidateQueries({ queryKey: billingKeys.invoiceDetail(variables.invoiceId) });
      // Invalidate invoice lists
      queryClient.invalidateQueries({ queryKey: billingKeys.invoices() });
      // Invalidate payments
      queryClient.invalidateQueries({ queryKey: billingKeys.payments() });
      // Invalidate dashboard for updated metrics
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
    onSettled: (_data, _error, { data }) => {
      if (data.cash_session_id) {
        queryClient.invalidateQueries({ queryKey: billingKeys.cashSessions() });
      }
    },
  });
}

/**
 * Generate an insurance claim for an invoice
 * @returns {Object} Mutation result
 */
export function useGenerateClaim() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (invoiceId) => billingApi.generateClaim(invoiceId),
    onSuccess: (data, variables) => {
      // Invalidate the specific invoice
      queryClient.invalidateQueries({ queryKey: billingKeys.invoiceDetail(variables) });
      // Invalidate claims list
      queryClient.invalidateQueries({ queryKey: billingKeys.claims() });
      // Invalidate dashboard
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

// =========================================================================
// Claims Queries & Mutations
// =========================================================================

/**
 * Get claims list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function useClaims(filters = {}) {
  return useQuery({
    queryKey: billingKeys.claimList(filters),
    queryFn: ({ signal }) => billingApi.getClaims(filters, { signal }),
  });
}

/**
 * Get a single claim by ID
 * @param {string} id - Claim ID
 * @returns {Object} Query result
 */
export function useClaim(id) {
  return useQuery({
    queryKey: billingKeys.claimDetail(id),
    queryFn: ({ signal }) => billingApi.getClaim(id, { signal }),
    enabled: !!id,
  });
}

/**
 * Update claim status
 * @returns {Object} Mutation result
 */
export function useUpdateClaimStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updateClaimStatus(id, data),
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: billingKeys.claimDetail(id) });
      const previousClaim = queryClient.getQueryData(billingKeys.claimDetail(id));
      queryClient.setQueryData(billingKeys.claimDetail(id), (old) => ({
        ...old,
        status: data.status,
        approved_amount: data.approved_amount,
      }));
      return { previousClaim, id };
    },
    onError: (err, variables, context) => {
      if (context?.previousClaim) {
        queryClient.setQueryData(
          billingKeys.claimDetail(context.id),
          context.previousClaim
        );
      }
    },
    onSettled: (data, error, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.claimDetail(variables.id) });
      queryClient.invalidateQueries({ queryKey: billingKeys.claims() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

// =========================================================================
// Payments Queries
// =========================================================================

/**
 * Get payments list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function usePayments(filters = {}) {
  return useQuery({
    queryKey: billingKeys.paymentList(filters),
    queryFn: ({ signal }) => billingApi.getPayments(filters, { signal }),
  });
}

/**
 * Generate receipt for a payment
 * @returns {Object} Mutation result
 */
export function useGenerateReceipt() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (paymentId) => billingApi.generateReceipt(paymentId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.payments() });
    },
  });
}

// =========================================================================
// PSP Payment Intents
// =========================================================================

export function usePaymentIntents(filters = {}, { enabled = true } = {}) {
  return useQuery({
    queryKey: billingKeys.paymentIntentList(filters),
    queryFn: ({ signal }) => billingApi.getPaymentIntents(filters, { signal }),
    enabled,
  });
}

export function useCreatePaymentIntent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.createPaymentIntent(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.paymentIntents() });
      queryClient.invalidateQueries({ queryKey: billingKeys.invoices() });
      queryClient.invalidateQueries({ queryKey: billingKeys.payments() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

export function useSettlementBatches(filters = {}, { enabled = true } = {}) {
  return useQuery({
    queryKey: billingKeys.settlementBatchList(filters),
    queryFn: ({ signal }) => billingApi.getSettlementBatches(filters, { signal }),
    enabled,
  });
}

export function useImportSettlement() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ provider, statement_date, file }) => billingApi.importSettlement({ provider, statement_date, file }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.settlementBatches() });
    },
  });
}

export function useSettlementLines(batchId, filters = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.settlementLines(batchId, filters),
    queryFn: ({ signal }) => billingApi.getSettlementLines(batchId, filters, { signal }),
    enabled: !!batchId && enabled,
  });
}

// =========================================================================
// Cash Controls Queries & Mutations
// =========================================================================

export function useCashSessions(filters = {}) {
  return useQuery({
    queryKey: billingKeys.cashSessionList(filters),
    queryFn: ({ signal }) => billingApi.getCashSessions({ ...filters, signal }),
  });
}

export function useCurrentCashSession(options = {}) {
  const { enabled = true } = options;
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const rustV2 = isRustV2ApiMode();
  return useQuery({
    queryKey: billingKeys.currentCashSession(scope),
    queryFn: async ({ signal }) => {
      const current = await billingApi.getCurrentCashSession({ signal });
      if (rustV2 && !isOpenCashSessionOwnedBy(current?.session, user?.id)) {
        return { session: null };
      }
      return current;
    },
    enabled: enabled && (!rustV2 || Boolean(user?.id)),
    staleTime: 5 * 1000,
  });
}

function isOpenCashSessionOwnedBy(session, userId) {
  return Boolean(userId) && session?.status === 'open' && session.opened_by_user_id === userId;
}

export function useOwnedOpenCashSessions({ enabled }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const query = useInfiniteQuery({
    queryKey: billingKeys.ownedOpenCashSessions(scope),
    queryFn: ({ signal, pageParam }) => billingApi.getCashSessions({
      status: 'open', mine: true, page_size: 25, cursor: pageParam, signal,
    }),
    initialPageParam: undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    enabled: enabled && Boolean(user?.id),
    staleTime: 5 * 1000,
  });

  return {
    ...query,
    scope,
    sessions: query.data?.pages.flatMap(({ results }) =>
      results.filter((session) => isOpenCashSessionOwnedBy(session, user?.id))) ?? [],
  };
}

export function useCashDrawers() {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  return useQuery({
    queryKey: billingKeys.cashDrawers(scope),
    queryFn: ({ signal }) => billingApi.getCashDrawers({ signal }),
    enabled: Boolean(user?.id),
    staleTime: 5 * 1000,
  });
}

export function useCashSessionTotals(sessionId, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.cashSessionTotals(sessionId),
    queryFn: ({ signal }) => billingApi.getCashSessionTotals(sessionId, { signal }),
    enabled: !!sessionId && enabled,
    staleTime: 5 * 1000,
  });
}

export function useOpenCashSession() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.openCashSession(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.cashSessions() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

export function useCloseCashSession() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ sessionId, data }) => billingApi.closeCashSession(sessionId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.cashSessions() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

export function useReviewCashSession() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ sessionId, data }) => billingApi.reviewCashSession(sessionId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.cashSessions() });
    },
  });
}

export function useCreateCashMovement() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.createCashMovement(data),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.cashMovements() });
      queryClient.invalidateQueries({ queryKey: billingKeys.cashSessions() });
      if (variables?.session) {
        queryClient.invalidateQueries({ queryKey: billingKeys.cashSessionTotals(variables.session) });
      }
    },
  });
}

// =========================================================================
// Services Queries
// =========================================================================

/**
 * Get services list with optional filtering
 * @param {Object} params - Query parameters
 * @returns {Object} Query result
 */
export function useServices(params = {}, options = {}) {
  return useQuery({
    queryKey: billingKeys.serviceList(params),
    queryFn: ({ signal }) => billingApi.getServices(params, { signal }),
    enabled: options.enabled !== false,
    staleTime: 5 * 60 * 1000, // 5 minutes - services don't change frequently
  });
}

export function useServiceCategories(params = {}, options = {}) {
  const shouldUseImmutableCache = !hasMeaningfulQueryParams(params);
  return useQuery({
    queryKey: billingKeys.serviceCategoryList(params),
    queryFn: ({ signal }) => billingApi.getServiceCategories(params, { signal }),
    enabled: options.enabled !== false,
    ...(shouldUseImmutableCache ? immutableMetadataQueryOptions() : {}),
  });
}

export function useCreateServiceCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data) => billingApi.createServiceCategory(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.serviceCategories() });
    },
  });
}

export function useUpdateServiceCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updateServiceCategory(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.serviceCategories() });
    },
  });
}

export function useCreateService() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data) => billingApi.createService(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.services() });
    },
  });
}

export function useUpdateService() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updateService(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.services() });
    },
  });
}

/**
 * Get services grouped by category
 * @returns {Object} Query result
 */
export function useServicesByCategory() {
  return useQuery({
    queryKey: billingKeys.servicesByCategory(),
    queryFn: ({ signal }) => billingApi.getServicesByCategory({ signal }),
    staleTime: 5 * 60 * 1000,
  });
}

export function usePayerServiceCodes(params = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.payerServiceCodeList(params),
    queryFn: ({ signal }) => billingApi.getPayerServiceCodes(params, { signal }),
    enabled,
  });
}

export function useCreatePayerServiceCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data) => billingApi.createPayerServiceCode(data),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.payerServiceCodes() });
    },
    onError: (error) => {
      if (error.code === 'nhis_mapping_unconfirmed') {
        void queryClient.invalidateQueries({ queryKey: billingKeys.payerServiceCodes() });
      }
    },
  });
}

export function useUpdatePayerServiceCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updatePayerServiceCode(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.payerServiceCodes() });
    },
  });
}

// =========================================================================
// Billing Rules Queries & Mutations
// =========================================================================

/**
 * Get billing rules list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function useBillingRules(filters = {}) {
  return useQuery({
    queryKey: billingKeys.billingRuleList(filters),
    queryFn: ({ signal }) => billingApi.getBillingRules(filters, { signal }),
  });
}

/**
 * Get a single billing rule by ID
 * @param {string} id - Billing rule ID
 * @returns {Object} Query result
 */
export function useBillingRule(id) {
  return useQuery({
    queryKey: billingKeys.billingRuleDetail(id),
    queryFn: ({ signal }) => billingApi.getBillingRule(id, { signal }),
    enabled: !!id,
  });
}

/**
 * Create a new billing rule
 * @returns {Object} Mutation result
 */
export function useCreateBillingRule() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.createBillingRule(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRules() });
    },
  });
}

/**
 * Update an existing billing rule
 * @returns {Object} Mutation result
 */
export function useUpdateBillingRule() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updateBillingRule(id, data),
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: billingKeys.billingRuleDetail(id) });
      const previousRule = queryClient.getQueryData(billingKeys.billingRuleDetail(id));
      queryClient.setQueryData(billingKeys.billingRuleDetail(id), (old) => ({
        ...old,
        ...data,
      }));
      return { previousRule, id };
    },
    onError: (err, variables, context) => {
      if (context?.previousRule) {
        queryClient.setQueryData(
          billingKeys.billingRuleDetail(context.id),
          context.previousRule
        );
      }
    },
    onSettled: (data, error, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRuleDetail(variables.id) });
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRules() });
    },
  });
}

/**
 * Toggle billing rule active status
 * @returns {Object} Mutation result
 */
export function useToggleBillingRule() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => billingApi.toggleBillingRule(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: billingKeys.billingRuleDetail(id) });
      const previousRule = queryClient.getQueryData(billingKeys.billingRuleDetail(id));
      if (previousRule) {
        queryClient.setQueryData(billingKeys.billingRuleDetail(id), (old) => ({
          ...old,
          is_active: !old.is_active,
        }));
      }
      return { previousRule, id };
    },
    onError: (err, variables, context) => {
      if (context?.previousRule) {
        queryClient.setQueryData(
          billingKeys.billingRuleDetail(context.id),
          context.previousRule
        );
      }
    },
    onSettled: (data, error, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRuleDetail(variables) });
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRules() });
    },
  });
}

/**
 * Delete a billing rule
 * @returns {Object} Mutation result
 */
export function useDeleteBillingRule() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => billingApi.deleteBillingRule(id),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRuleDetail(variables) });
      queryClient.invalidateQueries({ queryKey: billingKeys.billingRules() });
    },
  });
}

// =========================================================================
// Facility Billing Settings Queries & Mutations
// =========================================================================

/**
 * Get facility billing settings
 * @param {string} facilityId - Facility ID
 * @returns {Object} Query result
 */
export function useFacilityBillingSettings(facilityId) {
  return useQuery({
    queryKey: billingKeys.facilityBillingSettings(facilityId),
    queryFn: ({ signal }) => billingApi.getFacilityBillingSettings(facilityId, { signal }),
    enabled: !!facilityId,
    staleTime: 5 * 60 * 1000, // 5 minutes - settings don't change often
  });
}

/**
 * Get active facility billing settings (facility inferred from X-Facility-Code).
 * @returns {Object} Query result (array of settings rows; typically length 1)
 */
export function useActiveFacilityBillingSettings({ enabled = true } = {}) {
  return useQuery({
    queryKey: billingKeys.activeFacilityBillingSettings(),
    queryFn: ({ signal }) => billingApi.getFacilityBillingSettings(null, { signal }),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Update facility billing settings
 * @returns {Object} Mutation result
 */
export function useUpdateFacilityBillingSettings() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updateFacilityBillingSettings(id, data),
    onSuccess: (data) => {
      // Invalidate facility settings cache
      if (data?.facility) {
        queryClient.invalidateQueries({
          queryKey: billingKeys.facilityBillingSettings(data.facility)
        });
      }
      queryClient.invalidateQueries({ queryKey: billingKeys.facilitySettings() });
    },
  });
}

// =========================================================================
// Insurance Queries & Mutations
// =========================================================================

/**
 * Get all patient insurance records with pagination
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function usePatientInsurances(filters = {}) {
  return useQuery({
    queryKey: billingKeys.patientInsuranceList(filters),
    queryFn: ({ signal }) => billingApi.getPatientInsurances(filters, { signal }),
  });
}

/**
 * Get a single patient insurance by ID
 * @param {string} id - Patient insurance ID
 * @returns {Object} Query result
 */
export function usePatientInsuranceById(id) {
  return useQuery({
    queryKey: billingKeys.patientInsuranceDetail(id),
    queryFn: ({ signal }) => billingApi.getPatientInsuranceById(id, { signal }),
    enabled: !!id,
  });
}

/**
 * Get patient insurance records for a specific patient
 * @param {string} patientId - Patient ID
 * @param {Object} params - Additional query parameters
 * @returns {Object} Query result
 */
export function usePatientInsurance(patientId, params = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.patientInsurance(patientId, params),
    queryFn: ({ signal }) => billingApi.getPatientInsurance(patientId, params, { signal }),
    enabled: !!patientId && enabled,
  });
}

/**
 * Create a new patient insurance record
 * @returns {Object} Mutation result
 */
export function useCreatePatientInsurance() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.createPatientInsurance(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.patientInsurances() });
      queryClient.invalidateQueries({ queryKey: billingKeys.insurance() });
    },
  });
}

/**
 * Update an existing patient insurance record
 * @returns {Object} Mutation result
 */
export function useUpdatePatientInsurance() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => billingApi.updatePatientInsurance(id, data),
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: billingKeys.patientInsuranceDetail(id) });
      const previousInsurance = queryClient.getQueryData(billingKeys.patientInsuranceDetail(id));
      queryClient.setQueryData(billingKeys.patientInsuranceDetail(id), (old) => ({
        ...old,
        ...data,
      }));
      return { previousInsurance, id };
    },
    onError: (err, variables, context) => {
      if (context?.previousInsurance) {
        queryClient.setQueryData(
          billingKeys.patientInsuranceDetail(context.id),
          context.previousInsurance
        );
      }
    },
    onSettled: (data, error, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.patientInsuranceDetail(variables.id) });
      queryClient.invalidateQueries({ queryKey: billingKeys.patientInsurances() });
      queryClient.invalidateQueries({ queryKey: billingKeys.insurance() });
    },
  });
}

/**
 * Delete a patient insurance record
 * @returns {Object} Mutation result
 */
export function useDeletePatientInsurance() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => billingApi.deletePatientInsurance(id),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: billingKeys.patientInsuranceDetail(variables) });
      queryClient.invalidateQueries({ queryKey: billingKeys.patientInsurances() });
      queryClient.invalidateQueries({ queryKey: billingKeys.insurance() });
    },
  });
}

/**
 * Get insurance providers
 * @param {Object} params - Query parameters
 * @returns {Object} Query result
 */
export function useInsuranceProviders(params = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.insuranceProviders(params),
    queryFn: ({ signal }) => billingApi.getInsuranceProviders(params, { signal }),
    enabled,
    staleTime: 10 * 60 * 1000, // 10 minutes - providers don't change often
  });
}

/**
 * Get insurance plans
 * @param {Object} params - Query parameters
 * @returns {Object} Query result
 */
export function useInsurancePlans(params = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.insurancePlans(params),
    queryFn: ({ signal }) => billingApi.getInsurancePlans(params, { signal }),
    enabled,
    staleTime: 10 * 60 * 1000, // 10 minutes
  });
}

// =========================================================================
// NHIS (Claim-it) + AR
// =========================================================================

export function useNhisClaimBatches(filters = {}) {
  return useQuery({
    queryKey: billingKeys.nhisBatchList(filters),
    queryFn: ({ signal }) => billingApi.getNhisClaimBatches(filters, { signal }),
  });
}

export function useCreateNhisClaimBatch() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => billingApi.createNhisClaimBatch(data),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisBatches() });
      queryClient.invalidateQueries({ queryKey: billingKeys.claims() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
    onError: (error) => {
      if (error.code === 'nhis_batch_unconfirmed') {
        void queryClient.invalidateQueries({ queryKey: billingKeys.nhisBatches() });
        void queryClient.invalidateQueries({ queryKey: billingKeys.claims() });
      }
    },
  });
}

export function useLintNhisClaimBatch() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (batchId) => billingApi.lintNhisClaimBatch(batchId),
    onSuccess: () => {
      // Lint may unlock export paths; refresh batch lists.
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisBatches() });
    },
  });
}

export function useExportNhisClaimBatch() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ batchId, data }) => billingApi.exportNhisClaimBatch(batchId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisExports() });
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisBatches() });
    },
    onError: (error) => {
      if (error.code === 'nhis_export_unconfirmed') {
        queryClient.invalidateQueries({ queryKey: billingKeys.nhisExports() });
        queryClient.invalidateQueries({ queryKey: billingKeys.nhisBatches() });
      }
    },
  });
}

export function useNhisExportJobs(filters = {}) {
  return useQuery({
    queryKey: billingKeys.nhisExportJobList(filters),
    queryFn: ({ signal }) => billingApi.getNhisExportJobs(filters, { signal }),
  });
}

export function useRemittanceImportJobs(filters = {}) {
  return useQuery({
    queryKey: billingKeys.nhisRemittanceJobList(filters),
    queryFn: ({ signal }) => billingApi.getRemittanceImportJobs(filters, { signal }),
  });
}

export function useImportRemittance() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ payerId, file }) => billingApi.importRemittance({ payerId, file }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisRemittances() });
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisAr() });
      queryClient.invalidateQueries({ queryKey: billingKeys.dashboard() });
    },
  });
}

export function useRemittanceLines(jobId, filters = {}, options = {}) {
  const { enabled = true, requestScope } = options;
  const key = billingKeys.nhisRemittanceLines(jobId, filters);
  return useQuery({
    queryKey: requestScope ? [...key, { requestScope }] : key,
    queryFn: ({ signal }) => billingApi.getRemittanceLines(jobId, filters, { signal }),
    enabled: !!jobId && enabled,
    ...(requestScope && { gcTime: 0, refetchOnMount: 'always', retry: false }),
  });
}

// =========================================================================
// NHIS Mapping Bulk Import (Preview + Apply)
// =========================================================================

export function useNhisMappingImportJobs(filters = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.nhisMappingImportJobList(filters),
    queryFn: ({ signal }) => billingApi.getNhisMappingImportJobs(filters, { signal }),
    enabled,
  });
}

export function useNhisMappingImportJob(id, options = {}) {
  const { enabled = true, refetchInterval = false } = options;
  return useQuery({
    queryKey: billingKeys.nhisMappingImportJobDetail(id),
    queryFn: ({ signal }) => billingApi.getNhisMappingImportJob(id, { signal }),
    enabled: !!id && enabled,
    refetchInterval,
  });
}

export function useCreateNhisMappingImportJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data) => billingApi.createNhisMappingImportJob(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisMappingImports() });
    },
  });
}

export function useApplyNhisMappingImportJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }) => billingApi.applyNhisMappingImportJob(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: billingKeys.nhisMappingImports() });
      queryClient.invalidateQueries({ queryKey: billingKeys.payerServiceCodes() });
      queryClient.invalidateQueries({ queryKey: billingKeys.services() });
      queryClient.invalidateQueries({ queryKey: billingKeys.serviceCategories() });
    },
  });
}

export function useInsuranceAging(params = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.nhisInsuranceAging(params),
    queryFn: ({ signal }) => billingApi.getInsuranceAging(params, { signal }),
    enabled,
    staleTime: 60 * 1000,
  });
}

export function useInsuranceDSO(params = {}, options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.nhisInsuranceDso(params),
    queryFn: ({ signal }) => billingApi.getInsuranceDSO(params, { signal }),
    enabled,
    staleTime: 60 * 1000,
  });
}

export function useRemittanceQueue(options = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: billingKeys.nhisRemittanceQueue(),
    queryFn: ({ signal }) => billingApi.getRemittanceQueue({ signal }),
    enabled,
    staleTime: 60 * 1000,
  });
}
