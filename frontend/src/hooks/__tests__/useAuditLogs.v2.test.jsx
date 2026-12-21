import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  exportAuditLogs,
  useAuditFilters,
  useAuditLogs,
  useAuditStats,
} from '../useAuditLogs';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { AuthContext } from '@/lib/auth/AuthContext';
import { apiClient } from '@/lib/api-client';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import AuditLogsPage from '@/features/admin/pages/AuditLogsPage';

function createWrapper(gcTime = 0) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime,
      },
    },
  });

  return function Wrapper({ children }) {
    return (
      <AuthContext.Provider value={{ user: { id: 'synthetic-owner' } }}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </AuthContext.Provider>
    );
  };
}

function v2AuditEvent(overrides = {}) {
  return {
    id: 'audit-1',
    actor_user_id: 'user-1',
    actor_display_name: 'Admin User',
    request_id: 'req-1',
    event_type: 'permission_assignment.created',
    resource_type: 'permission_assignment',
    resource_id: 'resource-1',
    occurred_at: '2026-05-12T08:30:00Z',
    ...overrides,
  };
}

const v2Statistics = {
  as_of: '2026-05-12T08:30:00Z',
  total_logs: 215,
  logs_today_utc: 15,
  logs_last_7_days: 50,
  active_users: 4,
};

