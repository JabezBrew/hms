import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/session';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { providerUser } from '@/features/auth/providerUser';
import { token, json, failure, jwtFor } from '@/features/auth/__tests__/fixtures';
import { useInboxCount } from '../useInboxCount';
import { useMarkInboxRead } from '../useInboxQueries';
import * as realtime from '@/hooks/websocket/useRustRealtime';
import CriticalAlertsMonitor from '@/components/dashboard/CriticalAlertsMonitor';
import LoginInboxToaster from '@/features/inbox/components/LoginInboxToaster';
import NotificationCenter from '@/components/layout/NotificationCenter';
import RoleDashboard from '@/features/dashboards/pages/RoleDashboard';
import { setAuthJSON, removeAuthValue } from '@/lib/auth-storage';
import { toast } from 'sonner';
import { clockToken, clockNetwork, issuerNow } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { bindNetworkAccessGuard, currentConfirmedNetworkDecision } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
vi.mock('@/hooks/useWebSocket', () => ({ useNotificationWebSocket: vi.fn() }));
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => <main>{children}</main> }));
vi.mock('sonner', () => { const fn = vi.fn(); fn.warning = vi.fn(); fn.info = vi.fn(); fn.error = vi.fn(); return { toast: fn }; });
vi.mock('@/shared/hooks/usePageVisibility', () => ({ usePageVisibility: () => ({ isPageActive }) }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
const emptyUpcoming = () => json({ as_of: new Date().toISOString(), total: 0, appointments: [] });
let user, raw, client, paths, permitted, isPageActive;
beforeEach(() => {
  __resetV2ApiClientForTests(); sessionStorage.clear(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  raw = token(null, {
    permissions: ['appointment.view', 'appointment.manage', 'patient.demographics.view', 'system.deployment_capabilities.view', 'encounter.manage', 'clinical_documentation.manage', 'referral.manage'],
    features: ['appointments', 'encounters', 'patients', 'referrals'],
    patient_visibility: ['demographics'],
  });
  user = providerUser(adaptV2AuthTokenResponse({ data: raw }), 'HMS'); client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }); paths = []; permitted = false; isPageActive = true;
  configureV2ApiClient({ getAccessToken: () => raw.access_token, getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  vi.stubGlobal('fetch', vi.fn(async url => {
    const path = new URL(url).pathname; paths.push(path);
    if (path.endsWith('/appointments/upcoming')) return emptyUpcoming();
    if (!permitted) return failure('permission_denied', 403);
    if (path.endsWith('/notifications/counts')) return json({ unread: 2, action_required: 0, total: 2 });
    return json([]);
  }));
});
afterEach(() => { cleanup(); client.clear(); __resetV2ApiClientForTests(); sessionStorage.clear(); removeAuthValue('user'); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
let latestCount;
function Count() { latestCount = useInboxCount(); return <p role="status">{latestCount.available === false ? 'Inbox unavailable' : String(latestCount.count)}</p>; }
function tree(children) { return (<QueryClientProvider client={client}><AuthContext.Provider value={{ user, facilityCode: 'HMS', isAuthenticated: true, getAccessToken: () => raw.access_token, refreshAccessToken: vi.fn() }}><MemoryRouter>{children}</MemoryRouter></AuthContext.Provider></QueryClientProvider>); }
function mount(children) { return render(tree(children)); }
it('does not mount optional Rust notification/dashboard reads for an ordinary service-only actor', async () => {
  sessionStorage.setItem('hms.pendingLoginToast', '1'); mount(<><Count /><CriticalAlertsMonitor /><LoginInboxToaster /></>);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
  expect(paths).toEqual([]); expect(screen.getByRole('status')).toHaveTextContent('Inbox unavailable');
});
it('does not classify registration and appointment access as clinical or administrative authority', () => {
  const reception = token(null, { permissions: ['appointment.view', 'patient.demographics.view', 'system.deployment_capabilities.view'] });
  expect(providerUser(adaptV2AuthTokenResponse({ data: reception })).role).toBe('receptionist');
});
it.each(['notification.view', 'dashboards'])('does not offer a notification count when %s alone is supplied', async value => {
  user.adminAccess.capabilities = [value === 'notification.view' ? value : 'patient.demographics.view']; user.accessContext.features = value === 'dashboards' ? [value] : ['appointments']; mount(<Count />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); expect(paths).toEqual([]); expect(screen.getByRole('status')).toHaveTextContent('Inbox unavailable');
});
it('reads a real authorized Rust count only when both current notification permission and dashboards feature exist', async () => {
  permitted = true; user.adminAccess.capabilities.push('notification.view'); user.accessContext.features.push('dashboards'); mount(<Count />);
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2')); expect(paths).toEqual(['/api/v2/notifications/counts']);
});
it.each(['admin.staff.manage', 'system.ops.view'])('preserves actual privileged compatibility classification for %s', permission => {
  const value = token(null, { permissions: [permission] }); expect(providerUser(adaptV2AuthTokenResponse({ data: value }), 'HMS').role).toBe('admin');
});

const pause = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
function grantNotifications() { user.adminAccess.capabilities.push('notification.view'); user.accessContext.features.push('dashboards'); }
function MarkRead() {
  const { mutate } = useMarkInboxRead();
  return <button type="button" onClick={() => mutate('99999999-0000-4000-8000-000000000070')}>Mark read</button>;
}
it('clears the badge after marking the last notification read even when the inbox still contains history', async () => {
  grantNotifications();
  let unread = 1;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/notifications/counts')) return json({ total: 17, unread, action_required: 0 });
    if (options.method === 'POST' && path.endsWith('/read')) {
      unread = 0;
      return json({ read_at: '2026-10-18T10:01:00Z' });
    }
    return failure('unexpected_optional_request', 404);
  });
  mount(<><Count /><MarkRead /></>);
  await waitFor(() => expect(latestCount.count).toBe(1));
  fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
  await waitFor(() => expect(latestCount).toEqual({ available: true, unreadCount: 0, pendingCount: 0, count: 0 }));
});
it.each([
  [{ total: 12, unread: 0, action_required: 2 }, 2],
  [{ total: 1, unread: 1, action_required: 1 }, 1],
  [{ total: 8, unread: 2, action_required: 1 }, 3],
])('limits the badge to unread and actionable items for %j', async (counts, expected) => {
  grantNotifications();
  vi.mocked(fetch).mockImplementation(async () => json(counts));
  mount(<Count />);
  await waitFor(() => expect(latestCount.count).toBe(expected));
});
function Location() { return <p data-testid="location">{useLocation().pathname}</p>; }
it('withholds a cached authorized count immediately after capability loss and isolates its authorization key', async () => {
  permitted = true; grantNotifications(); const view = mount(<Count />);
  await waitFor(() => expect(latestCount.count).toBe(2));
  const oldKey = client.getQueryCache().getAll()[0].queryKey;
  user = { ...user, adminAccess: { ...user.adminAccess, capabilities: ['patient.demographics.view'] } };
  view.rerender(tree(<Count />));
  expect(latestCount).toEqual({ count: null, unreadCount: null, pendingCount: null, available: false });
  await pause(); expect(paths).toEqual(['/api/v2/notifications/counts']);
  expect(JSON.stringify(oldKey)).not.toContain(raw.access_token);
  expect(JSON.stringify(oldKey)).not.toContain(user.id);
  expect(client.getQueryCache().getAll().some(q => JSON.stringify(q.queryKey) !== JSON.stringify(oldKey))).toBe(true);
});
it('keeps an actual denied Rust count unavailable, including after a previous successful value', async () => {
  permitted = true; grantNotifications(); mount(<Count />); await waitFor(() => expect(latestCount.count).toBe(2));
  permitted = false;
  await act(async () => { await client.invalidateQueries({ queryKey: ['inbox'] }); });
  await waitFor(() => expect(latestCount.available).toBe(false));
  expect(latestCount.count).toBeNull(); expect(paths).toEqual(['/api/v2/notifications/counts', '/api/v2/notifications/counts']);
  expect(client.getQueryCache().getAll()[0].state.status).toBe('error');
});
it('does not toast cached unread rows after capability loss', async () => {
  client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
  permitted = true; grantNotifications();
  vi.mocked(fetch).mockImplementation(async url => { paths.push(new URL(url).pathname); if (new URL(url).pathname.endsWith('/counts')) return json({ total: 45, unread: 24 }); return json([{ id: 'synthetic-optional-notification', notification_type: 'referral.submitted', title: 'Synthetic urgent update', priority: 'urgent', created_at: '2026-10-30T00:00:00Z' }]); });
  sessionStorage.setItem('hms.pendingLoginToast', '1'); const view = mount(<LoginInboxToaster />);
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  expect(toast.mock.calls[0][0]).toContain('24 unread');
  view.unmount(); expect(client.getQueryCache().getAll().some(q => q.state.data?.results?.length === 1)).toBe(true); toast.mockClear(); toast.warning.mockClear();
  user = { ...user, adminAccess: { ...user.adminAccess, capabilities: [] } };
  sessionStorage.setItem('hms.pendingLoginToast', '1'); mount(<LoginInboxToaster />); await pause();
  expect(toast).not.toHaveBeenCalled(); expect(toast.warning).not.toHaveBeenCalled(); expect(paths.sort()).toEqual(['/api/v2/notifications', '/api/v2/notifications/counts']);
});
it('offers an unavailable bell without making requests when the actual grants are absent', async () => {
  user.adminAccess.capabilities = ['patient.demographics.view']; mount(<NotificationCenter />); await pause();
  expect(paths).toEqual([]); fireEvent.click(screen.getByRole('button', { name: 'Notifications unavailable' }));
  expect(await screen.findByText('Notifications unavailable with your current access.')).toBeVisible();
  expect(screen.queryByText('No notifications')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Open Inbox' })).not.toBeInTheDocument();
});
it('keeps the authorized appointment preview while withholding notification reads for a service-only doctor', async () => {
  setAuthJSON('user', user); mount(<NotificationCenter />); await pause();
  expect(paths).toEqual(['/api/v2/appointments/upcoming']); expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
});
it('runs authorized notification preview requests and does not turn a denied unread count into zero availability', async () => {
  grantNotifications(); setAuthJSON('user', user);
  vi.mocked(fetch).mockImplementation(async url => {
    const parsed = new URL(url); paths.push(parsed.pathname);
    return parsed.pathname.endsWith('/counts') ? failure('permission_denied', 403) : emptyUpcoming();
  });
  mount(<NotificationCenter />); await waitFor(() => expect(paths).toHaveLength(2));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Notifications unavailable' })).toBeInTheDocument());
  expect(client.getQueryCache().getAll().some(q => q.queryKey[0] === 'inbox' && q.queryKey[1] === 'counts' && q.state.status === 'error')).toBe(true);
});
it.each(['4g', '3g', '2g'])('polls bounded unread previews on %s only while the authorized bell is open and active', async effectiveType => {
  const interval = 30_000;
  vi.stubGlobal('navigator', { connection: { effectiveType }, onLine: true, userAgent: navigator.userAgent });
  grantNotifications();
  setAuthJSON('user', user);
  const requests = [];
  vi.mocked(fetch).mockImplementation(async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/appointments/upcoming')) return emptyUpcoming();
    if (parsed.pathname.endsWith('/notifications/counts')) {
      requests.push('count');
      return json({ unread: 0, total: 0, action_required: 0 });
    }
    if (parsed.pathname.endsWith('/notifications')) {
      requests.push([parsed.searchParams.get('limit'), parsed.searchParams.has('unread_only')]);
    }
    return json([]);
  });
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  try {
    const view = mount(<NotificationCenter />);
    await waitFor(() => expect(requests).toEqual(['count']));
    await act(async () => vi.advanceTimersByTimeAsync(4 * interval));
    expect(requests).toEqual(['count']);

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests.slice(1)).toEqual(expect.arrayContaining([['20', true], 'count']));
    await act(async () => vi.advanceTimersByTimeAsync(interval));
    await waitFor(() => expect(requests).toHaveLength(5));

    isPageActive = false;
    view.rerender(tree(<NotificationCenter />));
    await act(async () => vi.advanceTimersByTimeAsync(4 * interval));
    expect(requests).toHaveLength(5);

    user = { ...user, adminAccess: { ...user.adminAccess, capabilities: ['patient.demographics.view'] } };
    isPageActive = true;
    view.rerender(tree(<NotificationCenter />));
    await act(async () => vi.advanceTimersByTimeAsync(4 * interval));
    expect(requests).toHaveLength(5);
  } finally {
    vi.useRealTimers();
  }
});
it('keeps stock sessions out of notification reads and subscriptions even with older dashboard grants', async () => {
  user.role = 'store_keeper';
  grantNotifications();
  user.adminAccess.capabilities.push('inventory.view', 'dashboard.view');
  user.accessContext.features.push('inventory');
  const subscriptions = vi.spyOn(realtime, 'useRustRealtime').mockImplementation(() => {});
  sessionStorage.setItem('hms.pendingLoginToast', '1');
  mount(<><Count /><NotificationCenter /><LoginInboxToaster /></>);
  await pause();
  expect(paths).toEqual([]);
  expect(latestCount.available).toBe(false);
  expect(subscriptions.mock.calls.some(([, enabled]) => enabled)).toBe(false);
  expect(screen.getByRole('button', { name: 'Notifications unavailable' })).toBeInTheDocument();
});
it.each(['admin', 'store_keeper', 'nurse'])('keeps unprivileged %s out of background clinical alerts even with dashboard grants', async role => {
  user.role = role;
  user.adminAccess.capabilities.push('dashboard.view', 'inventory.view');
  user.accessContext.features.push('dashboards', 'inventory');
  mount(<CriticalAlertsMonitor />);
  await pause();
  expect(paths).toEqual([]);
  expect(toast.warning).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});
it('keeps the legacy inpatient monitor detached in Rust even with broad current authority', async () => {
  user.role = 'doctor';
  user.adminAccess.capabilities = [
    'ward.view', 'ward_board.view_all', 'admission.manage', 'nursing.task.manage',
    'patient.demographics.view',
  ];
  user.accessContext.features = ['wards', 'admissions', 'nursing'];
  user.accessContext.patient_visibility = ['demographics', 'full_clinical'];
  mount(<CriticalAlertsMonitor />);
  await pause();
  expect(paths).toEqual([]);
});
it('does not render the default admin dashboard without current snapshot grants', async () => {
  user.role = 'admin'; mount(<RoleDashboard />); await pause();
  expect(screen.getByRole('heading', { name: 'Dashboard unavailable' })).toBeInTheDocument(); expect(paths).toEqual([]);
});
it('preserves the doctor My Work redirect with appointment authority and without dashboard permission or feature', async () => {
  permitted = true; mount(<><RoleDashboard /><Location /></>);
  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/my-work'));
  expect(paths).not.toContain('/api/v2/dashboards/snapshot');
});
it('preserves legacy count reads and zero defaults without requiring Rust grants', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
  vi.mocked(fetch).mockImplementation(async url => { paths.push(new URL(url, 'http://localhost').pathname); return new Response(JSON.stringify({ unread: 3, action_required: 1, total: 4 }), { status: 200, headers: { 'content-type': 'application/json' } }); });
  mount(<Count />); expect(latestCount.count).toBe(0); await waitFor(() => expect(latestCount.count).toBe(4));
  expect(latestCount.available).toBe(true); expect(paths).toEqual(['/api/notifications/inbox/counts/']);
});


// These controls obtain clock provenance through actual networkApi/current ->
// generated client -> v2Request, then bind that validated decision to its owner.
async function installRealOptionalNetwork(changedActor = false) {
  const permissions = [...user.adminAccess.capabilities], features = [...user.accessContext.features];
  raw = clockToken({ session: changedActor ? '99999999-0000-4000-8000-000000000021' : undefined });
  raw.user.permissions = permissions; raw.user.features = features; raw.user.patient_visibility = ['demographics'];
  if (changedActor) {
    raw.user.id = '99999999-0000-4000-8000-000000000009';
    raw.access_token = jwtFor(raw, { iat: issuerNow / 1000, auth_time: issuerNow / 1000 - 120, exp: issuerNow / 1000 + 600, session_id: '99999999-0000-4000-8000-000000000021' });
  }
  user = providerUser(adaptV2AuthTokenResponse({ data: raw }), 'HMS');
  configureV2ApiClient({ getAccessToken: () => raw.access_token, getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  const binding = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), principal: { id: user.id, facility_id: raw.user.facility_id, active_profile: raw.user.active_profile, session_version: raw.user.session_version, permission_version: raw.user.permission_version } });
  binding.update({ confirmed: true, decision: await networkApi.current() });
  expect(currentOptionalNetwork()).not.toBeNull(); return binding;
}
function currentOptionalNetwork() { return currentConfirmedNetworkDecision(getV2ClientScopeKey(), authorizationIdentity(user)); }
async function refreshRealOptionalNetwork(binding) { await act(async () => { binding.update({ confirmed: true, decision: await networkApi.current() }); }); expect(currentOptionalNetwork()).not.toBeNull(); }
const notificationRow = title => ({ id: '99999999-0000-4000-8000-000000000070', notification_type: 'referral.submitted', title, body: 'Synthetic referral preview', priority: 'normal', read_at: null, created_at: '2026-10-18T10:01:00Z' });

