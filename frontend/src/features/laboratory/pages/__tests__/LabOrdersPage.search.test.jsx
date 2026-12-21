import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { providerUser } from '@/features/auth/providerUser';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { clockToken, clockNetwork } from '@/features/auth/__tests__/clock-fixtures';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { networkApi } from '@/features/settings/network/api';
import { order } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import LabTechnicianDashboard from '@/components/laboratory/LabTechnicianDashboard';
import LabOrdersPage from '../LabOrdersPage';

vi.mock('@/components/laboratory/LabResultEntrySlideOver', () => ({ LabResultEntrySlideOver: () => null }));
vi.mock('@/components/laboratory/SpecimenCollectionDialog', () => ({ default: () => null }));
vi.mock('@/features/staff/hooks', () => ({ usePractitioners: () => ({ data: [] }) }));
vi.mock('@/components/laboratory', () => ({ LabOrderDetailSlideOver: ({ open, orderId }) => open && <output data-testid="selection">{orderId}</output> }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
let binding, client, user, decision, token;

function RouteState() {
  const location = useLocation();
  return <output data-testid="search-persisted">{String(JSON.stringify(location.state)?.includes('synthetic'))}</output>;
}

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  token = clockToken({ ordinary: true });
  user = providerUser(adaptV2AuthTokenResponse({ data: token }), 'QA28');
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'QA28', canRefreshSession: () => false });
  const { facility_id, active_profile, session_version, permission_version } = user.accessContext;
  const principal = { id: user.id, facility_id, active_profile, session_version, permission_version };
  binding = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), principal, readOwnerValue: JSON.stringify(principal) });
  vi.stubGlobal('fetch', vi.fn(async () => json({ data: clockNetwork() })));
  decision = await networkApi.current();
  binding.update({ confirmed: true, decision });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  binding?.release();
  client.clear();
  __resetV2ApiClientForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

function mount(page = <LabOrdersPage />) {
  const tree = () => (
    <MemoryRouter initialEntries={['/laboratory/orders']}>
      <AuthContext.Provider value={{ user, getAccessToken: () => token.access_token }}>
        <ReadOnlyModeProvider network={{ confirmed: true, decision }}>
          <QueryClientProvider client={client}>
            {page}
            <RouteState />
          </QueryClientProvider>
        </ReadOnlyModeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
  const view = render(tree());
  return { ...view, refresh: () => view.rerender(tree()) };
}

it('debounces one page-one search, keeps the input focused and aborts superseded V2 reads', async () => {
  const reads = [];
  fetch.mockImplementation(async (url, init) => {
    const parsed = new URL(url);
    const isSearch = parsed.pathname.endsWith('/orders/search');
    reads.push({ method: init.method, isSearch, signal: init.signal, privateUrl: parsed.href.includes('synthetic'),
      cursor: isSearch && Boolean(JSON.parse(init.body).cursor) });
    if (isSearch) return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
    const more = !parsed.searchParams.has('cursor');
    return json({ data: more ? [] : [order()], page: { limit: 24, has_next: more, next_cursor: more ? 'second' : null } });
  });
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Go to next page' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Go to previous page' })).toBeEnabled());
  expect(reads).toHaveLength(2);
  const input = await screen.findByRole('searchbox');
  input.focus();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.change(input, { target: { value: 'synthetic' } });
  fireEvent.change(input, { target: { value: 'synthetic filter' } });
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(249));
  expect(reads).toHaveLength(2);
  expect(screen.getByTestId('search-persisted')).toHaveTextContent('false');
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(reads).toHaveLength(3);
  expect(reads[2]).toMatchObject({ method: 'POST', isSearch: true, privateUrl: false, cursor: false });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: 'synthetic replacement' } });
  expect(reads[2].signal.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(reads).toHaveLength(4);
  expect(input).toHaveFocus();
  expect(JSON.stringify(client.getQueryCache().getAll().map(q => q.queryKey))).not.toContain('synthetic');
  view.unmount();
  expect(reads[3].signal.aborted).toBe(true);
});

it('marks cursor counts as lower bounds until the final page and avoids imaginary order fields', async () => {
  fetch.mockImplementation(async url => {
    const more = !new URL(url).searchParams.has('cursor');
    const data = Array.from({ length: more ? 24 : 2 }, (_, i) => ({
      ...order(), specimens: [], id: `28282828-0000-4000-8000-${String(i + (more ? 1 : 25)).padStart(12, '0')}`,
    }));
    return json({ data, page: { limit: 24, has_next: more, next_cursor: more ? 'second' : null } });
  });
  mount();
  await screen.findByRole('table');
  expect(screen.getByText(/25\+ matching orders/)).toBeInTheDocument();
  expect(screen.queryByText('No special prep')).not.toBeInTheDocument();
  expect(screen.queryByText('Ordering Provider')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
  await screen.findByText(/26 matching orders/);
  expect(screen.queryByText('26+')).not.toBeInTheDocument();
});

it('windows oversized order tables while preserving keyboard selection', async () => {
  // Supply the layout measurement jsdom lacks. The TanStack virtualizer is real.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(68);
  const data = Array.from({ length: 80 }, (_, index) => ({
    ...order(),
    id: `28282828-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    order_number: `LAB-${index + 1}`,
    specimens: [],
  }));
  fetch.mockImplementation(async () => json({ data, page: { limit: 80, has_next: false, next_cursor: null } }));
  mount();
  const group = await screen.findByRole('rowgroup');
  const rows = group.querySelectorAll('[data-index]');
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.length).toBeLessThan(40);
  const second = rows[1].querySelector('[role="row"]');
  expect(second).toHaveTextContent('LAB-2');
  fireEvent.keyDown(second, { key: 'Enter' });
  expect(screen.getByTestId('selection')).toHaveTextContent(data[1].id);
});

it('keeps the worklist focused and aborts all superseded order and verification searches', async () => {
  const signals = [];
  fetch.mockImplementation(async (_url, init) => {
    if (init.method === 'POST') {
      signals.push(init.signal);
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }
    return json({ data: [], page: { limit: 24, has_next: false, next_cursor: null } });
  });
  mount(<LabTechnicianDashboard />);
  await screen.findByText('No orders in this category');
  const input = screen.getByLabelText('Search by patient name, MRN, or order number');
  input.focus();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.change(input, { target: { value: 'synthetic' } });
  fireEvent.change(input, { target: { value: 'synthetic filter' } });
  await act(() => vi.advanceTimersByTimeAsync(249));
  expect(signals).toHaveLength(0);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(signals).toHaveLength(4);
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: 'synthetic replacement' } });
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

it('conceals the search and cancels reads on network denial during debounce', async () => {
  fetch.mockImplementation(async () => json({ data: [order()], page: { limit: 24, has_next: false, next_cursor: null } }));
  const view = mount();
  await screen.findByRole('table');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'synthetic' } });
  fetch.mockImplementation(async () => json({ data: { ...clockNetwork(), access_allowed: false, read_only: true } }));
  await act(async () => {
    decision = await networkApi.current();
    binding.update({ confirmed: true, decision });
  });
  view.refresh();
  fetch.mockClear();
  expect(screen.getByRole('alert')).toHaveTextContent('Laboratory records unavailable');
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