describe('Rust V2 audit log bridge', () => {
  const originalFetch = globalThis.fetch;
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;
  const originalCreateObjectURL = globalThis.URL.createObjectURL;
  const originalRevokeObjectURL = globalThis.URL.revokeObjectURL;

  beforeEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    globalThis.fetch = vi.fn();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-audit-export');
    globalThis.URL.revokeObjectURL = vi.fn();
    __resetV2ApiClientForTests();
    configureV2ApiClient({
      getAccessToken: () => 'access-token-123',
      getFacilityCode: () => 'HMS',
    });
  });

  afterEach(() => {
    __resetV2ApiClientForTests();
    globalThis.window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
    globalThis.fetch = originalFetch;
    globalThis.URL.createObjectURL = originalCreateObjectURL;
    globalThis.URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('loads audit logs from Rust admin audit events without calling the old Django endpoint', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [v2AuditEvent()],
          page: {
            limit: 35,
            has_next: true,
            next_cursor: 'cursor-next',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const { result } = renderHook(
      () => useAuditLogs({ search: 'permission', ordering: '-timestamp' }, 1, 35),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.data?.results).toHaveLength(1));

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/audit-events/search',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        signal: expect.any(AbortSignal),
        body: JSON.stringify({
          limit: 35,
          search: 'permission',
          ordering: '-timestamp',
        }),
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token-123',
          'Content-Type': 'application/json',
          'X-Facility-Code': 'HMS',
        }),
      }),
    );
    expect(result.current.data).toMatchObject({
      results: [
        expect.objectContaining({
          id: 'audit-1',
          timestamp: '2026-05-12T08:30:00Z',
          user_display: 'Admin User',
          user_email: null,
          action: 'CREATE',
          action_display: 'Permission Assignment Created',
          category: 'ADMIN',
          resource_type: 'permission_assignment',
          resource_name: 'permission_assignment resource-1',
          description: 'Permission Assignment Created on permission_assignment resource-1',
          request_id: 'req-1',
        }),
      ],
      count: 2,
      next: 'cursor-next',
      previous: null,
      page: 1,
      page_size: 35,
      total: 2,
      total_pages: 2,
      next_cursor: 'cursor-next',
      count_exact: false,
    });
  });

  it('keeps opaque resource references while omitting clinical details and private search terms from URLs', async () => {
    const secret = 'SYNTHETIC-PRIVATE';
    const event = v2AuditEvent({
      resource_type: 'patient', resource_id: '00000000-0000-4000-8000-000000000001',
      event_type: 'patient.read', patient_name: secret, mrn: secret, description: secret,
      changes: { clinical_notes: secret }, resource_name: secret,
    });
    globalThis.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [event] }), {
      headers: { 'content-type': 'application/json' },
    }));
    const { result } = renderHook(() => useAuditLogs({ search: secret }), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data.results[0].resource_name).toBe('patient ' + event.resource_id);
    expect(JSON.stringify(result.current.data)).not.toContain(secret);
    expect(globalThis.fetch).toHaveBeenCalledOnce();
    const [url, request] = globalThis.fetch.mock.calls[0];
    expect(url).not.toContain(secret);
    expect(request.method).toBe('POST');
    expect(JSON.parse(request.body).search).toBe(secret);
  });

  it('loads facility counts from the dedicated Rust statistics operation', async () => {
    globalThis.fetch.mockResolvedValueOnce(new Response(
      JSON.stringify({ data: v2Statistics }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    const stats = renderHook(() => useAuditStats(), { wrapper: createWrapper() });
    const filters = renderHook(() => useAuditFilters(), { wrapper: createWrapper() });

    await waitFor(() => expect(stats.result.current.data).toEqual(v2Statistics));
    await waitFor(() => expect(filters.result.current.data?.categories.length).toBeGreaterThan(0));

    expect(globalThis.fetch).toHaveBeenCalledExactlyOnceWith(
      'http://localhost:8080/api/v2/admin/audit-events/stats',
      expect.objectContaining({
        method: 'GET',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(filters.result.current.data.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'CREATE', label: 'Create' }),
        expect.objectContaining({ value: 'UPDATE', label: 'Update' }),
      ]),
    );
  });

  it('loads server-sourced statistics in Django mode', async () => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' };
    const data = { total_logs: 150, logs_today: 3, logs_this_week: 12, active_sessions: 4 };
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(data);
    try {
      const { result } = renderHook(() => useAuditStats(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.data).toEqual(data));
      expect(get).toHaveBeenCalledWith('/admin/audit-logs/stats/', {
        signal: expect.any(AbortSignal),
      });
    } finally {
      get.mockRestore();
    }
  });

  it('uses cursors from the current scoped query only', async () => {
    const auditResponse = (id, nextCursor = null) => new Response(
      JSON.stringify({
        data: [v2AuditEvent({ id })],
        page: { limit: 35, has_next: Boolean(nextCursor), next_cursor: nextCursor },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
    globalThis.fetch
      .mockResolvedValueOnce(auditResponse('scope-a-1', 'scope-a-cursor'))
      .mockResolvedValueOnce(auditResponse('scope-a-2'))
      .mockResolvedValueOnce(auditResponse('scope-b-1'));
    const { result, rerender } = renderHook(({ page }) => useAuditLogs({}, page, 35), {
      initialProps: { page: 1 },
      wrapper: createWrapper(30_000),
    });
    await waitFor(() => expect(result.current.data?.results[0]?.id).toBe('scope-a-1'));

    rerender({ page: 2 });
    await waitFor(() => expect(result.current.data?.results[0]?.id).toBe('scope-a-2'));
    expect(new URL(globalThis.fetch.mock.calls[1][0]).searchParams.get('cursor')).toBe('scope-a-cursor');

    act(() => configureV2ApiClient({ getFacilityCode: () => 'SYNTHETIC-B' }));
    await waitFor(() => expect(result.current.data?.results[0]?.id).toBe('scope-b-1'));
    expect(new URL(globalThis.fetch.mock.calls[2][0]).searchParams.has('cursor')).toBe(false);
    expect(result.current.data).toMatchObject({ requested_page: 2, resolved_page: 1, cursor_missing: true });
  });

  it('applies exact filters independently of facility statistics and hides failed counts', async () => {
    let statsUnavailable = false;
    globalThis.fetch.mockImplementation(async (url) => {
      const headers = { 'content-type': 'application/json' };
      if (new URL(url).pathname.endsWith('/stats')) {
        return statsUnavailable
          ? new Response(JSON.stringify({ error: { code: 'audit_statistics_unavailable' } }), { status: 503, headers })
          : new Response(JSON.stringify({ data: v2Statistics }), { status: 200, headers });
      }
      return new Response(
        JSON.stringify({ data: [], page: { limit: 35, has_next: false } }),
        { status: 200, headers },
      );
    });
    const Wrapper = createWrapper(30_000);
    render(
      <Wrapper>
        <MemoryRouter initialEntries={['/admin/audit-logs']}>
          <HelmetProvider>
            <BreadcrumbProvider>
              <AuditLogsPage />
            </BreadcrumbProvider>
          </HelmetProvider>
        </MemoryRouter>
      </Wrapper>,
    );
    await screen.findByText('No audit logs yet');
    expect(await screen.findByText('215')).toBeInTheDocument();
    expect(screen.getByText('Today (UTC)')).toBeInTheDocument();
    expect(screen.getByText('Past 7 days')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();

    const actorId = '00000000-0000-4000-8000-000000000001';
    const actor = screen.getByLabelText('Actor ID');
    const resource = screen.getByLabelText('Resource type');
    const user = userEvent.setup();
    await user.type(actor, actorId);
    await user.type(resource, 'delegation');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await screen.findByText('No matching logs');
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      'http://localhost:8080/api/v2/admin/audit-events/search',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          limit: 35,
          user_id: actorId,
          resource_type: 'delegation',
          ordering: '-timestamp',
        }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Clear', exact: true }));
    expect(actor).toHaveValue('');
    expect(resource).toHaveValue('');
    expect(await screen.findByText('No audit logs yet')).toBeInTheDocument();

    statsUnavailable = true;
    await user.click(screen.getByRole('button', { name: 'Refresh audit logs' }));
    expect(await screen.findByText('Audit statistics unavailable')).toBeInTheDocument();
    expect(screen.queryByText('215')).not.toBeInTheDocument();
    expect(screen.getByText('No audit logs yet')).toBeInTheDocument();
  });

  it('refuses Rust CSV export without a fetch or download', async () => {
    await expect(exportAuditLogs({ search: 'permission' })).rejects.toThrow('Audit export is unavailable.');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(globalThis.URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('preserves the filtered Django export', async () => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' };
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(new Blob(['synthetic CSV']));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      await exportAuditLogs({ category: 'BILLING', resource_type: 'invoice' });
      expect(get).toHaveBeenCalledExactlyOnceWith(
        '/admin/audit-logs/export/?category=BILLING&resource_type=invoice',
        { responseType: 'blob' },
      );
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      get.mockRestore();
      click.mockRestore();
    }
  });
});
