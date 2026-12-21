import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient } from '@/lib/api/v2/client';

import MyPatientsPage from '../MyPatientsPage';

vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));

const originalConfig = window.__HMS_RUNTIME_CONFIG__;
const data = Array.from({ length: 50 }, (_, index) => ({
  id: `item-${index}`,
  display_name: `Record ${index}`,
  patient_code: `CODE-${String(index).padStart(3, '0')}`,
  context_kind: index % 2 === 0 ? 'assigned' : 'recent',
  updated_at: '2026-01-01T00:00:00Z',
}));
let client;

function Selected() {
  const { id } = useParams();
  return <span>{id}</span>;
}

function mount() {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/patients/my-patients']}>
        <Routes>
          <Route path="/patients/my-patients" element={<MyPatientsPage />} />
          <Route path="/patients/:id/*" element={<Selected />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('My Patients local filter', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
    __resetV2ApiClientForTests();
    configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS' });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // jsdom has no row layout. Keep the real window virtualizer and V2 adapter.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(68);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data, page: { limit: 50, has_next: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    __resetV2ApiClientForTests();
    window.__HMS_RUNTIME_CONFIG__ = originalConfig;
  });

  it('windows 50 entries and prevents stale navigation until the final filter settles', async () => {
    mount();
    const first = await screen.findByText('Record 0');
    const visible = () => within(screen.getByRole('rowgroup')).getAllByRole('row').length;
    const initial = visible();
    expect(initial).toBeGreaterThan(0);
    expect(initial).toBeLessThan(40);
    expect(screen.queryByText('Record 49')).not.toBeInTheDocument();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const input = screen.getByPlaceholderText('Filter your patients...');
    input.focus();
    const counts = [];
    for (const value of ['record 4', 'record 40', 'code-049']) {
      fireEvent.change(input, { target: { value } });
      counts.push(visible());
      act(() => vi.advanceTimersByTime(50));
    }
    expect(counts).toEqual([initial, initial, initial]);
    act(() => vi.advanceTimersByTime(199));
    const row = first.closest('[role="row"]');
    const consult = within(row).getByRole('button', { name: 'Consult' });
    expect(row.closest('[inert]')).toHaveAttribute('aria-busy', 'true');
    expect(consult).toBeDisabled();
    fireEvent.click(first);
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.click(consult);
    expect(first).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(input).toHaveFocus();
    expect(visible()).toBe(1);
    expect(screen.getByText('Record 49')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Consult' }));
    expect(screen.getByText('item-49')).toBeInTheDocument();
  });

  it('keeps the patient, MRN and specific context with their action', async () => {
    mount();
    const name = await screen.findByText('Record 0');
    const row = name.closest('[role="row"]');
    expect(screen.getByRole('columnheader', { name: 'Context Updated' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Filter this list by name or MRN' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh my patients' })).toBeVisible();
    expect(name.closest('[data-identity-cell]')).toHaveTextContent('CODE-000');
    expect(within(row).getByText('assigned')).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Consult' })).toBeEnabled();
  });

  it('distinguishes a failed load from an empty list and can refresh', async () => {
    fetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your patient list could not load');
    expect(screen.queryByText('No patients in your list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh my patients' }));
    expect(await screen.findByText('Record 0')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears a settled name filter immediately without replaying pending input', async () => {
    mount();
    await screen.findByText('Record 0');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const input = screen.getByPlaceholderText('Filter your patients...');
    fireEvent.change(input, { target: { value: 'RECORD 49' } });
    act(() => vi.advanceTimersByTime(250));
    expect(screen.getByText('Record 49')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'unmatched' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText('Record 0')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(250));
    fireEvent.keyDown(screen.getByText('Record 0').closest('[role="row"]'), { key: 'Enter' });
    expect(screen.getByText('item-0')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cancels an outstanding context read when the list unmounts', async () => {
    let pending;
    fetch.mockImplementationOnce((_, { signal }) => new Promise((_, reject) => {
      pending = signal;
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const view = mount();
    await waitFor(() => expect(pending?.aborted).toBe(false));
    view.unmount();
    expect(pending.aborted).toBe(true);
  });
});