it('refreshes the Inbox badge when the same Rust notification is read from the bell', async () => {
  grantNotifications();
  const row = notificationRow('Referral notification');
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/appointments/upcoming')) return emptyUpcoming();
    if (path.endsWith('/notifications/counts')) return json({ total: 5, unread: row.read_at ? 0 : 1, action_required: 0 });
    if (path.endsWith('/notifications')) return json(row.read_at ? [] : [row]);
    if (options.method === 'POST' && path.endsWith('/read')) {
      row.read_at = '2026-10-18T10:02:00Z';
      return json(row);
    }
    return failure('unexpected_optional_request', 404);
  });
  mount(<><Count /><NotificationCenter /><Location /></>);
  await waitFor(() => expect(latestCount.count).toBe(1));
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 item' }));
  expect(screen.getByRole('button', { name: 'Open Inbox' })).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: /Referral notification/ }));
  expect(screen.getByTestId('location')).toHaveTextContent('/referrals/inbox');
  await waitFor(() => expect(latestCount.count).toBe(0));
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  expect(screen.queryByText('Referral notification')).toBeNull();
  expect(await screen.findByText('No notifications')).toBeVisible();
});

it('real current count403 invalidates its network clock and fresh same-owner clock cannot revive denied cached count before an authorized read', async () => {
  grantNotifications(); let denied = false, pending = null, refreshPending = false;
  vi.mocked(fetch).mockImplementation(async url => {
    const path = new URL(url).pathname; paths.push(path);
    if (path.endsWith('/auth/network-access')) return json(clockNetwork());
    if (path.endsWith('/notifications/counts')) {
      if (refreshPending) return new Promise(resolve => { pending = resolve; });
      return denied ? failure('notification_view_denied', 403) : json({ unread: 2, action_required: 0, total: 2 });
    }
    return failure('unexpected_optional_request', 404);
  });
  const binding = await installRealOptionalNetwork(); mount(<Count />); await waitFor(() => expect(latestCount.count).toBe(2));
  denied = true; await act(async () => { await client.invalidateQueries({ queryKey: ['inbox'] }); });
  await waitFor(() => expect(latestCount.available).toBe(false)); expect(currentOptionalNetwork()).toBeNull();
  const query = client.getQueryCache().getAll().find(q => q.queryKey[0] === 'inbox'); expect(query.state.data.total).toBe(2); expect(query.state.status).toBe('error');
  await refreshRealOptionalNetwork(binding); expect(latestCount.available).toBe(false); expect(latestCount.count).toBeNull();
  denied = false; refreshPending = true; let refresh;
  await act(async () => { refresh = client.invalidateQueries({ queryKey: ['inbox'] }); });
  await waitFor(() => expect(pending).not.toBeNull()); expect(latestCount.available).toBe(false);
  await act(async () => { pending(json({ unread: 5, action_required: 0, total: 5 })); await refresh; });
  await waitFor(() => expect(latestCount.count).toBe(5)); expect(latestCount.available).toBe(true);
});

