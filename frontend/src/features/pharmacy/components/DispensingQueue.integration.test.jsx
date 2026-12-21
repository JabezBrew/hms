import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { PharmacyQueue } from '@/components/pharmacy/PharmacyQueue';
const originalFetch = globalThis.fetch; const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
const row = { id: 'fulfillment-opaque', patient_id: 'patient-opaque', patient_display_name: 'Synthetic Patient', patient_code: 'SYNTHETIC', medication_name: 'Prescribed product', inventory_item_id: 'stock-opaque', inventory_item_name: 'Actual linked tablets', inventory_item_code: 'TAB-01', inventory_item_unit: 'tablet', dispensing_location_id: 'location-1', frequency: 'prn', dose: 'One dose', route: 'oral', status: 'pending', requested_dose_count: 1, dispensed_dose_count: 0, coverage_start: '2026-10-16T00:00:00Z', coverage_end: '2026-10-17T00:00:00Z', prn_policy: { stock_units_per_dose: 2, stock_unit: 'tablet' } };
const actor = {
  id: 'actor-1', facilityCode: 'HMS',
  accessContext: { facility_id: 'facility-1', active_profile: 'pharmacy-1', features: ['pharmacy'], patient_visibility: ['demographics', 'prescription'] },
  adminAccess: { capabilities: ['pharmacy.dispense', 'patient.demographics.view'] },
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const page = (data, cursor = null) => ({ data, page: { limit: 25, has_next: Boolean(cursor), next_cursor: cursor } });
const uuid = (index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const pharmacist = { ...actor, accessContext: { ...actor.accessContext, features: ['pharmacy', 'inventory'] } };
const safety = {
  patient_id: uuid(41), prescription_id: uuid(42), patient_code: row.patient_code,
  date_of_birth: '1990-06-03', sex: 'female', ward_name: 'Sample ward', bed_label: 'C7',
  weight_kg: 62.3, weight_recorded_at: '2026-04-05T08:31:00Z',
  active_allergies: [{ id: uuid(43), substance: 'Sample allergen', reaction: 'Rash', severity: 'moderate' }],
  order_relevant_medications: [
    { id: uuid(44), status: 'active', medication_name: 'Additional treatment', dose: '5 mg', route: 'oral', frequency: 'daily' },
    { id: uuid(45), status: 'on_hold', medication_name: 'Paused treatment' },
  ],
  allergies_truncated: false, medications_truncated: false,
  prescriber_name: 'Sample prescriber', instructions: 'Sample instructions',
  active_problems: [{ label: 'Excluded condition' }], notes: 'Excluded narrative', billing: 'Excluded charge', labs: 'Excluded result',
};
let safetyResponse;
let client; let locationsFail; let saved; let unknown; let stockReceipt;
beforeEach(() => {
  safetyResponse = safety;
  row.patient_id = safety.patient_id;
  row.prescription_id = safety.prescription_id;
  row.requested_dose_count = 1; row.dispensed_dose_count = 0; row.inventory_item_unit = 'tablet'; row.frequency = 'prn'; row.prn_policy = { stock_units_per_dose: 2, stock_unit: 'tablet' }; row.scheduled_stock_policy = null;
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; __resetV2ApiClientForTests(); configureV2ApiClient({ getAccessToken: () => 'synthetic-token', getFacilityCode: () => 'HMS', canRefreshSession: () => false }); client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 1 } } }); locationsFail = false; saved = false; unknown = false; stockReceipt = {};
  globalThis.fetch = vi.fn(async (url, options) => {
    const parsed = new URL(url); const path = parsed.pathname;
    if (path.endsWith('/clinical/pharmacy-context')) return json({ data: safetyResponse });
    if (path.endsWith('/dispensing-locations')) return locationsFail ? json({ error: { code: 'unavailable', message: 'Locations unavailable' } }, 503) : json(page(parsed.searchParams.get('cursor') ? [{ id: 'location-2', name: 'Ward pharmacy', code: 'WARD' }] : [{ id: 'location-1', name: 'Main pharmacy', code: 'MAIN' }], parsed.searchParams.get('cursor') ? null : 'next-location'));
    if (path.endsWith('/fulfillment-opaque/dispense')) {
      const command = JSON.parse(options.body);
      const replayed = saved;
      saved = true;
      if (unknown) throw new TypeError('Lost supply response');
      const issue_receipt = {
        issue_id: uuid(1), client_request_id: command.client_request_id, location_id: command.location_id,
        recorded_at: '2026-10-16T12:00:00Z', replayed,
        lots: [
          { batch_id: uuid(2), batch_number: 'EARLY-LOT', expires_on: '2026-10-31', quantity: 1, balance_after: 0, stock_movement_id: uuid(3) },
          { batch_id: uuid(4), batch_number: 'LATER-LOT', expires_on: null, quantity: 1, balance_after: 10, stock_movement_id: uuid(5) },
        ],
      };
      return json({ data: { fulfillment: { ...row, status: 'dispensed', dispensed_dose_count: 1 }, dispensed_dose_count: 1, remaining_dose_count: 0,
        issued_stock_quantity: 2, issued_stock_unit: 'tablet', issue_receipt, ...stockReceipt } });
    }
    if (path.endsWith('/dispensing-queue')) return json(page(saved ? [] : [row]));
    throw new Error('Unexpected pharmacy picker test request');
  });
});
afterEach(async () => {
  cleanup();
  // Radix restores focus on the next timer turn. Finish it while this test's
  // jsdom realm still owns the dialog, before another file replaces globals.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  client.clear(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = originalRuntime; __resetV2ApiClientForTests();
});
function tree(user = actor) { return <AuthContext.Provider value={{ user }}><QueryClientProvider client={client}><PharmacyQueue /></QueryClientProvider></AuthContext.Provider>; }
function issues() { return globalThis.fetch.mock.calls.filter(([url, options]) => options.method === 'POST' && new URL(url).pathname.endsWith('/dispense')); }
async function open() { fireEvent.click(await screen.findByRole('button', { name: /^Dispense$/ })); return screen.findByRole('button', { name: /Main pharmacy/ }); }
describe('real queue dispensing with named locations', () => {
  it('avoids a context read without a valid prescription target and never infers absence of allergies', async () => {
    row.prescription_id = 'invalid-selection';
    render(tree());
    const trigger = await screen.findByRole('button', { name: 'Patient' });
    const reads = globalThis.fetch.mock.calls.length;
    fireEvent.click(trigger);
    const context = screen.getByRole('region', { name: 'Patient details' });
    expect(context).toHaveTextContent('Synthetic Patient');
    expect(context).toHaveTextContent('Allergy information unavailable');
    expect(context).not.toHaveTextContent(row.patient_id);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dispense' })).toBeEnabled();
    expect(globalThis.fetch).toHaveBeenCalledTimes(reads);
    fireEvent.click(trigger);
    expect(context).not.toBeInTheDocument();
  });
  it.each([
    { features: ['patients'] },
    { patient_visibility: ['prescription'] },
    { patient_visibility: ['full_clinical'] },
    { patient_visibility: ['demographics'] },
    { capabilities: ['pharmacy.dispense'] },
    { capabilities: ['patient.demographics.view'] },
  ])('drops cached patient identity and safety context immediately on lost proof %#', async ({ capabilities, ...access }) => {
    const limited = { ...pharmacist, accessContext: { ...pharmacist.accessContext, ...access },
      adminAccess: capabilities ? { capabilities } : pharmacist.adminAccess };
    const view = render(tree(limited));
    expect(globalThis.fetch).not.toHaveBeenCalled();
    view.rerender(tree(pharmacist));
    fireEvent.click(await screen.findByRole('button', { name: 'Dispense' }));
    await screen.findByText('Sample allergen');
    const requests = globalThis.fetch.mock.calls.length;
    view.rerender(tree(limited));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(row.patient_display_name);
    expect(document.body).not.toHaveTextContent(row.patient_code);
    expect(document.body).not.toHaveTextContent('Sample allergen');
    expect(globalThis.fetch).toHaveBeenCalledTimes(requests);
  });
  it('allows a granted full-clinical dispenser with demographics', async () => {
    render(tree({ ...pharmacist, accessContext: { ...pharmacist.accessContext, patient_visibility: ['full_clinical', 'demographics'] } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Patient' }));
    expect(await screen.findByText('Sample allergen')).toBeVisible();
  });
  it('requests only the selected order and keeps personal details out of links, titles, query keys and logs', async () => {
    const logs = ['log', 'warn', 'error', 'info', 'debug'].map(method => vi.spyOn(console, method));
    try {
      const { rerender } = render(tree(pharmacist));
      const review = await screen.findByRole('button', { name: 'Dispense' });
      expect(globalThis.fetch.mock.calls.some(([url]) => url.includes('pharmacy-context'))).toBe(false);
      fireEvent.click(review);
      const panel = within(screen.getByRole('dialog'));
      await panel.findByText('Sample allergen');
      const strip = panel.getByRole('region', { name: 'Patient details' });
      for (const text of ['1990-06-03', 'female', 'Sample ward', 'Bed C7', '62.3 kg', 'Rash', 'moderate',
        'Additional treatment', '5 mg', 'On hold', 'Paused treatment', 'Sample prescriber', 'Sample instructions']) {
        expect(strip).toHaveTextContent(text);
      }
      expect(document.body).not.toHaveTextContent('Excluded');
      expect(document.querySelector('a[href*="chronicle"]')).toBeNull();
      const urls = globalThis.fetch.mock.calls.map(([url]) => new URL(url));
      const reads = urls.filter(url => url.pathname.endsWith('/clinical/pharmacy-context'));
      expect(reads).toHaveLength(1);
      expect(reads[0].pathname).toBe(`/api/v2/patients/${row.patient_id}/clinical/pharmacy-context`);
      expect([...reads[0].searchParams]).toEqual([['prescription_id', row.prescription_id]]);
      const queries = client.getQueryCache().getAll();
      expect(JSON.stringify(queries.map(query => query.state.data))).not.toContain('Excluded');
      const keys = JSON.stringify(queries.map(query => query.queryKey));
      expect(keys).not.toContain(row.patient_id);
      expect(keys).not.toContain(row.prescription_id);
      const publicText = JSON.stringify([keys, urls.map(url => decodeURIComponent(url.href)), document.title,
        window.location.href, logs.flatMap(log => log.mock.calls.map(call => call.map(String)))]);
      for (const field of [row.patient_display_name, row.patient_code, safety.date_of_birth, safety.instructions,
        'Sample allergen', 'Additional treatment', 'Sample prescriber']) expect(publicText).not.toContain(field);
      rerender(tree({ ...actor, accessContext: { ...actor.accessContext, features: ['inventory'] } }));
      expect(screen.queryByText('Sample allergen')).not.toBeInTheDocument();
    } finally {
      logs.forEach(log => log.mockRestore());
    }
  });
  it.each([{ patient_id: uuid(99) }, { prescription_id: uuid(99) }, { patient_code: 'Different' }, { active_allergies: null }])(
    'rejects mismatched or incomplete safety context %#', async overrides => {
      safetyResponse = { ...safety, ...overrides };
      render(tree(pharmacist));
      fireEvent.click(await screen.findByRole('button', { name: 'Patient' }));
      await screen.findByRole('button', { name: 'Retry safety check' });
      expect(document.body).not.toHaveTextContent('Additional treatment');
      expect(document.body).not.toHaveTextContent('No allergies listed');
    },
  );
  it('distinguishes an empty allergy list from confirmed absence and flags incomplete medication review', async () => {
    safetyResponse = { ...safety, active_allergies: [], medications_truncated: true };
    render(tree(pharmacist));
    fireEvent.click(await screen.findByRole('button', { name: 'Patient' }));
    await screen.findByText(/No allergies listed. Confirm/);
    expect(screen.getByText(/More medicines recorded/)).toBeVisible();
    expect(document.body).not.toHaveTextContent('No known allergies');
  });
  it('requires explicit bounded location selection and posts linked identity with actual PRN dose basis', async () => {
    render(tree()); const choice = await open(); expect(screen.getByRole('dialog')).toHaveTextContent('Synthetic Patient · SYNTHETIC'); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); expect(screen.getByText('Actual linked tablets')).toBeInTheDocument(); expect(screen.queryByText('stock-opaque')).not.toBeInTheDocument(); expect(screen.queryByLabelText('Location ID')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next locations' })); fireEvent.click(await screen.findByRole('button', { name: /Ward pharmacy/ })); expect(choice).not.toBeInTheDocument(); expect(screen.getByText(/This supply uses 2 tablet/)).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); await screen.findByText('Supply confirmed');
    expect(issues()).toHaveLength(1); expect(JSON.parse(issues()[0][1].body)).toEqual({ item_id: 'stock-opaque', location_id: 'location-2', quantity: 1, client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/), reviewed_stock_policy: { stock_unit: 'tablet', stock_units_per_dose: 2 } });
    expect(screen.getByRole('grid', { name: 'Lots issued' })).toBeInTheDocument();
    expect(screen.getByText('EARLY-LOT')).toBeInTheDocument();
    expect(screen.getByText('LATER-LOT')).toBeInTheDocument();
  });
  it('fails closed on location load error and recovers through explicit refresh', async () => {
    locationsFail = true; render(tree()); fireEvent.click(await screen.findByRole('button', { name: /^Dispense$/ })); await screen.findByText(/Locations could not be loaded/); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); locationsFail = false; fireEvent.click(screen.getByRole('button', { name: 'Retry locations' })); await screen.findByRole('button', { name: /Main pharmacy/ }); expect(issues()).toHaveLength(0);
  });
  it('searches names/codes without putting search text in query keys', async () => {
    render(tree()); await open(); fireEvent.change(screen.getByLabelText('Search dispensing locations'), { target: { value: 'WARD' } }); await waitFor(() => expect(globalThis.fetch.mock.calls.some(([url]) => new URL(url).searchParams.get('search') === 'WARD')).toBe(true)); expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.queryKey))).not.toContain('WARD'); expect(issues()).toHaveLength(0);
  });
  it('aborts the active cursor fetch when the queue is closed', async () => {
    let pendingSignal;
    globalThis.fetch.mockImplementation((url, { signal }) => {
      if (!new URL(url).searchParams.has('cursor')) return Promise.resolve(json(page([row], 'queue-next')));
      pendingSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    });
    const { unmount } = render(tree());
    await waitFor(() => expect(pendingSignal?.aborted).toBe(false));
    expect(screen.queryByRole('button', { name: 'Dispense' })).not.toBeInTheDocument();
    unmount();
    expect(pendingSignal.aborted).toBe(true);
    expect(issues()).toHaveLength(0);
  });
  it('debounces location searches and aborts superseded fetches', async () => {
    render(tree());
    await open();
    const input = screen.getByLabelText('Search dispensing locations');
    const normal = globalThis.fetch.getMockImplementation();
    const searches = [];
    let pendingSignal;
    globalThis.fetch.mockImplementation((url, options) => {
      const search = new URL(url).searchParams.get('search');
      if (search) searches.push(search);
      if (search !== 'WAR') return normal(url, options);
      pendingSignal = options.signal;
      return new Promise((_, reject) => {
        pendingSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    });
    vi.useFakeTimers();
    try {
      fireEvent.change(input, { target: { value: 'WA' } });
      fireEvent.change(input, { target: { value: 'WAR' } });
      await act(() => vi.advanceTimersByTimeAsync(199));
      expect(searches).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(searches).toEqual(['WAR']);
      expect(pendingSignal.aborted).toBe(false);
      fireEvent.change(input, { target: { value: 'WARD' } });
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(pendingSignal.aborted).toBe(true);
      expect(searches).toEqual(['WAR', 'WARD']);
      expect(issues()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps uncertain stock issue locked without automatic retry', async () => {
    unknown = true; render(tree()); fireEvent.click(await open()); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); await screen.findByText('Supply status unknown'); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); expect(issues()).toHaveLength(1);
  });
  it('reopens an unknown issue after the row leaves the queue and sends the identical reviewed request', async () => {
    unknown = true;
    render(tree());
    fireEvent.click(await open());
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' }));
    await screen.findByText('Supply status unknown');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: /^Dispense$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review pending supply' }));
    expect(screen.getByLabelText('Doses to supply')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled();
    unknown = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry unchanged issue' }));
    await screen.findByText('Original supply confirmed');
    expect(issues()).toHaveLength(2);
    expect(issues()[1][1].body).toBe(issues()[0][1].body);
  });
  it('blocks duplicate clicks and pending dismissal until the issue is confirmed', async () => {
    render(tree()); fireEvent.click(await open()); const normal = globalThis.fetch.getMockImplementation(); let finish;
    globalThis.fetch.mockImplementation((url, options) => new URL(url).pathname.endsWith('/dispense') ? new Promise((resolve) => { finish = () => resolve(normal(url, options)); }) : normal(url, options));
    const confirm = screen.getByRole('button', { name: 'Confirm Dispense' }); fireEvent.click(confirm); fireEvent.click(confirm); await screen.findByRole('button', { name: 'Dispensing…' }); fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); expect(screen.getByRole('dialog')).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled(); expect(issues()).toHaveLength(1); finish(); await screen.findByText('Supply confirmed');
  });
  it('blocks supply when the current catalog unit differs from the prescribed PRN basis', async () => {
    row.inventory_item_unit = 'pack'; render(tree()); fireEvent.click(await open()); expect(screen.getByText(/Prescriber review is required before supply/)).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); expect(issues()).toHaveLength(0);
  });
  it.each([{ active_profile: 'pharmacy-2' }, { facility_id: 'facility-2' }])('clears the selected location when authorization scope changes to %j', async (changedScope) => {
    const view = render(tree()); fireEvent.click(await open()); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).not.toBeDisabled(); view.rerender(tree({ ...actor, accessContext: { ...actor.accessContext, ...changedScope } })); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); await open(); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled();
  });
  it('separates scheduled doses from the exact physical stock quantity and saved unit in the confirmed receipt', async () => {
    row.frequency = 'daily'; row.prn_policy = null; row.scheduled_stock_policy = { stock_unit: 'tablet', stock_units_per_dose: 2 }; render(tree()); fireEvent.click(await open()); expect(screen.getByText('Each dose uses 2 tablet of linked stock.')).toBeInTheDocument(); expect(screen.getByText(/This supply uses 2 tablet/)).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); await screen.findByText('Supply confirmed'); expect(screen.getByRole('status')).toHaveTextContent('1 dose supplied'); expect(screen.getByRole('status')).toHaveTextContent('server recorded 2 tablet issued'); expect(JSON.parse(issues()[0][1].body).quantity).toBe(1);
  });
  it('does not infer one stock unit for an old scheduled course with no reviewed policy', async () => {
    row.frequency = 'daily'; row.prn_policy = null; row.scheduled_stock_policy = null; render(tree()); fireEvent.click(await open()); expect(screen.getByText(/saved stock basis is unconfigured/)).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); expect(issues()).toHaveLength(0);
  });
  it.each([{ issued_stock_quantity: 1 }, { issued_stock_unit: 'pack' }, { issued_stock_quantity: undefined }, { issue_receipt: null }])('keeps malformed physical issue evidence unknown (%j)', async (fault) => {
    stockReceipt = fault; render(tree()); fireEvent.click(await open()); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); await screen.findByText('Supply status unknown'); expect(screen.queryByText('Supply confirmed')).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); expect(issues()).toHaveLength(1);
  });
  it('refuses an overflowing scheduled stock calculation before dispatch', async () => {
    row.requested_dose_count = 2; row.frequency = 'daily'; row.prn_policy = null; row.scheduled_stock_policy = { stock_unit: 'tablet', stock_units_per_dose: Number.MAX_SAFE_INTEGER }; render(tree()); fireEvent.click(await open()); fireEvent.change(screen.getByLabelText('Doses to supply'), { target: { value: '2' } }); expect(screen.getByText(/exceeds the supported whole-stock range/)).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Confirm Dispense' })).toBeDisabled(); expect(issues()).toHaveLength(0);
  });

  it('does not confirm matching units returned for a different linked stock item', async () => {
    stockReceipt = { fulfillment: { ...row, inventory_item_id: 'different-stock', status: 'dispensed', dispensed_dose_count: 1 } }; render(tree()); fireEvent.click(await open()); fireEvent.click(screen.getByRole('button', { name: 'Confirm Dispense' })); await screen.findByText('Supply status unknown'); expect(screen.queryByText('Supply confirmed')).not.toBeInTheDocument(); expect(issues()).toHaveLength(1);
  });

});
