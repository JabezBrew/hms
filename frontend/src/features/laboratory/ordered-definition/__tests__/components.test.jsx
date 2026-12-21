// Planned component controls only, UNRUN. Hook/write doubles do not prove native
// persistence, live auth, keyboard viewport or scope-admission behavior.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OrderedDefinitionDetails } from '../components/OrderedDefinitionDetails';
import { readObservation } from '../readScope';
import { LabResultEntrySlideOver } from '@/components/laboratory/LabResultEntrySlideOver';
import { captured, ids, unknown, order } from './fixtures';

const doubles = vi.hoisted(() => ({ detail: null, mutateAsync: vi.fn(), getLabOrder: vi.fn(), lease: { isCurrent: () => true } }));
vi.mock('@/features/laboratory/hooks', () => ({ useLabOrder: () => ({ data: doubles.detail }), useBulkCreateLabResults: () => ({ mutateAsync: doubles.mutateAsync, isPending: false }) }));
vi.mock('@/lib/api/laboratory', () => ({ laboratoryApi: { getLabOrder: doubles.getLabOrder } }));
vi.mock('../readScope', async importOriginal => ({ ...(await importOriginal()), useObservationScope: () => ({ rust: true, readReady: true, requestScope: 'synthetic-component-scope', lifetimeScope: 'synthetic-component-lifetime', capture: () => doubles.lease }) }));
vi.mock('@/shared/hooks/useScopedNotifications', async importOriginal => ({ ...(await importOriginal()), useScopedNotifications: () => () => doubles.lease }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  doubles.getLabOrder.mockReset();
  doubles.mutateAsync.mockReset().mockResolvedValue({});
});
afterEach(() => { cleanup(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

it('distinguishes actual recording time, unknown/current reference and explicit nullable/blank facts', () => {
  const view = render(<OrderedDefinitionDetails definition={captured({ name: '', category: null, result_unit: '', specimen_type: 'x'.repeat(2048) })} />);
  fireEvent.click(screen.getByText('Definition recorded with order'));
  expect(screen.getByText('Not recorded')).toBeInTheDocument();
  expect(screen.getAllByText('Blank text')).toHaveLength(2);
  expect(view.container.querySelector('time').dateTime).toBe(captured().captured_at);
  expect(screen.queryByText(/effective/i)).not.toBeInTheDocument();
  view.rerender(<OrderedDefinitionDetails definition={unknown()} currentLabel="Synthetic current label" />);
  expect(screen.getByText('Historical definition not recorded')).toBeInTheDocument();
  expect(screen.getByText('Current label: Synthetic current label')).toBeInTheDocument();
  expect(view.container.querySelector('time')).toBeNull();
});
async function entry(definition = captured(), overrides = {}) {
  const observed = await readObservation({ rust: true, capture: () => doubles.lease }, async () => ({ ...order(definition), ...overrides }));
  doubles.getLabOrder.mockResolvedValue(structuredClone(observed));
  render(<LabResultEntrySlideOver open order={observed} specimen={observed.specimens[0]} onClose={vi.fn()} />);
  return observed;
}
it('requires deliberate unit review, accepts an edited actual unit, and never submits an inferred assessment', async () => {
  await entry();
  expect(screen.getByRole('dialog', { name: 'Enter Lab Results' })).not.toHaveAttribute('aria-modal', 'true');
  expect(screen.getByLabelText(/Result value for/)).toHaveFocus();
  fireEvent.change(screen.getByLabelText(/Result value for/), { target: { value: '12' } });
  const unit = screen.getByLabelText(/Entered unit for/); expect(unit).toHaveValue('recorded-unit');
  fireEvent.change(unit, { target: { value: 'actually-entered-unit' } });
  expect(screen.getByRole('button', { name: /Save 1 Result/ })).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  fireEvent.click(screen.getByRole('button', { name: /Save 1 Result/ }));
  await waitFor(() => expect(doubles.mutateAsync).toHaveBeenCalledTimes(1));
  const [body] = doubles.mutateAsync.mock.calls[0];
  expect(body.results[0].unit).toBe('actually-entered-unit');
  expect(body.results[0]).not.toHaveProperty('flag'); expect(body.results[0]).not.toHaveProperty('reference_low');
  expect(screen.queryByText('Normal')).not.toBeInTheDocument();
});
it('returns from the queue to the same unsubmitted result with its unit review intact', async () => {
  await entry();
  const value = screen.getByLabelText(/Result value for/);
  fireEvent.change(value, { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  fireEvent.click(screen.getByRole('button', { name: 'View queue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Return to results' }));
  expect(screen.getByLabelText(/Result value for/)).toBe(value);
  expect(value).toHaveValue('12');
  expect(screen.getByLabelText('Entered unit reviewed')).toBeChecked();
  expect(doubles.mutateAsync).not.toHaveBeenCalled();
});

it('does not prefill an unknown order from its current catalog alias and permits a reviewed nullable entered unit', async () => {
  await entry(unknown());
  expect(screen.queryByLabelText(/Entered unit for/)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Record a unit')).not.toBeChecked();
  fireEvent.change(screen.getByLabelText(/Result value for/), { target: { value: 'negative' } });
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  fireEvent.click(screen.getByRole('button', { name: /Save 1 Result/ }));
  await waitFor(() => expect(doubles.mutateAsync).toHaveBeenCalledTimes(1));
  expect(doubles.mutateAsync.mock.calls[0][0].results[0].unit).toBeNull();
});
it('locks a malformed-success unknown outcome against a second business submission', async () => {
  doubles.mutateAsync.mockRejectedValueOnce({ data: { error: { code: 'write_response_unconfirmed' } } });
  await entry();
  fireEvent.change(screen.getByLabelText(/Result value for/), { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save 1 Result/ })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Results may already be saved');
  expect(screen.getByRole('button', { name: /Save 1 Result/ })).toBeDisabled();
  expect(doubles.mutateAsync).toHaveBeenCalledTimes(1);
});

it('requires an explicit choice between current same-order specimens and saves the chosen ID', async () => {
  const [first] = order().specimens;
  const second = { ...first, id: ids[5], status: 'received' };
  await entry(captured(), { specimens: [
    first,
    second,
    { ...first, id: ids[6], order_id: ids[7] },
    { ...first, id: ids[7], status: 'rejected' },
  ] });
  expect(screen.queryByLabelText(/Result value for/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save Results' })).toBeDisabled();
  const choose = screen.getByRole('button', { name: 'Select a specimen Specimen' });
  const user = userEvent.setup();
  await user.click(choose);
  expect(screen.getAllByRole('option')).toHaveLength(2);
  await user.click(screen.getByRole('option', { name: new RegExp(second.id) }));
  fireEvent.change(screen.getByLabelText(/Result value for/), { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  expect(choose).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Save 1 Result/ }));
  await waitFor(() => expect(doubles.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ order_id: ids[0], specimen_id: second.id })));
  expect(doubles.getLabOrder).toHaveBeenCalledWith(ids[0], { signal: expect.any(AbortSignal) });
});

it.each(['rejected', 'foreign patient', 'new specimen'])('blocks a result when the exact recheck finds a %s', async (change) => {
  const observed = await entry();
  const [first] = observed.specimens;
  const specimens = {
    rejected: [{ ...first, status: 'rejected' }],
    'foreign patient': [{ ...first, patient_id: ids[5] }],
    'new specimen': [first, { ...first, id: ids[5] }],
  }[change];
  doubles.getLabOrder.mockResolvedValue({ ...observed, specimens });
  fireEvent.change(screen.getByLabelText(/Result value for/), { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  fireEvent.click(screen.getByRole('button', { name: /Save 1 Result/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The order or its specimens changed');
  expect(doubles.mutateAsync).not.toHaveBeenCalled();
});

it('binds worklist delta checks to catalog test IDs, including when names match and the row IDs differ', async () => {
  const first = order();
  first.order_tests[0].id = ids[5];
  first.order_tests.push({ ...first.order_tests[0], id: ids[6], test_id: ids[7], test: { ...first.order_tests[0].test, id: ids[7] } });
  const scope = { rust: true, capture: () => doubles.lease };
  const row = await readObservation(scope, async () => first);
  const context = {
    patient_name: 'Synthetic outpatient', date_of_birth: '2026-04-21', sex: 'male',
    clinic_name: 'Synthetic clinic', ward_name: null, bed_number: null, ordering_clinician: 'Synthetic requester',
    prior_results: [{ test_id: ids[7], value: '7.0', unit: 'mg/L', verified_at: '2026-04-28T07:00:00Z' }],
  };
  doubles.detail = await readObservation(scope, async () => ({
    ...row, patient_name: context.patient_name, patient_mrn: row.patient_code, patient_context: context, clinical_notes: 'Synthetic order indication',
  }));
  const editor = () => <LabResultEntrySlideOver fromWorklist open order={row} onClose={vi.fn()} />;
  const view = render(editor());
  const dialog = screen.getByRole('dialog', { name: 'Enter Lab Results' });
  expect(dialog).toHaveTextContent('Synthetic outpatient');
  expect(dialog).toHaveTextContent('10 days at order');
  expect(dialog).toHaveTextContent('Synthetic clinic');
  expect(dialog).toHaveTextContent('Synthetic order indication');
  expect(dialog).not.toHaveTextContent('Bed');
  const fields = screen.getAllByLabelText(/Result value for/);
  expect(fields[0].parentElement.parentElement).toHaveTextContent('No previous verified result available');
  expect(fields[1].parentElement.parentElement).toHaveTextContent('Previous verified 7.0 mg/L');
  expect(screen.queryByRole('link')).toBeNull();

  fireEvent.change(fields[1], { target: { value: '8.0' } });
  doubles.detail = await readObservation(scope, async () => ({ ...doubles.detail, patient_id: ids[6] }));
  view.rerender(editor());
  expect(dialog).not.toHaveTextContent('Synthetic outpatient');
  expect(dialog).not.toHaveTextContent('7.0 mg/L');
  expect(fields[1]).toHaveValue('8.0');
});
