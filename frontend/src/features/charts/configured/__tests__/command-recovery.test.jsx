import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChartCommandRecovery } from '../ChartCommandRecovery';
import { chartApi } from '../api';
import {
  assertExactWriteRecoveryReviewCurrent,
  configuredChartCommandRecoveryCandidate,
  getWriteUncertaintySnapshot,
} from '@/lib/api/v2/writeUncertainty';

const ids = Array.from({ length: 5 }, (_, index) =>
  '951ac379-0000-4000-8000-' + String(index + 1).padStart(12, '0'));
const [actor, patient, assignment, requestId, template] = ids;
const scope = 'synthetic-current-scope';
const entry = { id: 'synthetic-marker', reviewed: true };
const candidate = { requestId, kinds: ['assignment', 'observation'], entryId: entry.id };

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: actor } }) }));
vi.mock('@/lib/api/v2/client', () => ({ getV2ClientScopeKey: () => scope }));
vi.mock('@/lib/api/v2/writeUncertainty', () => ({
  assertExactWriteRecoveryReviewCurrent: vi.fn(),
  configuredChartCommandRecoveryCandidate: vi.fn(),
  getWriteUncertaintySnapshot: vi.fn(),
  subscribeWriteUncertainty: () => () => {},
}));
vi.mock('../api', () => ({
  chartApi: { originalCommand: vi.fn() },
  configuredChartKeys: (...parts) => ['configured-charts', ...parts],
}));

const time = '2026-12-10T08:15:00Z';
const values = { intake: { kind: 'number', value: 50 } };
const original = {
  data: {
    client_request_id: requestId, patient_id: patient, assignment_id: assignment,
    actor_user_id: actor, recorded_at: time,
    command: {
      kind: 'observation',
      reviewed_input: { client_request_id: requestId, assignment_version: 2, measured_at: time, values },
      result: { id: requestId, assignment_id: assignment, measured_at: time, values, critical_fields: [] },
      template: { id: template, version: 1, schema: { title: 'Synthetic intake chart', fields: [
        { key: 'intake', label: 'Intake', rule: { kind: 'numeric', bounds: { unit: 'mL' } } },
      ] } },
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  getWriteUncertaintySnapshot.mockReturnValue({ entries: [entry], unavailable: false });
  configuredChartCommandRecoveryCandidate.mockResolvedValue(candidate);
});

it('conceals a discontinuation reason until the original command has a current exact review', async () => {
  const user = userEvent.setup();
  const reason = ' Synthetic review reason\nSecond line  ';
  const receipt = structuredClone(original);
  receipt.data.command = {
    kind: 'transition',
    reviewed_input: { client_request_id: requestId, expected_version: 2, status: 'discontinued', discontinuation_reason: reason },
    result: {
      id: assignment, patient_id: patient, version: 3, status: 'discontinued', created_at: time,
      template: original.data.command.template,
      discontinuation: { reason, changed_by: actor, changed_at: time },
    },
  };
  configuredChartCommandRecoveryCandidate.mockResolvedValue({ ...candidate, kinds: ['transition'] });
  chartApi.originalCommand.mockResolvedValue(receipt);
  assertExactWriteRecoveryReviewCurrent.mockImplementationOnce(() => { throw new Error('Review expired'); });
  mounted();
  const check = await screen.findByRole('button', { name: 'Check original chart change' });
  expect(screen.queryByText(/Synthetic review reason/)).not.toBeInTheDocument();
  await user.click(check);
  await screen.findByText('The original chart change could not be confirmed.');
  expect(screen.queryByText(/Synthetic review reason/)).not.toBeInTheDocument();
  await user.click(check);
  expect((await screen.findByText(/Synthetic review reason/)).textContent).toBe(reason);
});

function mounted() {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}>
    <ChartCommandRecovery patientId={patient} scope={scope} />
  </QueryClientProvider>);
}

it('checks only when asked and shows the original measurement after the exact proof', async () => {
  chartApi.originalCommand.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce(original);
  const user = userEvent.setup();
  mounted();
  const check = await screen.findByRole('button', { name: 'Check original chart change' });
  expect(chartApi.originalCommand).not.toHaveBeenCalled();
  await user.click(check);
  expect(await screen.findByText('50 mL')).toBeInTheDocument();
  expect(chartApi.originalCommand).toHaveBeenNthCalledWith(2, patient, 'observation', requestId, expect.any(AbortSignal));
  expect(assertExactWriteRecoveryReviewCurrent).toHaveBeenCalledWith(original, entry.id);
});

it('aborts a pending check when the patient panel closes', async () => {
  let finish;
  chartApi.originalCommand.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const user = userEvent.setup();
  const view = mounted();
  await user.click(await screen.findByRole('button', { name: 'Check original chart change' }));
  const signal = chartApi.originalCommand.mock.calls[0][3];
  view.unmount();
  expect(signal.aborted).toBe(true);
  finish(original);
  expect(chartApi.originalCommand).toHaveBeenCalledTimes(1);
  expect(assertExactWriteRecoveryReviewCurrent).not.toHaveBeenCalled();
});
