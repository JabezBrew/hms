// Actual local review hook/actions/dialog, with explicit access/read-provenance
// seams. These controls do not establish actual factors, patient access or time.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VerificationFlowProvider, ResultVerificationAction, OrderVerificationAction } from '../VerificationFlow';
import { unknown } from '../../ordered-definition/__tests__/fixtures';
import { integrationResult, integrationOrder, integrationIds, orderId } from './integration-fixtures';

const seams = vi.hoisted(() => ({ detail: null, access: null, admitted: new WeakSet(), readResult: vi.fn(), readOrder: vi.fn(), writeResult: vi.fn(), writeOrder: vi.fn(), current: true }));
vi.mock('../../hooks', async original => ({
  ...await original(), useLabOrder: () => ({ data: seams.detail }),
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'synthetic-current-actor' } }) }));
vi.mock('../useVerificationAccess', () => ({ useVerificationAccess: () => seams.access }));
vi.mock('../api', () => ({ verificationApi: { readResult: (...args) => seams.readResult(...args), readOrder: (...args) => seams.readOrder(...args), writeResult: (...args) => seams.writeResult(...args), writeOrder: (...args) => seams.writeOrder(...args) }, currentVerificationRead: value => seams.admitted.has(value), uncertainVerificationFailure: error => error.status !== 403 }));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: () => seams.current }) }));
vi.mock('../../ordered-definition/readScope', () => ({ observationAdmitted: value => Boolean(value && seams.admitted.has(value)), readObservation: async (_scope, read) => { const value = await read(); seams.admitted.add(value); return value; } }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
let client;
function admitted(value) { seams.admitted.add(value); return value; }
function tree(child) { return <MemoryRouter><QueryClientProvider client={client}><VerificationFlowProvider>{child}</VerificationFlowProvider></QueryClientProvider></MemoryRouter>; }
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seams.detail = null;
  seams.access = { scope: 'synthetic-scope', canRead: true, canReview: true, canWrite: true, observation: {} }; seams.current = true; seams.admitted = new WeakSet();
  seams.readResult.mockImplementation(async () => admitted(integrationResult())); seams.readOrder.mockImplementation(async () => admitted(integrationOrder()));
  seams.writeResult.mockResolvedValue({}); seams.writeOrder.mockResolvedValue({ verified_count: 0, message: 'Synthetic count' });
});
afterEach(() => { cleanup(); client.clear(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
it('disables an off-page own-entry whole-order hint while the individually eligible result can be reviewed and verified', async () => {
  const result = admitted(integrationResult({ order_verification_eligibility: 'own_entry' }));
  render(tree(<><OrderVerificationAction orderId={orderId} results={[result]} /><ResultVerificationAction result={result} /></>));
  expect(screen.getByRole('button', { name: 'Verify All' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Verify' })); await screen.findByRole('button', { name: 'Verify Result' });
  expect(seams.readResult).toHaveBeenCalledTimes(1); expect(seams.readOrder).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Verify Result' }));
  await waitFor(() => expect(seams.writeResult).toHaveBeenCalledTimes(1)); expect(seams.readResult).toHaveBeenCalledTimes(2); expect(seams.writeOrder).not.toHaveBeenCalled();
});
it('freshly reads the exact whole order and refuses a newly discovered off-page own entry before submission', async () => {
  const result = admitted(integrationResult()); seams.readOrder.mockResolvedValueOnce(admitted(integrationOrder({ order_verification_eligibility: 'own_entry' })));
  render(tree(<OrderVerificationAction orderId={orderId} results={[result]} />)); fireEvent.click(screen.getByRole('button', { name: 'Verify All' }));
  await screen.findByRole('dialog'); await waitFor(() => expect(seams.readOrder).toHaveBeenCalledWith(orderId, { signal: expect.any(AbortSignal) }));
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Verify All' })).toBeDisabled(); expect(seams.writeOrder).not.toHaveBeenCalled();
  expect(screen.getAllByText(/Another authorized reviewer must verify the whole order/).length).toBeGreaterThan(0);
});
it('uses a second exact order read without collecting unsupported notes or submitting visible result IDs', async () => {
  render(tree(<OrderVerificationAction orderId={orderId} results={[admitted(integrationResult())]} />)); fireEvent.click(screen.getByRole('button', { name: 'Verify All' }));
  const modal = await screen.findByRole('dialog'); await waitFor(() => expect(within(modal).getByRole('button', { name: 'Verify All' })).toBeEnabled());
  expect(within(modal).queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(within(modal).getByRole('button', { name: 'Verify All' }));
  await waitFor(() => expect(seams.writeOrder).toHaveBeenCalledWith(orderId, { verificationNotes: undefined, signal: expect.any(AbortSignal) }));
  expect(seams.readOrder).toHaveBeenCalledTimes(2); expect(seams.writeOrder.mock.calls[0][1]).not.toHaveProperty('result_ids');
});
it('returns focus to the order action after refreshing the review and pressing Escape', async () => {
  render(tree(<main tabIndex={-1}><OrderVerificationAction orderId={orderId} results={[admitted(integrationResult())]} /></main>));
  const opener = screen.getByRole('button', { name: 'Verify All' });
  opener.focus();
  fireEvent.click(opener);
  const modal = await screen.findByRole('dialog');
  const refresh = within(modal).getByRole('button', { name: 'Refresh verification review' });
  await waitFor(() => expect(refresh).toBeEnabled());
  refresh.focus();
  fireEvent.click(refresh);
  await waitFor(() => expect(seams.readOrder).toHaveBeenCalledTimes(2));
  fireEvent.keyDown(modal, { key: 'Escape' });
  await waitFor(() => expect(opener).toHaveFocus());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
it('focuses the main content when a successful refresh removes the result action', async () => {
  const view = render(tree(<main tabIndex={-1}><ResultVerificationAction result={admitted(integrationResult())} /></main>));
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  const modal = await screen.findByRole('dialog');
  const confirm = within(modal).getByRole('button', { name: 'Verify Result' });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await within(modal).findByText(/Verification completed/);
  view.rerender(tree(<main tabIndex={-1}><h1>Lab results</h1></main>));
  fireEvent.click(within(modal).getByText('Close', { selector: 'button' }));
  await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
});
it('retains unknown outcome after dismissal and cannot start another action from refreshed hints', async () => {
  seams.writeResult.mockRejectedValueOnce(new TypeError('Synthetic lost result'));
  render(tree(<main tabIndex={-1}><ResultVerificationAction result={admitted(integrationResult())} /></main>)); fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify Result' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'Verify Result' }));
  await screen.findByText(/The verification outcome is unknown/); fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled(); expect(seams.writeResult).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
});
it('shows criticality only from the fresh result and conceals the read after access loss', async () => {
  seams.readResult.mockResolvedValueOnce(admitted(integrationResult({ is_critical: true })));
  const view = render(tree(<ResultVerificationAction result={admitted(integrationResult())} />)); fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  expect(await screen.findByText('Critical')).toBeVisible();
  expect(screen.getByText('Synthetic recorded test')).toBeVisible();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await act(async () => { seams.access = { ...seams.access, canRead: false, canReview: false, canWrite: false }; view.rerender(tree(<ResultVerificationAction result={admitted(integrationResult())} />)); });
  expect(screen.queryByText('Critical')).not.toBeInTheDocument();
  expect(screen.queryByText('Synthetic recorded test')).not.toBeInTheDocument(); expect(seams.writeResult).not.toHaveBeenCalled();
});
it('leaves the legacy child flow untouched without mounting the Rust verification workspace', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }; render(tree(<button type="button">Existing legacy verification</button>));
  expect(screen.getByRole('button', { name: 'Existing legacy verification' })).toBeEnabled(); expect(seams.readOrder).not.toHaveBeenCalled(); expect(seams.readResult).not.toHaveBeenCalled();
});

it('presents the fresh authorized order identity and included test results before confirmation', async () => {
  const result = integrationResult();
  const order = integrationOrder({
    patient_code: 'SYN-EXACT',
    order_tests: [
      { id: result.id, test: { ordered_definition: result.ordered_definition }, result },
      { id: 'other', test: { name: 'Current only', ordered_definition: unknown() }, result: null },
    ],
  });
  seams.readOrder.mockResolvedValueOnce(admitted(order));
  render(tree(<OrderVerificationAction orderId={orderId} results={[admitted(result)]} />));
  fireEvent.click(screen.getByRole('button', { name: 'Verify All' }));
  const review = within(await screen.findByRole('dialog'));
  expect(await review.findByText('SYN-EXACT')).toBeVisible();
  expect(review.getByText(orderId)).toBeVisible();
  expect(review.getByText('Synthetic recorded test')).toBeVisible();
  expect(review.getByText('4.2 mmol/L')).toBeVisible();
  expect(review.getByText('Pending')).toBeVisible();
  expect(review.getByText('Historical definition not recorded')).toBeVisible();
  expect(review.getByText('Current label: Current only')).toBeVisible();
  expect(review.getByText('No result')).toBeVisible();
  expect(seams.writeOrder).not.toHaveBeenCalled();
});


it.each(['order', 'result', 'mismatched result'])('checks prior values inside the %s verification review', async purpose => {
  const result = admitted(integrationResult({ patient_code: 'SYN-DETAIL', test_id: integrationIds[6], specimen_id: integrationIds[7] }));
  const detail = admitted(integrationOrder({
    patient_id: result.patient_id, patient_code: result.patient_code, priority: 'urgent', ordered_at: '2026-06-11T16:30:00Z',
    patient_context: {
      patient_name: 'Synthetic review', date_of_birth: '2020-10-05', sex: 'male',
      ward_name: null, bed_number: null, clinic_name: 'Synthetic OPD', ordering_clinician: 'Synthetic clinician',
      prior_results: [{ test_id: result.test_id, value: '4.3', unit: 'mmol/L', verified_at: '2026-05-20T12:00:00Z' }],
    },
    specimens: [{ id: result.specimen_id, order_id: result.order_id, patient_id: result.patient_id, specimen_type: 'Synthetic sample', collected_at: '2026-06-11T17:30:00Z' }],
    order_tests: [{ id: integrationIds[5], test_id: result.test_id, test: { ordered_definition: result.ordered_definition },
      result: purpose === 'mismatched result' ? { ...result, id: integrationIds[5] } : result }],
  }));
  seams.detail = detail;
  seams.readOrder.mockResolvedValue(detail);
  seams.readResult.mockResolvedValue(result);
  render(tree(purpose === 'order' ? <OrderVerificationAction orderId={orderId} results={[result]} /> : <ResultVerificationAction result={result} />));
  fireEvent.click(screen.getByRole('button', { name: purpose === 'order' ? 'Verify All' : 'Verify' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('4.2 mmol/L')).toBeVisible();
  if (purpose === 'mismatched result') {
    expect(dialog.queryByText('4.3 mmol/L')).toBeNull();
    expect(dialog.queryByText('Synthetic review')).toBeNull();
    return;
  }
  expect(dialog.getByText('4.3 mmol/L')).toBeVisible();
  expect(dialog.getByText('Synthetic review')).toBeVisible();
  expect(dialog.getByText('Synthetic OPD')).toBeVisible();
  expect(dialog.getByText('Urgent')).toBeVisible();
  expect(dialog.getByText(/Synthetic sample/)).toBeVisible();
  expect(dialog.queryByRole('link')).toBeNull();
});
