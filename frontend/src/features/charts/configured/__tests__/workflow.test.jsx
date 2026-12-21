import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import ConfiguredChartPanel from '../ConfiguredChartPanel';
import { chartApi } from '../api';
import { dueState, monitoringChoices, readingsFor } from '../monitoring';

const { network } = vi.hoisted(() => ({ network: { canRead: true, canWrite: () => true } }));

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { adminAccess: { capabilities: ['ward.view'] } } }) }));
vi.mock('@/features/nursing/fluid/useFluidAccess', () => ({
  useFluidAccess: permissions => ({ scope: 'test', canRead: permissions?.fluid === true, canWrite: permissions?.fluid === true }),
}));
vi.mock('@/features/ward-board/hooks', () => ({
  useWardBoardContext: () => ({ data: { assigned_wards: [
    { ward_id: 'ward-a', role_category: 'medical' },
    { ward_id: 'ward-b', role_category: 'nursing' },
  ] } }),
}));
vi.mock('@/lib/api/v2/client', () => ({ getV2ClientScopeKey: () => 'synthetic-scope' }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => network }));
vi.mock('@/features/patients/components/workspaceDialogFocus', () => ({ useWorkspaceDialogFocus: () => ({}) }));
vi.mock('../api', () => ({
  useConfiguredChartScope: () => 'synthetic-scope',
  configuredChartKeys: (...parts) => ['configured-charts', ...parts],
  chartApi: { assignments: vi.fn(), assignment: vi.fn(), readings: vi.fn(), assign: vi.fn(), recordRound: vi.fn(), observations: vi.fn(), record: vi.fn(), trend: vi.fn(), change: vi.fn() },
}));

const page = data => ({ data, page: { has_next: false } });
const chartId = 'synthetic-assign';
const patientId = 'synthetic-patient';
const visitId = 'synthetic-visit';

it('opens only the selected care scope, submits typed observations and reviews a bounded trend', async () => {
  const user = userEvent.setup();
  const client = new QueryClient();
  const field = { key: 'temperature', label: 'Temperature', required: true, rule: { kind: 'numeric', bounds: { min: 30, max: 110, unit: '°F' } } };
  chartApi.assignments.mockImplementation((_patient, params) => Promise.resolve(page(params.encounter_id ? [
    { id: chartId, title: 'Synthetic visit chart' },
  ] : [])));
  chartApi.assignment.mockResolvedValue({ id: chartId, patient_id: patientId, version: 3, status: 'active', template: { version: 2, schema: { title: 'Synthetic visit chart', fields: [field] } } });
  chartApi.observations.mockResolvedValue(page([]));
  chartApi.record.mockResolvedValue({ id: 'synthetic-observation' });
  chartApi.trend.mockResolvedValue(page([{ id: 'point', measured_at: '2026-12-10T10:00:00Z', value: 100.4, unit: '°F' }]));
  const onReadDenied = vi.fn();
  render(<QueryClientProvider client={client}><ConfiguredChartPanel open patientId={patientId} encounterId={visitId} canManage onReadDenied={onReadDenied} /></QueryClientProvider>);

  await user.click(await screen.findByRole('button', { name: 'Synthetic visit chart' }));
  expect(chartApi.assignments).toHaveBeenCalledWith(patientId, expect.objectContaining({ encounter_id: visitId }), expect.any(AbortSignal), onReadDenied);
  await user.type(await screen.findByLabelText('Temperature (°F)'), '100.4');
  await user.click(screen.getByRole('button', { name: 'Save observation' }));
  expect(chartApi.record).toHaveBeenCalledWith(patientId, chartId, expect.objectContaining({ assignment_version: 3, values: { temperature: { kind: 'number', value: 100.4 } } }));
  await user.selectOptions(screen.getByLabelText('Trend for the last seven days'), '0');
  expect(await screen.findByText('100.4 °F')).toBeInTheDocument();
  expect(chartApi.trend).toHaveBeenCalledWith(patientId, chartId, expect.objectContaining({ field: 'temperature', limit: 40, start: expect.any(String), before: expect.any(String) }), expect.any(AbortSignal), onReadDenied);

  await user.selectOptions(screen.getByLabelText('Chart scope'), 'patient');
  await waitFor(() => expect(screen.queryByText('100.4 °F')).not.toBeInTheDocument());
  expect(await screen.findByText('No charts assigned in this scope.')).toBeInTheDocument();
});

