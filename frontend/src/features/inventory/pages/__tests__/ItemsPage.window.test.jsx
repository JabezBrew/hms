import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';

import ItemsPage from '../ItemsPage';
import { AuthContext } from '@/lib/auth/AuthContext';

vi.mock('@/features/inventory/hooks', async (original) => ({
  ...(await original()),
  useInventoryCategories: () => ({ data: [] }),
  useSuppliers: () => ({ data: [] }),
}));

const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
let client;
const rows = Array.from({ length: 96 }, (_, index) => ({
  id: `stock-${index}`,
  name: `Product ${index}`,
  sku: `SKU-${index}`,
  total_stock: 120,
  reorder_level: 20,
  unit_price: 2.5,
  unit_of_measure: 'unit',
}));

function catalogResponse(data) {
  return new Response(JSON.stringify({
    data,
    page: { limit: 96, has_next: false, next_cursor: null },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('Inventory item search and windowing', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    __resetV2ApiClientForTests();
    configureV2ApiClient({
      getAccessToken: () => 'synthetic-token',
      getFacilityCode: () => 'HMS',
      canRefreshSession: () => false,
    });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
    __resetV2ApiClientForTests();
  });

  it('only looks up a stock filter label when authorized and drops it on access loss', async () => {
    const id = '77777777-0000-4000-8000-000000000004';
    const requests = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/storage-locations/' + id)) {
        requests.push('label');
        return catalogResponse({ id, name: 'Synthetic stock room' });
      }
      expect(searchParams.get('location')).toBe(id);
      requests.push('rows');
      return catalogResponse([]);
    }));
    const workspace = canRead => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/inventory/items?location=' + id]}>
          <AuthContext.Provider value={{ user: {
            id: 'synthetic-actor',
            adminAccess: { capabilities: canRead ? ['inventory.view', 'patient.demographics.view'] : [] },
            accessContext: { features: ['inventory'], patient_visibility: ['demographics'] },
          } }}>
            <ItemsPage />
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(workspace(true));
    expect(await screen.findByText('Stock at Synthetic stock room')).toBeVisible();
    expect(screen.getByText('0 matching items')).toBeVisible();
    view.rerender(workspace(false));
    expect(await screen.findByText('Filtered by storage location')).toBeVisible();
    expect(screen.queryByText('Stock at Synthetic stock room')).toBeNull();
    expect(requests.filter(request => request === 'label')).toHaveLength(1);
  });

  it('windows a long page and aborts stale searches at fetch without losing input focus', async () => {
    const searches = [];
    let pendingSignal;
    vi.stubGlobal('fetch', vi.fn(async (url, { signal }) => {
      const search = new URL(url).searchParams.get('search');
      if (!search) return catalogResponse(rows);
      searches.push(search);
      if (search === 'Product 9') {
        pendingSignal = signal;
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
      }
      return catalogResponse([rows[95]]);
    }));
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/inventory/items?page_size=96']}>
          <AuthContext.Provider value={{ user: { id: 'synthetic-actor' } }}>
            <ItemsPage />
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const itemName = await screen.findByText('Product 0');
    const identity = itemName.closest('[role=cell]');
    expect(identity).toHaveAttribute('data-identity-cell');
    expect(identity).toHaveTextContent('SKU-0');
    const visibleRows = screen.getAllByRole('row').length - 1;
    expect(visibleRows).toBeGreaterThan(0);
    expect(visibleRows).toBeLessThan(40);
    expect(screen.queryByText('Product 95')).not.toBeInTheDocument();

    vi.useFakeTimers();
    const input = screen.getByPlaceholderText(/search by name, sku/i);
    input.focus();
    fireEvent.change(input, { target: { value: 'Product' } });
    fireEvent.change(input, { target: { value: 'Product 9' } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(searches).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(searches).toEqual(['Product 9']);
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'Product 95' } });
    expect(pendingSignal.aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(300));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(searches).toEqual(['Product 9', 'Product 95']);
    vi.useRealTimers();
    expect(await screen.findByText('Product 95')).toBeInTheDocument();
    expect(screen.queryByText('Product 0')).not.toBeInTheDocument();
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.queryKey))).not.toContain('Product');
  });
});
