import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api } from '@/lib/api/v2/client';
import { authorizationScope } from '@/shared/lib/authorizationScope';
import { keyWith } from '@/shared/lib/queryKeys';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';


const ACTION_FILTERS = [
  { value: 'CREATE', label: 'Create' },
  { value: 'READ', label: 'Read' },
  { value: 'UPDATE', label: 'Update' },
  { value: 'DELETE', label: 'Delete' },
  { value: 'ADMISSION', label: 'Admission' },
  { value: 'DISCHARGE', label: 'Discharge' },
  { value: 'TRANSFER', label: 'Transfer' },
  { value: 'CANCEL', label: 'Cancel' },
];

const CATEGORY_FILTERS = [
  { value: 'ADMIN', label: 'Admin' },
  { value: 'AUTHENTICATION', label: 'Auth' },
  { value: 'PATIENT', label: 'Patient' },
  { value: 'CLINICAL', label: 'Clinical' },
  { value: 'ENCOUNTER', label: 'Encounter' },
  { value: 'WARD', label: 'Ward' },
  { value: 'APPOINTMENT', label: 'Appointment' },
  { value: 'LABORATORY', label: 'Lab' },
  { value: 'BILLING', label: 'Billing' },
  { value: 'PHARMACY', label: 'Pharmacy' },
  { value: 'NURSING', label: 'Nursing' },
  { value: 'REFERRAL', label: 'Referral' },
];

function fingerprintFilters(filters = {}) {
  return hashQueryValue(JSON.stringify(Object.keys(filters).sort().map((key) => [key, filters[key]])));
}

const auditKeys = {
  logs: (scope, filters, page, pageSize) => keyWith('audit-logs', scope, fingerprintFilters(filters), page, pageSize),
  stats: (scope) => keyWith('audit-stats', scope),
  filters: (scope) => keyWith('audit-filters', scope),
};

function useAuditQueryScope() {
  const { user } = useAuth();
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  return authorizationScope(user, isRustV2ApiMode() ? transport : 'legacy');
}