it('real current notification list403 withholds cached rows through fresh clock observation until a fresh authorized row response', async () => {
  grantNotifications(); let denied = false, fresh = false, pending = null;
  vi.mocked(fetch).mockImplementation(async url => {
    const parsed = new URL(url); paths.push(parsed.pathname);
    if (parsed.pathname.endsWith('/auth/network-access')) return json(clockNetwork());
    if (parsed.pathname.endsWith('/appointments/upcoming')) return emptyUpcoming();
    if (parsed.pathname.endsWith('/notifications/counts')) return json({ unread: 1, total: 1, action_required: 0 });
    if (parsed.pathname.endsWith('/notifications')) {
      if (fresh) return new Promise(resolve => { pending = resolve; });
      return denied ? failure('notification_view_denied', 403) : json([notificationRow('Synthetic cached row')]);
    }
    return failure('unexpected_optional_request', 404);
  });
  const binding = await installRealOptionalNetwork(); setAuthJSON('user', user); mount(<NotificationCenter />);
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' })); await screen.findByText(/Synthetic cached row/);
  denied = true; await act(async () => { await client.invalidateQueries({ queryKey: ['inbox', 'list'] }); });
  await waitFor(() => expect(screen.queryByText(/Synthetic cached row/)).not.toBeInTheDocument()); expect(currentOptionalNetwork()).toBeNull();
  const query = client.getQueryCache().getAll().find(q => q.queryKey[0] === 'inbox' && q.queryKey[1] === 'list'); expect(query.state.data.results[0].title).toBe('Synthetic cached row'); expect(query.state.status).toBe('error');
  await refreshRealOptionalNetwork(binding); expect(screen.queryByText(/Synthetic cached row/)).not.toBeInTheDocument();
  expect(screen.getByText('Notifications unavailable with your current access.')).toBeVisible();
  denied = false; fresh = true; let refresh;
  await act(async () => { refresh = client.invalidateQueries({ queryKey: ['inbox', 'list'] }); });
  await waitFor(() => expect(pending).not.toBeNull()); expect(screen.queryByText(/Synthetic cached row/)).not.toBeInTheDocument();
  await act(async () => { pending(json([notificationRow('Synthetic freshly authorized row')])); await refresh; });
  await screen.findByText(/Synthetic freshly authorized row/); expect(screen.queryByText('Notifications unavailable with your current access.')).not.toBeInTheDocument();
});