async function openAssignment() {
  network.canRead = true;
  chartApi.change.mockReset();
  const detail = { id: chartId, patient_id: patientId, version: 3, status: 'active', template: { version: 2, schema: { title: 'Synthetic chart', fields: [] } } };
  chartApi.assignments.mockResolvedValue(page([{ id: chartId, title: 'Synthetic chart' }]));
  chartApi.assignment.mockResolvedValue(detail);
  chartApi.observations.mockResolvedValue(page([]));
  const user = userEvent.setup();
  const client = new QueryClient();
  const panel = () => <QueryClientProvider client={client}><ConfiguredChartPanel open patientId={patientId} canManage /></QueryClientProvider>;
  const view = render(panel());
  await user.click(await screen.findByRole('button', { name: 'Synthetic chart' }));
  return { user, detail, rerender: () => view.rerender(panel()) };
}

it('keeps the exact discontinuation reason across an uncertain retry and displays the recorded reason in chart detail', async () => {
  const { user, detail, rerender } = await openAssignment();
  const reason = '  Synthetic reason\nSecond line 🩺  ';
  const saved = { ...detail, status: 'discontinued', version: 4, discontinuation: { reason } };
  chartApi.change.mockRejectedValueOnce({ status: 0 }).mockImplementationOnce(async () => {
    chartApi.assignment.mockResolvedValue(saved);
    return saved;
  });
  await user.click(await screen.findByRole('button', { name: 'Discontinue' }));
  const field = screen.getByRole('textbox', { name: 'Discontinuation reason (optional)' });
  fireEvent.change(field, { target: { value: reason } });
  await user.click(screen.getByRole('button', { name: 'Discontinue chart' }));
  const retry = await screen.findByRole('button', { name: 'Retry unchanged change' });
  expect(field).toHaveAttribute('readonly');
  expect(field).toHaveValue(reason);
  expect(chartApi.change).toHaveBeenCalledWith(patientId, chartId, {
    client_request_id: expect.any(String), expected_version: 3, status: 'discontinued', discontinuation_reason: reason,
  });
  await user.click(retry);
  expect(chartApi.change.mock.calls[1]).toEqual(chartApi.change.mock.calls[0]);
  expect((await screen.findByText(/Synthetic reason/)).textContent).toBe(reason);
  network.canRead = false;
  rerender();
  expect(screen.queryByText(/Synthetic reason/)).not.toBeInTheDocument();
});