function titleCase(value) {
  return String(value || '')
    .replace(/[._-]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function actionFromEventType(eventType) {
  const suffix = String(eventType || '').split('.').filter(Boolean).pop() || 'event';
  const normalized = suffix.toLowerCase();
  if (['created', 'create', 'assigned', 'granted'].includes(normalized)) return 'CREATE';
  if (['read', 'viewed'].includes(normalized)) return 'READ';
  if (['updated', 'update', 'completed', 'approved', 'fulfilled', 'revoked'].includes(normalized)) return 'UPDATE';
  if (['deleted', 'delete', 'removed'].includes(normalized)) return 'DELETE';
  if (['admitted', 'admission'].includes(normalized)) return 'ADMISSION';
  if (['discharged', 'discharge'].includes(normalized)) return 'DISCHARGE';
  if (['transferred', 'transfer'].includes(normalized)) return 'TRANSFER';
  if (['cancelled', 'canceled', 'cancel'].includes(normalized)) return 'CANCEL';
  return normalized.replace(/[^a-z0-9]+/g, '_').toUpperCase();
}

function categoryFromResourceType(resourceType) {
  const resource = String(resourceType || '').toLowerCase();
  if (resource.includes('auth') || resource.includes('session') || resource.includes('password')) return 'AUTHENTICATION';
  if (resource.includes('patient')) return 'PATIENT';
  if (resource.includes('clinical') || resource.includes('note') || resource.includes('prescription') || resource.includes('problem')) return 'CLINICAL';
  if (resource.includes('encounter') || resource.includes('visit')) return 'ENCOUNTER';
  if (resource.includes('ward') || resource.includes('bed') || resource.includes('admission')) return 'WARD';
  if (resource.includes('appointment') || resource.includes('schedule')) return 'APPOINTMENT';
  if (resource.includes('lab') || resource.includes('specimen') || resource.includes('result')) return 'LABORATORY';
  if (resource.includes('billing') || resource.includes('invoice') || resource.includes('payment') || resource.includes('claim')) return 'BILLING';
  if (resource.includes('pharmacy') || resource.includes('dispense') || resource.includes('medication')) return 'PHARMACY';
  if (resource.includes('nursing') || resource.includes('vitals') || resource.includes('handoff')) return 'NURSING';
  if (resource.includes('referral')) return 'REFERRAL';
  return 'ADMIN';
}

function adaptV2AuditEvent(event) {
  const action = actionFromEventType(event.event_type);
  const actionDisplay = titleCase(event.event_type);
  const resourceLabel = event.resource_id
    ? `${event.resource_type} ${event.resource_id}`
    : event.resource_type;
  return {
    id: event.id,
    timestamp: event.occurred_at,
    user_display: event.actor_display_name,
    user_email: null,
    user_agent: null,
    user_agent_summary: null,
    action,
    action_display: actionDisplay,
    category: categoryFromResourceType(event.resource_type),
    resource_type: event.resource_type,
    resource_name: resourceLabel,
    resource_id: event.resource_id,
    description: `${actionDisplay} on ${resourceLabel}`,
    ip_address: null,
    changes: {},
    request_id: event.request_id,
    actor_user_id: event.actor_user_id,
  };
}

function adaptV2AuditList(response, resolved) {
  const page = resolved.page;
  const results = Array.isArray(response?.data)
    ? response.data.map(adaptV2AuditEvent)
    : [];
  const pageInfo = response?.page || {};
  const limit = Number(pageInfo.limit || results.length || 1);
  const hasNext = Boolean(pageInfo.has_next && pageInfo.next_cursor);
  const estimatedTotal = ((page - 1) * limit) + results.length + (hasNext ? 1 : 0);
  return {
    results,
    count: estimatedTotal,
    total: estimatedTotal,
    next: hasNext ? pageInfo.next_cursor : null,
    previous: page > 1 ? 'previous' : null,
    page,
    current_page: page,
    requested_page: resolved.requestedPage ?? page,
    resolved_page: page,
    cursor_missing: Boolean(resolved.cursorMissing),
    page_size: limit,
    total_pages: hasNext ? page + 1 : Math.max(1, page),
    count_exact: !hasNext,
    next_cursor: pageInfo.next_cursor || null,
  };
}

function resolveAuditPage(requestedPage, cursor) {
  const page = Math.max(1, Number(requestedPage || 1));
  if (page <= 1) {
    return {
      page: 1,
      cursor: undefined,
      requestedPage: 1,
      cursorMissing: false,
    };
  }
  return {
    page: cursor ? page : 1,
    cursor,
    requestedPage: page,
    cursorMissing: !cursor,
  };
}

/**
 * Fetch audit logs with pagination and filters
 */
const fetchAuditLogs = async (filters = {}, page = 1, pageSize = 35, options = {}) => {
  if (isRustV2ApiMode()) {
    const resolved = resolveAuditPage(page, options.cursor);
    const limit = Math.min(Number(pageSize) || 35, 100);
    const query = {
      cursor: resolved.cursor,
      limit,
    };
    if (filters.search) query.search = filters.search;
    if (filters.category && filters.category !== 'all') query.category = filters.category;
    if (filters.action && filters.action !== 'all') query.action = filters.action;
    if (filters.user_id) query.user_id = filters.user_id;
    if (filters.resource_type) query.resource_type = filters.resource_type;
    if (filters.start_date) query.start_date = filters.start_date;
    if (filters.end_date) query.end_date = filters.end_date;
    if (filters.ordering) query.ordering = filters.ordering;
    const response = query.search || query.user_id || query.resource_type
      ? await v2Api.postAdminAuditEventsSearch(query, { signal: options.signal })
      : await v2Api.getAdminAuditEvents({
          query,
          signal: options.signal,
        });
    return adaptV2AuditList(response, resolved);
  }

  const params = new URLSearchParams();
  params.append('page', page);
  params.append('page_size', pageSize);

  // Add filters
  if (filters.category) params.append('category', filters.category);
  if (filters.action) params.append('action', filters.action);
  if (filters.user_id) params.append('user_id', filters.user_id);
  if (filters.resource_type) params.append('resource_type', filters.resource_type);
  if (filters.start_date) params.append('start_date', filters.start_date);
  if (filters.end_date) params.append('end_date', filters.end_date);
  if (filters.search) params.append('search', filters.search);
  if (filters.ordering) params.append('ordering', filters.ordering);

  // Use getWithPagination to get full response including count, next, previous
  return apiClient.getWithPagination(`/admin/audit-logs/?${params.toString()}`, { signal: options.signal });
};

/**
 * Fetch audit log statistics
 */
const fetchAuditStats = async ({ signal }) => {
  if (isRustV2ApiMode()) {
    const response = await v2Api.getAdminAuditEventStatistics({ signal });
    return response.data;
  }
  return apiClient.get('/admin/audit-logs/stats/', { signal });
};

/**
 * Fetch available filter options
 */
const fetchFilterOptions = async ({ signal }) => {
  if (isRustV2ApiMode()) {
    return {
      categories: CATEGORY_FILTERS,
      actions: ACTION_FILTERS,
    };
  }
  return apiClient.get('/admin/audit-logs/filters/', { signal });
};

/**
 * Hook for fetching audit logs with pagination
 */
export function useAuditLogs(filters = {}, page = 1, pageSize = 35) {
  const scope = useAuditQueryScope();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: auditKeys.logs(scope, filters, page, pageSize),
    queryFn: ({ signal }) => fetchAuditLogs(filters, page, pageSize, {
      signal,
      cursor: page > 1
        ? queryClient.getQueryData(auditKeys.logs(scope, filters, page - 1, pageSize))?.next_cursor
        : undefined,
    }),
    staleTime: 30000, // 30 seconds
  });
}

/**
 * Hook for fetching audit log statistics
 */
export function useAuditStats() {
  const scope = useAuditQueryScope();
  return useQuery({
    queryKey: auditKeys.stats(scope),
    queryFn: fetchAuditStats,
    ...(isRustV2ApiMode() && { retry: false }),
    staleTime: 60000, // 1 minute
  });
}

/**
 * Hook for fetching filter options
 */
export function useAuditFilters() {
  const scope = useAuditQueryScope();
  return useQuery({
    queryKey: auditKeys.filters(scope),
    queryFn: fetchFilterOptions,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
}

/**
 * Export audit logs to CSV
 */
export async function exportAuditLogs(filters = {}) {
  if (isRustV2ApiMode()) {
    throw new Error('Audit export is unavailable.');
  }

  const params = new URLSearchParams();

  if (filters.category) params.append('category', filters.category);
  if (filters.action) params.append('action', filters.action);
  if (filters.user_id) params.append('user_id', filters.user_id);
  if (filters.resource_type) params.append('resource_type', filters.resource_type);
  if (filters.start_date) params.append('start_date', filters.start_date);
  if (filters.end_date) params.append('end_date', filters.end_date);
  if (filters.search) params.append('search', filters.search);

  const data = await apiClient.get(`/admin/audit-logs/export/?${params.toString()}`, {
    responseType: 'blob',
  });

  // Create download link
  const url = window.URL.createObjectURL(new Blob([data]));
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `audit_logs_${new Date().toISOString().split('T')[0]}.csv`);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

export const __auditLogTestInternals = {
  fetchAuditLogs,
};