it('a late old actor count403 cannot hide the new actor authorized count or invalidate its real network clock', async () => {
  grantNotifications(); let oldPending = null, deferOld = false, freshActor = false;
  vi.mocked(fetch).mockImplementation(async url => {
    const path = new URL(url).pathname; paths.push(path);
    if (path.endsWith('/auth/network-access')) return json(clockNetwork());
    if (path.endsWith('/notifications/counts')) {
      if (deferOld && !freshActor) return new Promise(resolve => { oldPending = resolve; });
      return json({ unread: freshActor ? 8 : 2, action_required: 0, total: freshActor ? 8 : 2 });
    }
    return failure('unexpected_optional_request', 404);
  });
  await installRealOptionalNetwork(); const oldView = mount(<Count />); await waitFor(() => expect(latestCount.count).toBe(2));
  deferOld = true; let oldRefresh; await act(async () => { oldRefresh = client.invalidateQueries({ queryKey: ['inbox'] }); });
  await waitFor(() => expect(oldPending).not.toBeNull()); const oldActor = user.id; oldView.unmount(); freshActor = true;
  await installRealOptionalNetwork(true); expect(user.id).not.toBe(oldActor); mount(<Count />); await waitFor(() => expect(latestCount.count).toBe(8));
  await act(async () => { oldPending(failure('old_actor_denied', 403)); await oldRefresh; });
  expect(latestCount.count).toBe(8); expect(latestCount.available).toBe(true); expect(currentOptionalNetwork()).not.toBeNull();
});

