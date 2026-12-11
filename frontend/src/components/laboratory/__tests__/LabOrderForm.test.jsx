import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { laboratoryApi } from '@/features/laboratory/api';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { ids, order } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import LabOrderForm from '../LabOrderForm';

vi.mock('@/features/onboarding', () => ({ emitOnboardingEvent: vi.fn() }));

const patient = { id: ids[1], name: 'Synthetic patient' };
const encounter = { id: ids[5] };
const panel = { id: ids[6], name: 'Synthetic panel', is_active: true };
const page = { limit: 100, has_next: false, next_cursor: null };
const savedOrder = { ...order(), encounter_id: encounter.id, status: 'ordered' };
let runtime, harness;

beforeEach(() => { runtime = window.__HMS_RUNTIME_CONFIG__; });
afterEach(() => {
  cleanup();
  harness?.dispose();
  harness = null;
  vi.restoreAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function reviewOrder() {
  fireEvent.click(await screen.findByRole('checkbox', { name: /Synthetic panel panel/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.change(screen.getByLabelText(/Indication/), { target: { value: 'Synthetic indication' } });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
}

async function rustForm(onPlacement, selectedEncounter = encounter) {
  const writes = [];
  harness = await createClockHarness((url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/test-catalog')) return json([], page);
    if (path.endsWith('/panels')) return json([panel], page);
    if (options.method === 'POST' && path.endsWith('/orders')) {
      writes.push(JSON.parse(options.body));
      return onPlacement();
    }
    throw new Error('Unexpected request in synthetic lab order fixture');
  });
  const onOrderCreated = vi.fn(), onClose = vi.fn();
  const view = render(<LabOrderForm open patient={patient} encounter={selectedEncounter} onOrderCreated={onOrderCreated} onClose={onClose} />, { wrapper: harness.Wrapper });
  await reviewOrder();
  return { view, writes, onOrderCreated, onClose };
}

it('places a Rust laboratory order with one write, using the selected encounter', async () => {
  const { writes, onOrderCreated, onClose } = await rustForm(() => json(savedOrder));
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  await waitFor(() => expect(onOrderCreated).toHaveBeenCalledOnce());
  expect(writes).toEqual([expect.objectContaining({ patient_id: patient.id, encounter_id: encounter.id, panel_ids: [panel.id] })]);
  expect(onClose).toHaveBeenCalledOnce();
  expect(harness.fetchMock.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

it('leaves the encounter absent when placing an unlinked order', async () => {
  const { writes, onOrderCreated } = await rustForm(() => json({ ...savedOrder, encounter_id: null }), null);
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  await waitFor(() => expect(onOrderCreated).toHaveBeenCalledOnce());
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toHaveProperty('encounter_id');
});

it('permits a new attempt after a definitive placement refusal', async () => {
  let attempts = 0;
  const { writes, onOrderCreated } = await rustForm(() => {
    if (++attempts > 1) return json(savedOrder);
    return new Response(JSON.stringify({ error: { code: 'laboratory_order_blocked', message: 'Synthetic refusal' } }), {
      status: 409, headers: { 'content-type': 'application/json' },
    });
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit Order' })).toBeEnabled());
  expect(onOrderCreated).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  await waitFor(() => expect(onOrderCreated).toHaveBeenCalledOnce());
  expect(writes).toHaveLength(2);
});

it.each([
  ['network failure', () => { throw new Error('Synthetic lost response'); }],
  ['server failure', () => new Response(JSON.stringify({ error: { code: 'internal', message: 'Synthetic failure' } }), { status: 500, headers: { 'content-type': 'application/json' } })],
  ['malformed success', () => json({ ...savedOrder, order_tests: undefined })],
])('blocks a second placement after %s', async (_, respond) => {
  const { writes, onOrderCreated, onClose } = await rustForm(respond);
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  await screen.findByText(/Order placement could not be confirmed/);
  expect(screen.getByRole('button', { name: 'Submit Order' })).toBeDisabled();
  expect(writes).toHaveLength(1);
  expect(onOrderCreated).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('does not publish a placement result after switching encounters', async () => {
  let finish;
  const { view, writes, onOrderCreated, onClose } = await rustForm(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  view.rerender(<LabOrderForm open patient={patient} encounter={{ id: ids[7] }} onOrderCreated={onOrderCreated} onClose={onClose} />);
  await act(async () => { finish(json(savedOrder)); });
  expect(onOrderCreated).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(harness.fetchMock.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

it.each(['draft', 'ordered'])('checks the exact saved legacy %s before recovering submission', async status => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' };
  vi.spyOn(laboratoryApi, 'getLabTests').mockResolvedValue([]);
  vi.spyOn(laboratoryApi, 'getLabPanels').mockResolvedValue([panel]);
  const draft = { id: ids[0], patient: patient.id, encounter: encounter.id, status: 'draft', order_number: 'SYNTHETIC-ORDER' };
  const create = vi.spyOn(laboratoryApi, 'createLabOrder').mockResolvedValue(draft);
  const submit = vi.spyOn(laboratoryApi, 'submitLabOrder').mockRejectedValueOnce(new Error('Synthetic lost submit response')).mockResolvedValue({ ...draft, status: 'ordered' });
  const read = vi.spyOn(laboratoryApi, 'getLabOrder').mockResolvedValue({ ...draft, status });
  const onOrderCreated = vi.fn();
  const client = new QueryClient();
  render(<AuthContext.Provider value={{ user: { id: ids[0] } }}><QueryClientProvider client={client}>
    <LabOrderForm open patient={patient} encounter={encounter} onOrderCreated={onOrderCreated} onClose={vi.fn()} />
  </QueryClientProvider></AuthContext.Provider>);
  await reviewOrder();
  fireEvent.click(screen.getByRole('button', { name: 'Submit Order' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry submission' }));
  await waitFor(() => expect(onOrderCreated).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledExactlyOnceWith(draft.id);
  expect(submit.mock.calls).toEqual(status === 'draft' ? [[draft.id], [draft.id]] : [[draft.id]]);
});
