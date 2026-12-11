import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import ConfiguredChartPanel from '../ConfiguredChartPanel';
import { chartApi } from '../api';

const { network } = vi.hoisted(() => ({ network: { canRead: true, canWrite: () => true } }));

vi.mock('@/lib/api/v2/client', () => ({ getV2ClientScopeKey: () => 'synthetic-scope' }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => network }));
vi.mock('@/features/patients/components/workspaceDialogFocus', () => ({ useWorkspaceDialogFocus: () => ({}) }));
vi.mock('../api', () => ({
  useConfiguredChartScope: () => 'synthetic-scope',
  configuredChartKeys: (...parts) => ['configured-charts', ...parts],
  chartApi: { assignments: vi.fn(), assignment: vi.fn(), templates: vi.fn(), observations: vi.fn(), record: vi.fn(), trend: vi.fn(), change: vi.fn() },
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
  chartApi.templates.mockResolvedValue(page([]));
  chartApi.observations.mockResolvedValue(page([]));
  chartApi.record.mockResolvedValue({ id: 'synthetic-observation' });
  chartApi.trend.mockResolvedValue(page([{ id: 'point', measured_at: '2026-12-10T10:00:00Z', value: 100.4, unit: '°F' }]));
  render(<QueryClientProvider client={client}><ConfiguredChartPanel open patientId={patientId} encounterId={visitId} canManage /></QueryClientProvider>);

  await user.click(await screen.findByRole('button', { name: 'Synthetic visit chart' }));
  expect(chartApi.assignments).toHaveBeenCalledWith(patientId, expect.objectContaining({ encounter_id: visitId }), expect.any(AbortSignal));
  await user.type(await screen.findByLabelText('Temperature (°F)'), '100.4');
  await user.click(screen.getByRole('button', { name: 'Save observation' }));
  expect(chartApi.record).toHaveBeenCalledWith(patientId, chartId, expect.objectContaining({ assignment_version: 3, values: { temperature: { kind: 'number', value: 100.4 } } }));
  await user.selectOptions(screen.getByLabelText('Trend for the last seven days'), '0');
  expect(await screen.findByText('100.4 °F')).toBeInTheDocument();
  expect(chartApi.trend).toHaveBeenCalledWith(patientId, chartId, expect.objectContaining({ field: 'temperature', limit: 40, start: expect.any(String), before: expect.any(String) }), expect.any(AbortSignal));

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
  chartApi.templates.mockResolvedValue(page([]));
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
