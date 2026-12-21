import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient } from '@/lib/api/v2/client';
import AdminDashboard from './AdminDashboard';
import { dashboardKeys } from '@/hooks/useDashboardQueries';

const session = vi.hoisted(() => ({ user: null }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ facilityCode: 'HMS', user: session.user }) }));
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => children }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/shared/hooks/useAfterInitialPaint', () => ({ useAfterInitialPaint: ({ enabled }) => enabled }));
vi.mock('@/features/dashboards/hooks', async () => ({
  ...await import('@/hooks/useDashboardQueries'),
  useAdminDashboardLiveUpdates: () => ({ isConnected: true }),
  useDashboardModuleGates: () => ({
    hasFeatureMap: true,
    wardsEnabled: true,
    inpatientAdmissionsEnabled: true,
    rostersEnabled: true,
    auditEnabled: true,
    enabledFeatures: [],
    canUse: () => true,
  }),
}));

const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
const generatedAt = '2026-05-12T03:26:23Z';
const waiting = { key: 'waiting_visits', label: 'Waiting Visits', value: 0, feature: 'appointments', permission: 'appointment.view' };

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function snapshot(metrics, meta = {}) {
  return reply({
    data: { id: 'snapshot-id', deployment_profile: 'hospital', generated_at: generatedAt, metrics, navigation: { groups: [] } },
    meta: { generated_at: generatedAt, is_stale: false, refresh_queued: false, ...meta },
  });
}

function Destination() {
  return <output aria-label="Destination">{useLocation().pathname}</output>;
}

function openDashboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}><MemoryRouter><AdminDashboard /><Destination /></MemoryRouter></QueryClientProvider>);
  return client;
}

describe('Rust Admin dashboard evidence', () => {
  beforeEach(() => {
    session.user = { id: 'synthetic-admin', role: 'admin', accessContext: { facility_id: 'facility-1', active_profile: 'hospital', features: ['admin'] } };
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
    vi.stubGlobal('fetch', vi.fn());
    __resetV2ApiClientForTests();
    configureV2ApiClient({ getAccessToken: () => 'synthetic-token', getFacilityCode: () => 'HMS' });
  });

  afterEach(() => {
    __resetV2ApiClientForTests();
    window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
    delete navigator.connection;
    vi.unstubAllGlobals();
  });

  it.each([
    [[], '/settings'],
    [['admin.feature_entitlements.manage'], '/settings/feature-entitlements'],
  ])('opens a registered Settings destination with grants %j', async (capabilities, path) => {
    session.user.adminAccess = { capabilities };
    fetch.mockResolvedValueOnce(snapshot([waiting]));
    openDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('Destination').textContent).toBe(path);
  });

  it('shows an admitted zero and real ward capacity before decorative bars on a slow link', async () => {
    const link = Object.assign(new EventTarget(), { effectiveType: '2g' });
    Object.defineProperty(navigator, 'connection', { configurable: true, value: link });
    fetch.mockResolvedValueOnce(snapshot([waiting]));
    fetch.mockResolvedValueOnce(reply({ data: {
      summary: { ward_count: 1, high_occupancy_wards: 0 },
      wait_time: { median_minutes: 0, p95_minutes: 0 },
      wards: [{ ward_id: 'ward-id', ward_name: 'Synthetic ward', total_beds: 10, occupied_beds: 5, available_beds: 5, occupancy_pct: 50 }],
    } }));
    openDashboard();

    const label = await screen.findByText('Waiting Visits');
    expect(within(label.parentElement).getByText('0')).toBeVisible();
    expect(screen.queryByText('Active Patients')).not.toBeInTheDocument();
    expect(screen.queryByText('Appointment Throughput')).not.toBeInTheDocument();
    expect(screen.queryByText('No critical alerts right now.')).not.toBeInTheDocument();
    expect(screen.queryByText('Workforce')).not.toBeInTheDocument();
    expect(screen.queryByText('Compliance')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand capacity' }));
    expect(await screen.findByText('Synthetic ward')).toBeVisible();
    expect(screen.getByText('0 of 1')).toBeVisible();
    expect(screen.getByText('5/10 occupied, 5 available')).toBeVisible();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    link.effectiveType = '4g';
    act(() => link.dispatchEvent(new Event('change')));
    expect(await screen.findByRole('progressbar')).toBeVisible();
    expect(screen.queryByText('Wait time')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith('http://localhost:8080/api/v2/dashboards/admin-v2/capacity?limit=8', expect.any(Object));
  });

  it.each([
    ['initial', [], { generated_at: null, is_stale: true }, 'Dashboard metrics are not available yet.'],
    ['empty', [], {}, 'No dashboard metrics available.'],
    ['stale', [waiting], { is_stale: true }, 'Dashboard metrics are out of date.'],
  ])('does not show a live value when the snapshot is %s', async (_state, metrics, meta, message) => {
    fetch.mockResolvedValueOnce(snapshot(metrics, meta));
    openDashboard();
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByText('Waiting Visits')).not.toBeInTheDocument();
    expect(screen.queryByText(/A background update was requested/)).not.toBeInTheDocument();
  });

  it('reports a requested refresh without admitting placeholder counts, then accepts fresh metrics', async () => {
    const pending = { generated_at: null, is_stale: true, refresh_queued: true };
    fetch.mockResolvedValueOnce(snapshot([waiting], pending))
      .mockResolvedValueOnce(snapshot([waiting], pending))
      .mockResolvedValueOnce(snapshot([waiting]));
    openDashboard();
    expect(await screen.findByText(/A background update was requested/)).toBeVisible();
    expect(screen.queryByText('Waiting Visits')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Last updated/)).not.toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: 'Refresh dashboard' });
    fireEvent.click(refresh);
    await vi.waitFor(() => expect(refresh).toBeEnabled());
    expect(screen.getByText(/Refresh to check again/)).toBeVisible();
    fireEvent.click(refresh);
    expect(await screen.findByText('Waiting Visits')).toBeVisible();
    expect(screen.queryByText(/A background update was requested/)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('distinguishes a newer projection from the timestamp and values of the last authorized read', async () => {
    fetch.mockResolvedValueOnce(snapshot([waiting]));
    const client = openDashboard();
    const label = await screen.findByText('Waiting Visits');
    const lastUpdate = screen.getByText(/^Last updated/).textContent;
    const query = client.getQueryCache().find({ queryKey: dashboardKeys.adminV2Base(), exact: false, type: 'active' });
    act(() => {
      client.setQueryData(query.queryKey, value => ({
        ...value, meta: { ...value.meta, projection_fresh_at: '2026-05-12T03:26:48Z' },
      }));
    });
    expect(await screen.findByText('Refresh needed')).toBeVisible();
    expect(screen.getByText(/^Last updated/).textContent).toBe(lastUpdate);
    expect(within(label.parentElement).getByText('0')).toBeVisible();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('drops previously admitted values after a refresh is denied', async () => {
    fetch.mockResolvedValueOnce(snapshot([waiting]));
    fetch.mockResolvedValueOnce(reply({ error: { code: 'permission_denied', message: 'Access denied.' } }, 403));
    openDashboard();
    expect(await screen.findByText('Waiting Visits')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh dashboard' }));
    expect(await screen.findByText('Failed to load admin dashboard')).toBeVisible();
    expect(screen.queryByText('Waiting Visits')).not.toBeInTheDocument();
  });
});