it('a cancelled old request403 cannot hide a newer authorized count for the same actor and real network clock', async () => {
  grantNotifications(); let pending = null, deferOld = false, fresh = false;
  vi.mocked(fetch).mockImplementation(async url => {
    const path = new URL(url).pathname; paths.push(path);
    if (path.endsWith('/auth/network-access')) return json(clockNetwork());
    if (path.endsWith('/notifications/counts')) {
      if (deferOld && !fresh) return new Promise(resolve => { pending = resolve; });
      return json({ unread: fresh ? 6 : 2, action_required: 0, total: fresh ? 6 : 2 });
    }
    return failure('unexpected_optional_request', 404);
  });
  await installRealOptionalNetwork(); mount(<Count />); await waitFor(() => expect(latestCount.count).toBe(2));
  deferOld = true; let oldRefresh; await act(async () => { oldRefresh = client.invalidateQueries({ queryKey: ['inbox'] }); });
  await waitFor(() => expect(pending).not.toBeNull()); await act(async () => { await client.cancelQueries({ queryKey: ['inbox'] }); });
  fresh = true; await act(async () => { await client.invalidateQueries({ queryKey: ['inbox'] }); }); await waitFor(() => expect(latestCount.count).toBe(6));
  await act(async () => { pending(failure('cancelled_old_request_denied', 403)); await oldRefresh; });
  expect(latestCount.count).toBe(6); expect(latestCount.available).toBe(true); expect(currentOptionalNetwork()).not.toBeNull();
});