it('validates the discontinuation reason and omits a cancelled draft from another status change', async () => {
  const { user, detail } = await openAssignment();
  chartApi.change.mockResolvedValue({ ...detail, status: 'paused', version: 4 });
  await user.click(await screen.findByRole('button', { name: 'Discontinue' }));
  const field = screen.getByRole('textbox', { name: 'Discontinuation reason (optional)' });
  fireEvent.change(field, { target: { value: '🩺'.repeat(1001) } });
  expect(field).toHaveAccessibleDescription('Enter a valid reason of up to 1,000 characters.');
  expect(screen.getByRole('button', { name: 'Discontinue chart' })).toBeDisabled();
  expect(chartApi.change).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Pause' }));
  expect(screen.queryByRole('textbox', { name: 'Discontinuation reason (optional)' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Pause chart' }));
  expect(chartApi.change).toHaveBeenCalledExactlyOnceWith(patientId, chartId, {
    client_request_id: expect.any(String), expected_version: 3, status: 'paused',
  });
});

it('allows discontinuation without a reason and omits whitespace-only text', async () => {
  const { user, detail } = await openAssignment();
  chartApi.change.mockResolvedValue({ ...detail, status: 'discontinued', version: 4 });
  await user.click(await screen.findByRole('button', { name: 'Discontinue' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Discontinuation reason (optional)' }), { target: { value: '  \n\t ' } });
  await user.click(screen.getByRole('button', { name: 'Discontinue chart' }));
  expect(chartApi.change).toHaveBeenCalledExactlyOnceWith(patientId, chartId, {
    client_request_id: expect.any(String), expected_version: 3, status: 'discontinued',
  });
});


function openMonitor(options = {}, canManage = true) {
  const user = userEvent.setup();
  const client = new QueryClient();
  const monitoring = { current: true, onVitals: vi.fn(), onSaved: vi.fn(), ...options };
  render(<QueryClientProvider client={client}>
    <ConfiguredChartPanel open patientId={patientId} encounterId={visitId} admissionId="admission" canManage={canManage} monitoring={monitoring} />
  </QueryClientProvider>);
  return { user, monitoring };
}

it('keeps only the selected visit, ignores duplicate page boundaries and preserves a zero score', async () => {
  vi.clearAllMocks();
  const row = { id: 'a', patient_id: patientId, encounter_id: visitId, entry_type: 'pain_score', value: '0', unit: '/10', measured_at: '2026-12-10T10:00:00Z' };
  const entries = [row, { ...row, id: 'b', encounter_id: 'other' }, { ...row, id: 'c', patient_id: 'other' }];
  expect(readingsFor([page(entries), page([row])], patientId, visitId)).toEqual([row]);
  chartApi.assignments.mockResolvedValue(page([]));
  chartApi.readings.mockResolvedValue(page(entries));
  chartApi.recordRound.mockResolvedValue(undefined);
  const { user, monitoring } = openMonitor();
  await user.click(await screen.findByRole('button', { name: 'Pain assessment' }));
  await user.click(await screen.findByRole('button', { name: 'Record' }));
  await user.click(screen.getByRole('button', { name: '0' }));
  await user.click(screen.getByRole('button', { name: 'Save observation' }));
  await screen.findByText('Observation saved.');
  expect(chartApi.recordRound).toHaveBeenCalledExactlyOnceWith(patientId, expect.objectContaining({
    encounter_id: visitId, readings: [{ entry_type: 'pain_score', value: '0', unit: '/10' }],
  }));
  expect(monitoring.onSaved).toHaveBeenCalledTimes(1);
  expect(chartApi.record).not.toHaveBeenCalled();
  expect(chartApi.assign).not.toHaveBeenCalled();
});

it('offers ward choices and resubmits the same plan request after an uncertain response', async () => {
  vi.clearAllMocks();
  chartApi.assignments.mockResolvedValue(page([]));
  chartApi.readings.mockResolvedValue(page([]));
  chartApi.assign.mockRejectedValueOnce({ status: 0 }).mockResolvedValueOnce({ id: chartId });
  const { user } = openMonitor({ ward: 'Surgical' });
  await user.click(await screen.findByRole('button', { name: 'Start monitoring' }));
  const choice = monitoringChoices('admission', 'Surgical')[0];
  expect(choice.title).toBe('Wound care');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Chart' }), choice.id);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Frequency' }), '240');
  await user.click(screen.getByRole('button', { name: 'Start monitoring' }));
  await user.click(await screen.findByRole('button', { name: 'Retry unchanged request' }));
  await screen.findByText('Monitoring started.');
  expect(chartApi.assign.mock.calls[1]).toEqual(chartApi.assign.mock.calls[0]);
  expect(chartApi.assign.mock.calls[0][1]).toEqual({
    admission_id: 'admission', client_request_id: expect.any(String), interval_minutes: 240,
    template_id: choice.id, template_version: 1,
  });
  expect(chartApi.recordRound).not.toHaveBeenCalled();
});

it('can still review linked readings after plan access is denied and does not query plans again', async () => {
  vi.clearAllMocks();
  chartApi.readings.mockResolvedValue(page([]));
  const access = { denied: true, setDenied: vi.fn() };
  const { user } = openMonitor({ access });
  expect(await screen.findByRole('button', { name: 'Vital signs' })).toHaveAttribute('aria-pressed', 'true');
  expect(chartApi.assignments).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Start monitoring' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(access.setDenied).toHaveBeenCalledWith(false);
});

it('prioritises due nursing work and changes the interval without creating an observation', async () => {
  vi.clearAllMocks();
  const item = monitoringChoices('admission').find(c => c.code === 2);
  const row = { id: chartId, title: item.title, template_id: item.id, status: 'active', interval_minutes: 60, version: 3 };
  const measured = '2026-12-10T10:00:00Z';
  expect(dueState(row, measured, Date.parse(measured) + 3600000).due).toBe(true);
  expect(dueState({ ...row, status: 'paused' }, measured, Date.parse(measured) + 3600000).due).toBe(false);
  chartApi.readings.mockResolvedValue(page([]));
  chartApi.assignments.mockResolvedValue(page([{ ...row, id: 'other', template_id: 'other', title: 'Other', interval_minutes: 0 }, row]));
  chartApi.assignment.mockResolvedValue({ ...row, template: { schema: { title: item.title, fields: [] } } });
  chartApi.change.mockResolvedValue({ ...row, interval_minutes: 120 });
  const { user } = openMonitor({ nurse: true });
  await screen.findByText('Pain score · now');
  await user.click(await screen.findByRole('button', { name: 'Change frequency' }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Frequency' }), '120');
  await user.click(screen.getByRole('button', { name: 'Save frequency' }));
  await screen.findByText('Monitoring updated.');
  expect(chartApi.change).toHaveBeenCalledExactlyOnceWith(patientId, chartId, {
    client_request_id: expect.any(String), expected_version: 3, interval_minutes: 120, status: 'active',
  });
  expect(chartApi.recordRound).not.toHaveBeenCalled();
  expect(chartApi.observations).not.toHaveBeenCalled();
});

it('uses ward vitals when nursing entry is allowed without clinical plan management', async () => {
  vi.clearAllMocks();
  chartApi.assignments.mockResolvedValue(page([]));
  chartApi.readings.mockResolvedValue(page([]));
  const { user, monitoring } = openMonitor({ nurse: true }, false);
  await user.click(await screen.findByRole('button', { name: 'Pain assessment' }));
  expect(screen.queryByRole('button', { name: 'Start monitoring' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save observation' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Record vitals' }));
  expect(monitoring.onVitals).toHaveBeenCalledTimes(1);
  expect(chartApi.recordRound).not.toHaveBeenCalled();
});

it('records oxygen support and saturation as a single clinical round without ward entry', async () => {
  vi.clearAllMocks();
  chartApi.assignments.mockResolvedValue(page([]));
  chartApi.readings.mockResolvedValue(page([]));
  chartApi.recordRound.mockResolvedValue(undefined);
  const { user } = openMonitor({ onVitals: null });
  await user.click(await screen.findByRole('button', { name: 'Oxygen therapy' }));
  await user.click(screen.getByRole('button', { name: 'Record' }));
  await user.type(screen.getByLabelText('SpO₂ (%)'), '98');
  await user.selectOptions(screen.getByLabelText('Oxygen support'), 'Nasal cannula');
  await user.type(screen.getByLabelText('Oxygen flow (L/min)'), '2');
  await user.selectOptions(screen.getByLabelText('Oxygen support'), 'Room air');
  expect(screen.queryByLabelText('Oxygen flow (L/min)')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save observation' }));
  await screen.findByText('Observation saved.');
  expect(chartApi.recordRound).toHaveBeenCalledExactlyOnceWith(patientId, expect.objectContaining({
    readings: [
      { entry_type: 'oxygen_saturation', value: '98', unit: '%' },
      { entry_type: 'oxygen_support', value: 'Room air', unit: null },
    ],
  }));
  expect(chartApi.record).not.toHaveBeenCalled();
});

it('freezes an uncertain observation round instead of treating a 409 as a confirmed rejection', async () => {
  vi.clearAllMocks();
  chartApi.assignments.mockResolvedValue(page([]));
  chartApi.readings.mockResolvedValue(page([]));
  chartApi.recordRound.mockRejectedValueOnce({ status: 409, data: { error: { code: 'observation_round_unconfirmed' } } });
  const { user } = openMonitor({ nurse: true });
  await user.click(await screen.findByRole('button', { name: 'Pain assessment' }));
  await user.click(screen.getByRole('button', { name: '4' }));
  await user.click(screen.getByRole('button', { name: 'Save observation' }));
  await screen.findByText(/Check the Chronicle before recording/);
  expect(screen.getByRole('button', { name: 'Save observation' })).toBeDisabled();
  expect(chartApi.recordRound).toHaveBeenCalledTimes(1);
});

it.each([['ward-a', false], ['ward-b', true], ['unassigned', false]])(
  'uses only the selected ward role for entry mode when permissions overlap (%s)',
  async (wardId, entryFirst) => {
    vi.clearAllMocks();
    chartApi.assignments.mockResolvedValue(page([]));
    chartApi.readings.mockResolvedValue(page([]));
    const { user } = openMonitor({ wardId, nurse: false });
    await user.click(await screen.findByRole('button', { name: 'Pain assessment' }));
    expect(Boolean(screen.queryByText('Pain score · now'))).toBe(entryFirst);
    expect(chartApi.recordRound).not.toHaveBeenCalled();
  },
);

it('keeps fluid-only reads out of the clinical workspace without nursing access', async () => {
  vi.clearAllMocks();
  const item = monitoringChoices('admission').find(c => c.code === 6);
  const plan = { id: chartId, title: item.title, template_id: item.id, interval_minutes: 120, status: 'active', version: 1 };
  chartApi.assignments.mockResolvedValue(page([plan]));
  chartApi.assignment.mockResolvedValue({ ...plan, template: { schema: { title: item.title, fields: [] } } });
  chartApi.readings.mockResolvedValue(page([]));
  openMonitor({ onFluids: vi.fn() });
  await screen.findByText('Fluid totals require nursing access.');
  expect(screen.queryByRole('button', { name: 'Open fluid balance' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Pain assessment' })).toBeInTheDocument();
});