it('replaces the in-flight open referral preview and count when a hint arrives', async () => {
  grantNotifications();
  setAuthJSON('user', user);
  const socket = vi.spyOn(realtime, 'useRustRealtime').mockReturnValue(true);
  const pending = [];
  let calls = 0;
  vi.mocked(fetch).mockImplementation(async (url, { signal }) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/appointments/upcoming')) return emptyUpcoming();
    const counts = path.endsWith('/notifications/counts');
    calls++;
    if (calls <= 2) return json(counts ? { total: 0, unread: 0 } : []);
    if (calls <= 4) {
      const stale = Promise.withResolvers();
      pending.push({ signal, resolve: stale.resolve });
      return stale.promise;
    }
    return json(counts ? { total: 1, unread: 1 } : [notificationRow('Updated referral')]);
  });
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  try {
    mount(<NotificationCenter />);
    await waitFor(() => expect(calls).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    await waitFor(() => expect(calls).toBe(2));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(pending).toHaveLength(2);
    const [, enabled, refresh] = socket.mock.calls.find(([kind]) => kind === 'notifications');
    expect(enabled).toBe(true);
    act(refresh);
    await screen.findByText(/Updated referral/);
    expect(calls).toBe(6);
    await act(async () => {
      for (const item of pending) {
        expect(item.signal.aborted).toBe(true);
        item.resolve(json([]));
      }
    });
    expect(screen.getByText(/Updated referral/)).toBeVisible();
    const query = client.getQueryCache().getAll().find(q => q.isActive() && q.queryKey[0] === 'inbox' && q.queryKey[1] === 'counts');
    expect(query.state.data.unread).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the server total when only five appointments fit and separates unread messages', async () => {
  grantNotifications();
  const appointments = Array.from({ length: 5 }, (_, index) => ({
    id: 'booking-' + index,
    patient_display_name: 'Synthetic booking ' + index,
    starts_at: '2035-01-01T0' + (index + 1) + ':00:00Z',
    appointment_type_name: 'Review',
  }));
  vi.mocked(fetch).mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/appointments/upcoming')) return json({ total: 8, as_of: '2035-01-01T00:00:00Z', appointments });
    if (path.endsWith('/notifications/counts')) return json({ unread: 1, total: 19, action_required: 0 });
    if (path.endsWith('/notifications')) return json([{ ...notificationRow('Unread update'), notification_type: 'system' }]);
    return failure('unexpected_optional_request', 404);
  });
  mount(<><NotificationCenter /><Location /></>);
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 9 items' }));
  await screen.findByText('Unread update');
  const rows = screen.getAllByRole('button', { name: /Synthetic booking/ });
  expect(rows).toHaveLength(5);
  rows.forEach((row, index) => expect(row).toHaveTextContent('Synthetic booking ' + index));
  expect(screen.getByRole('region', { name: 'Upcoming appointments' })).toHaveTextContent('8');
  expect(screen.getByRole('region', { name: 'Unread messages' })).toHaveTextContent('1');
  fireEvent.click(rows[0]);
  expect(screen.getByTestId('location')).toHaveTextContent('/appointments/booking-0');
});

it('removes a starting appointment and decrements the bell before a slow replacement request finishes', async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  vi.mocked(fetch).mockImplementation(async () => {
    calls += 1;
    if (calls > 1) return pending.promise;
    return json({
      as_of: '2035-01-01T00:00:00Z', total: 2,
      appointments: [
        { id: 'first', patient_display_name: 'Starting now', starts_at: '2035-01-01T00:00:01Z' },
        { id: 'second', patient_display_name: 'Later booking', starts_at: '2035-01-01T04:00:00Z' },
      ],
    });
  });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    mount(<NotificationCenter />);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    fireEvent.click(screen.getByRole('button', { name: 'Notifications, 2 items' }));
    expect(screen.getByText('Starting now')).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(calls).toBe(2);
    expect(screen.queryByText('Starting now')).toBeNull();
    expect(screen.getByText('Later booking')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Notifications, 1 item' })).toBeVisible();
    await act(async () => {
      pending.resolve(emptyUpcoming());
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText('No notifications')).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it('never uses a facility schedule as a fallback for a receptionist', async () => {
  user.role = 'receptionist';
  mount(<NotificationCenter />);
  await pause();
  expect(paths).toEqual([]);
});
