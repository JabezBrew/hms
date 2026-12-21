import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureV2ApiClient } from '@/lib/api/v2/client';
import { classifyWriteScope } from '@/lib/api/v2/writeScopeRouter';
import TriagePage, { TriageQueuePanel } from '../pages/TriagePage';

const v2 = vi.hoisted(() => ({
  getTriageQueue: vi.fn(),
  getStaffDirectory: vi.fn(),
  postTriageAssign: vi.fn(),
  postTriageAssessment: vi.fn(),
  postPatientObservationRound: vi.fn(),
  getTriageClinicHandoff: vi.fn(),
  getAppointmentById: vi.fn(),
  postTriageClinicHandoff: vi.fn(),
  getClinics: vi.fn(),
  getSchedulingServices: vi.fn(),
  getClinicById: vi.fn(),
  getAppointmentTypeAdministrationById: vi.fn(),
  getSchedulingAvailability: vi.fn(),
}));
let actor;

vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => children }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ facilityCode: 'HMS', user: actor }) }));
vi.mock('@/lib/api/v2/client', async (importOriginal) => ({
  ...await importOriginal(),
  v2Api: v2,
  v2ApiWithResponseValidation: (validate) => ({
    postTriageAssessment: (...args) => v2.postTriageAssessment(...args).then((response) => { validate(response); return response; }),
    postPatientObservationRound: (...args) => v2.postPatientObservationRound(...args).then((response) => { validate(response); return response; }),
    postTriageClinicHandoff: (...args) => v2.postTriageClinicHandoff(...args).then((response) => { validate(response); return response; }),
  }),
}));

function row(status, id = status, extra = {}) {
  return {
    id,
    status,
    patient_id: 'synthetic-patient-' + id,
    patient_display_name: 'Synthetic ' + id,
    encounter_id: 'synthetic-encounter-' + id,
    acuity: 'routine',
    created_at: '2026-01-01T09:00:00Z',
    ...extra,
  };
}

function page(data, next_cursor = null) {
  return { data, page: { limit: 25, next_cursor, has_next: Boolean(next_cursor) } };
}

function mount(route = '/triage', Page = TriagePage) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const pageView = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(pageView());
  return { client, rerender: () => view.rerender(pageView()) };
}

async function findRow(name) {
  const patient = await screen.findByRole('link', { name });
  return within(patient.closest('tr'));
}

function assignee(user_id, display_name) {
  return { user_id, display_name, position: 'Nurse', employee_id: 'EMP', email: 'omitted@example.test' };
}

beforeEach(() => {
  vi.resetAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  actor = { id: 'actor-1', facilityCode: 'HMS', accessContext: { permission_version: 1 } };
});

afterEach(() => {
  cleanup();
  delete window.__HMS_RUNTIME_CONFIG__;
  configureV2ApiClient({ getAccessToken: () => null });
});

it('keeps walk-in intake and the active queue available when embedded in My Work', async () => {
  actor = {
    ...actor,
    accessContext: { features: ['patients', 'encounters', 'emergency'], patient_visibility: ['demographics'] },
    adminAccess: { capabilities: ['patient.demographics.view', 'nursing.task.manage'] },
  };
  v2.getTriageQueue.mockResolvedValue(page([row('waiting')]));
  const view = mount('/my-work?tab=emergency', TriageQueuePanel);
  expect(screen.getByRole('heading', { level: 2, name: 'Triage Queue' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Add Walk-In' })).toHaveAttribute('href', '/patients/find-or-register?intent=emergency');
  expect((await findRow('Synthetic waiting')).getByRole('button', { name: 'Assess' })).toBeEnabled();
  actor = { ...actor, accessContext: { ...actor.accessContext, features: ['emergency', 'encounters'] } };
  view.rerender();
  expect(screen.queryByRole('link', { name: 'Add Walk-In' })).toBeNull();
});

it('gives waiting, assigned, and completed rows the appropriate actions', async () => {
  v2.getTriageQueue.mockImplementation(({ query }) => Promise.resolve(
    query.status === 'completed' ? page([row('completed')]) :
      page([row('waiting'), row('assigned', 'assigned', { assigned_to_name: 'Synthetic nurse' })]),
  ));
  mount();

  const waiting = await findRow('Synthetic waiting');
  expect(waiting.getByRole('link')).toHaveAttribute('href', '/patients/synthetic-patient-waiting?visit=synthetic-encounter-waiting');
  expect(waiting.getByRole('button', { name: 'Assess' })).toBeEnabled();
  expect(waiting.getByRole('button', { name: 'Assign' })).toBeEnabled();
  expect(waiting.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  expect(v2.getTriageQueue).toHaveBeenCalledWith(expect.objectContaining({
    query: expect.objectContaining({ view: 'active', status: undefined }),
    signal: expect.any(AbortSignal),
  }));

  const assigned = await findRow('Synthetic assigned');
  expect(assigned.getByText('Synthetic nurse')).toBeVisible();
  expect(assigned.getByRole('button', { name: 'Assess' })).toBeEnabled();
  expect(assigned.getByRole('button', { name: 'Reassign' })).toBeEnabled();
  expect(assigned.queryByRole('button', { name: 'Cancel' })).toBeNull();

  await userEvent.click(screen.getByRole('radio', { name: 'Completed' }));
  const completed = await findRow('Synthetic completed');
  expect(completed.queryByRole('button')).toBeNull();
  expect(v2.getTriageQueue).toHaveBeenLastCalledWith(expect.objectContaining({
    query: expect.objectContaining({ view: 'arrival', status: 'completed' }),
  }));
});

it('requests the next active cursor and resets it when the acuity changes', async () => {
  v2.getTriageQueue.mockImplementation(({ query }) => Promise.resolve(
    query.cursor ? page([row('waiting', 'second')]) : page([row('waiting', 'first')], 'queue-cursor'),
  ));
  mount();
  await findRow('Synthetic first');

  await userEvent.click(screen.getByRole('button', { name: 'Next' }));
  await findRow('Synthetic second');
  expect(screen.queryByRole('link', { name: 'Synthetic first' })).toBeNull();
  expect(v2.getTriageQueue).toHaveBeenLastCalledWith(expect.objectContaining({
    query: expect.objectContaining({ cursor: 'queue-cursor', view: 'active' }),
  }));

  act(() => screen.getByRole('radio', { name: 'All acuities' }).focus());
  await userEvent.keyboard('{ArrowRight} ');
  await findRow('Synthetic first');
  expect(screen.getByRole('radio', { name: 'Emergency', checked: true })).toHaveFocus();
  expect(v2.getTriageQueue).toHaveBeenLastCalledWith(expect.objectContaining({
    query: expect.objectContaining({ cursor: undefined, acuity: 'emergency', view: 'active' }),
  }));
});

it('uses the scoped, paged staff directory and assigns only the chosen user account', async () => {
  v2.getTriageQueue.mockResolvedValue(page([row('waiting', 'waiting', { patient_code: 'SYNTH-001' })]));
  v2.getStaffDirectory
    .mockResolvedValueOnce(page([assignee('first-account', 'First staff member')], 'staff-cursor'))
    .mockResolvedValueOnce(page([assignee('second-account', 'Second staff member')]));
  v2.postTriageAssign.mockResolvedValue({ data: row('assigned', 'waiting') });
  mount();

  const waiting = await findRow('Synthetic waiting');
  await userEvent.click(waiting.getByRole('button', { name: 'Assign' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Assign Triage' }));
  expect(dialog.getByText('SYNTH-001')).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Assign', exact: true })).toBeDisabled();
  await userEvent.click(await dialog.findByRole('button', { name: 'Next staff' }));
  const select = dialog.getByRole('combobox', { name: 'Staff member' });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.keyDown(select, { key: 'ArrowDown' });
  await userEvent.click(await screen.findByRole('option', { name: 'Second staff member · Nurse · EMP' }));
  await userEvent.click(dialog.getByRole('button', { name: 'Assign', exact: true }));

  expect(v2.getStaffDirectory).toHaveBeenNthCalledWith(1, {
    query: { cursor: null, limit: 25 },
    signal: expect.any(AbortSignal),
  });
  expect(v2.getStaffDirectory).toHaveBeenNthCalledWith(2, {
    query: { cursor: 'staff-cursor', limit: 25 },
    signal: expect.any(AbortSignal),
  });
  expect(v2.postTriageAssign).toHaveBeenCalledExactlyOnceWith(
    { id: 'waiting' }, { assigned_to_user_id: 'second-account' }, { signal: undefined },
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('discards copied queue rows and an open assignment when the scope changes', async () => {
  v2.getTriageQueue.mockResolvedValueOnce(page([row('waiting')])).mockResolvedValue(page([]));
  v2.getStaffDirectory.mockResolvedValue(page([assignee('first-account', 'First staff member')]));
  const view = mount();
  const waiting = await findRow('Synthetic waiting');
  await userEvent.click(waiting.getByRole('button', { name: 'Assign' }));
  expect(await screen.findByRole('dialog')).toBeVisible();

  actor = { ...actor, accessContext: { permission_version: 2 } };
  view.rerender();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Synthetic waiting' })).toBeNull();
  expect(await screen.findByText('No triage entries')).toBeVisible();
  expect(v2.postTriageAssign).not.toHaveBeenCalled();
});

function roundReceipt(params, { readings, ...context }) {
  return { data: readings.map((reading, index) => ({
    ...params, ...context, ...reading,
    id: `c9f80000-0000-4000-8000-00000000000${index}`,
    observation_round_id: 'ace34000-0000-4000-8000-000000000001',
  })) };
}

async function openAssessment({ withVitalsPermission = true } = {}) {
  const assigned = row('assigned', 'assigned', { visit_id: 'synthetic-visit-assigned', patient_code: 'SYNTH-002' });
  if (withVitalsPermission) actor = {
    ...actor,
    adminAccess: { capabilities: ['clinical_documentation.manage'] },
    accessContext: { permission_version: 1, features: ['encounters'], patient_visibility: ['full_clinical'] },
  };
  v2.getTriageQueue.mockResolvedValue(page([assigned]));
  v2.postTriageAssessment.mockResolvedValue({ data: { ...assigned, status: 'completed' } });
  v2.postPatientObservationRound.mockImplementation(async (params, body) => roundReceipt(params, body));
  mount();
  await userEvent.click((await findRow('Synthetic assigned')).getByRole('button', { name: 'Assess' }));
  if (withVitalsPermission) fireEvent.change(screen.getByLabelText('Pulse (bpm)'), { target: { value: '80' } });
}

const submitAssessment = () => userEvent.click(screen.getByRole('button', { name: 'Save Assessment' }));

it('keeps the identifier in the assessment and supports keyboard acuity selection', async () => {
  await openAssessment();
  const dialog = within(screen.getByRole('dialog', { name: 'Triage Assessment' }));
  expect(dialog.getByText('SYNTH-002')).toBeVisible();
  const group = within(dialog.getByRole('radiogroup', { name: 'Acuity' }));
  const routine = group.getByRole('radio', { name: 'Routine', checked: true });
  act(() => routine.focus());
  fireEvent.keyDown(routine, { key: 'ArrowLeft' });
  const urgent = group.getByRole('radio', { name: 'Urgent' });
  await waitFor(() => expect(urgent).toHaveFocus());
  fireEvent.keyUp(urgent, { key: 'ArrowLeft' });
  expect(urgent).toBeChecked();
  expect(v2.postTriageAssessment).not.toHaveBeenCalled();
});

it('confirms vitals under the exact visit context before completing an assigned assessment', async () => {
  await openAssessment();
  await submitAssessment();

  expect(v2.postPatientObservationRound).toHaveBeenCalledExactlyOnceWith(
    { patient_id: 'synthetic-patient-assigned' },
    expect.objectContaining({ visit_id: 'synthetic-visit-assigned', encounter_id: 'synthetic-encounter-assigned', readings: [{ entry_type: 'pulse', value: '80', unit: 'bpm' }] }),
  );
  await waitFor(() => expect(v2.postTriageAssessment).toHaveBeenCalledExactlyOnceWith(
    { id: 'assigned' }, { acuity: 'routine', notes: null }, { signal: undefined },
  ));
  expect(v2.postPatientObservationRound).toHaveBeenCalledBefore(v2.postTriageAssessment);
});

it('keeps unconfirmed readings visible without completing triage or resubmitting any vitals', async () => {
  await openAssessment();
  fireEvent.change(screen.getByLabelText('Temperature (C)'), { target: { value: '37' } });
  v2.postPatientObservationRound.mockRejectedValueOnce(new Error('Unavailable'));
  await submitAssessment();
  expect(await screen.findByRole('alert')).toHaveTextContent('Chronicle could not confirm this observation round');
  expect(screen.getByRole('alert')).toHaveTextContent('temperature');
  expect(screen.getByRole('link', { name: 'Review Chronicle' })).toHaveAttribute('href', '/patients/synthetic-patient-assigned?visit=synthetic-encounter-assigned');
  expect(screen.getByLabelText('Pulse (bpm)')).toHaveValue(80);
  expect(screen.getByRole('button', { name: 'Save Assessment' })).toBeDisabled();
  expect(v2.postPatientObservationRound).toHaveBeenCalledOnce();
  expect(v2.postTriageAssessment).not.toHaveBeenCalled();
});

it.each(['mixed rounds', 'missing measurement', 'duplicate kind', 'duplicate id', 'no identity'])('rejects a round receipt with %s', async fault => {
  await openAssessment();
  fireEvent.change(screen.getByLabelText('Temperature (C)'), { target: { value: '37' } });
  v2.postPatientObservationRound.mockImplementationOnce(async (params, body) => {
    const receipt = roundReceipt(params, body);
    const [first, second] = receipt.data;
    if (fault === 'mixed rounds') second.observation_round_id = 'ace34000-0000-4000-8000-000000000002';
    if (fault === 'missing measurement') receipt.data.pop();
    if (fault === 'duplicate kind') second.entry_type = first.entry_type;
    if (fault === 'duplicate id') second.id = first.id;
    if (fault === 'no identity') receipt.data.forEach(row => { delete row.observation_round_id; });
    return receipt;
  });
  await submitAssessment();
  expect(await screen.findByRole('alert')).toHaveTextContent('could not confirm this observation round');
  expect(v2.postPatientObservationRound).toHaveBeenCalledOnce();
  expect(v2.postTriageAssessment).not.toHaveBeenCalled();
});

it('requires the vital receipt to match the selected visit', async () => {
  await openAssessment();
  v2.postPatientObservationRound.mockImplementationOnce(async (params, body) =>
    roundReceipt(params, { ...body, visit_id: 'other' }));
  await submitAssessment();
  expect(await screen.findByRole('alert')).toHaveTextContent('Chronicle could not confirm this observation round');
  expect(v2.postTriageAssessment).not.toHaveBeenCalled();
});

it('keeps a failed assessment open and never replays confirmed readings', async () => {
  await openAssessment();
  v2.postTriageAssessment.mockRejectedValueOnce(new Error('Unavailable'));
  await submitAssessment();
  expect(await screen.findByRole('alert')).toHaveTextContent('Vitals were recorded');
  expect(screen.getByLabelText('Pulse (bpm)')).toBeDisabled();
  await submitAssessment();
  await waitFor(() => expect(v2.postTriageAssessment).toHaveBeenCalledTimes(2));
  expect(v2.postPatientObservationRound).toHaveBeenCalledOnce();
});

it('leaves completion unconfirmed when the reply belongs to another patient', async () => {
  await openAssessment();
  v2.postTriageAssessment.mockResolvedValueOnce({
    data: row('completed', 'assigned', { visit_id: 'synthetic-visit-assigned', patient_id: 'other' }),
  });
  await submitAssessment();
  expect(await screen.findByRole('alert')).toHaveTextContent('Vitals were recorded');
  expect(screen.getByLabelText('Pulse (bpm)')).toBeDisabled();
  expect(v2.postTriageAssessment).toHaveBeenCalledOnce();
});

it('rejects notes over the Rust byte limit before any independent vital is sent', async () => {
  await openAssessment();
  fireEvent.change(screen.getByLabelText('Triage Notes'), { target: { value: 'é'.repeat(2001) } });
  await submitAssessment();
  expect(await screen.findByRole('alert')).toHaveTextContent('Shorten the notes');
  expect(v2.postPatientObservationRound).not.toHaveBeenCalled();
  expect(v2.postTriageAssessment).not.toHaveBeenCalled();
});

it('allows acuity and notes alone when chart access is unavailable', async () => {
  await openAssessment({ withVitalsPermission: false });
  expect(screen.queryByLabelText('Pulse (bpm)')).toBeNull();
  expect(screen.getByText(/Recording vitals requires/)).toBeVisible();
  await submitAssessment();
  await waitFor(() => expect(v2.postTriageAssessment).toHaveBeenCalledOnce());
  expect(v2.postPatientObservationRound).not.toHaveBeenCalled();
});

it('does not follow a late vital response with an assessment under a different session', async () => {
  configureV2ApiClient({ getAccessToken: () => 'first-session' });
  await openAssessment();
  const reply = Promise.withResolvers();
  v2.postPatientObservationRound.mockReturnValue(reply.promise);
  await submitAssessment();
  await waitFor(() => expect(v2.postPatientObservationRound).toHaveBeenCalledOnce());
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  const [params, body] = v2.postPatientObservationRound.mock.calls[0];
  await act(async () => {
    configureV2ApiClient({ getAccessToken: () => 'second-session' });
    reply.resolve(roundReceipt(params, body));
    await reply.promise;
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(v2.postTriageAssessment).not.toHaveBeenCalled();
});

const clinic = { id: 'c9f80000-0000-4000-8000-000000000001', name: 'Synthetic clinic', is_active: true };
const service = { id: 'c9f80000-0000-4000-8000-000000000002', name: 'Synthetic service', is_active: true, default_duration_minutes: 30, code: 'GENERAL', version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const slot = { id: 'reviewed-slot', session_id: 'c9f80000-0000-4000-8000-000000000003', session_name: 'Synthetic session', clinic_id: clinic.id, start: '2091-05-15T09:00:00Z', end: '2091-05-15T09:30:00Z', status: 'free', practitioner_user_id: null };
const handoffReceipt = {
  triage_id: 'c9f80000-0000-4000-8000-000000000005',
  visit_id: 'c9f80000-0000-4000-8000-000000000006',
  appointment_id: 'c9f80000-0000-4000-8000-000000000004',
};

async function selectBookingField(label, value) {
  const field = screen.getByRole('combobox', { name: label });
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  await userEvent.click(await screen.findByRole('option', { name: value }));
}

async function openClinicHandoff(current = null) {
  actor = {
    ...actor,
    adminAccess: { capabilities: ['appointment.manage', 'appointment.view', 'nursing.task.manage', 'patient.demographics.view'] },
    accessContext: { permission_version: 1, features: ['emergency', 'appointments', 'encounters'], patient_visibility: ['demographics'] },
  };
  const completed = row('completed', handoffReceipt.triage_id, { visit_id: handoffReceipt.visit_id });
  v2.getTriageQueue.mockResolvedValue(page([completed]));
  v2.getTriageClinicHandoff.mockResolvedValue({ data: current });
  v2.getClinics.mockResolvedValue(page([clinic]));
  v2.getSchedulingServices.mockResolvedValue(page([service]));
  v2.getClinicById.mockResolvedValue({ data: clinic });
  v2.getAppointmentTypeAdministrationById.mockResolvedValue({ data: service });
  v2.getSchedulingAvailability.mockResolvedValue({ data: { slots: [slot] } });
  mount('/triage?view=completed');
  await userEvent.click(await screen.findByRole('button', { name: 'Clinic handoff' }));
  expect(await screen.findByRole('dialog', { name: 'Clinic Handoff' })).toBeVisible();
  if (current) return;
  await selectBookingField('Clinic', clinic.name);
  await selectBookingField('Service', service.name);
  fireEvent.change(screen.getByLabelText('Date (UTC)'), { target: { value: '2091-05-15' } });
  await selectBookingField('Session time (UTC)', /Synthetic session/);
}

it('identifies a cancelled handoff without replacing the original link', async () => {
  v2.getAppointmentById.mockResolvedValue({ data: {
    id: handoffReceipt.appointment_id, patient_id: 'synthetic-patient-' + handoffReceipt.triage_id, status: 'cancelled',
  } });
  await openClinicHandoff(handoffReceipt);
  expect(await screen.findByText(/linked appointment was cancelled/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open linked appointment' })).toHaveAttribute('href', `/appointments/${handoffReceipt.appointment_id}`);
  expect(screen.queryByRole('button', { name: /Book and link/ })).toBeNull();
  expect(v2.postTriageClinicHandoff).not.toHaveBeenCalled();
});

it('does not report a status for a different patient', async () => {
  v2.getAppointmentById.mockResolvedValue({ data: {
    id: handoffReceipt.appointment_id, patient_id: 'other', status: 'cancelled',
  } });
  await openClinicHandoff(handoffReceipt);
  expect(await screen.findByText(/status could not be confirmed/)).toBeVisible();
  expect(screen.queryByText(/appointment was cancelled/)).toBeNull();
});

it('reviews current scheduling evidence and opens the exact clinic appointment linked to the assessed triage', async () => {
  v2.postTriageClinicHandoff.mockResolvedValue({ data: handoffReceipt });
  await openClinicHandoff();
  await userEvent.click(screen.getByRole('button', { name: 'Book and link appointment' }));

  const appointment = await screen.findByRole('link', { name: 'Open linked appointment' });
  expect(screen.getByText('Appointment linked to this triage assessment.')).toBeVisible();
  expect(appointment).toHaveAttribute('href', `/appointments/${handoffReceipt.appointment_id}`);
  expect(v2.getSchedulingAvailability).toHaveBeenCalledTimes(2);
  expect(v2.postTriageClinicHandoff).toHaveBeenCalledExactlyOnceWith(
    { id: handoffReceipt.triage_id },
    {
      client_request_id: expect.any(String), clinic_id: clinic.id, service_id: service.id,
      session_id: slot.session_id, practitioner_user_id: null, starts_at: slot.start, ends_at: slot.end,
    },
    { signal: expect.any(AbortSignal) },
  );
});

it('keeps the same original request when a booking response is lost', async () => {
  v2.postTriageClinicHandoff.mockRejectedValueOnce(new Error('Synthetic lost response')).mockResolvedValue({ data: handoffReceipt });
  await openClinicHandoff();
  await userEvent.click(screen.getByRole('button', { name: 'Book and link appointment' }));
  await screen.findByRole('button', { name: 'Retry exact booking' });
  await userEvent.click(screen.getByText('Close', { selector: 'button' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Clinic handoff' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Retry exact booking' }));
  expect(await screen.findByRole('link', { name: 'Open linked appointment' })).toBeVisible();

  expect(v2.postTriageClinicHandoff).toHaveBeenCalledTimes(2);
  expect(v2.postTriageClinicHandoff.mock.calls[1][1]).toEqual(v2.postTriageClinicHandoff.mock.calls[0][1]);
  const resolvedPath = `/api/v2/triage/${handoffReceipt.triage_id}/clinic-handoff`;
  expect(await classifyWriteScope({ resolvedPath, method: 'POST' })).toMatchObject({
    family: 'api/v2/triage/clinic-handoffs', retryTemplate: 'POST /api/v2/triage/:id/clinic-handoff',
  });
  expect(await classifyWriteScope({ resolvedPath })).toEqual({ excludeRead: true });
});

it('saves weight, height, glucose and a zero pain score together with the visit readings', async () => {
  await openAssessment();
  for (const [label, value] of [['Weight (kg)', '68'], ['Height (cm)', '166'], ['Glucose (mmol/L)', '5.6'], ['Pain (0–10)', '0']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  await submitAssessment();
  await waitFor(() => expect(v2.postPatientObservationRound).toHaveBeenCalledOnce());
  expect(v2.postPatientObservationRound.mock.calls[0][1].readings).toEqual([
    { entry_type: 'pulse', value: '80', unit: 'bpm' },
    { entry_type: 'weight', value: '68', unit: 'kg' },
    { entry_type: 'height', value: '166', unit: 'cm' },
    { entry_type: 'blood_glucose', value: '5.6', unit: 'mmol/L' },
    { entry_type: 'pain_score', value: '0', unit: '/10' },
  ]);
  await waitFor(() => expect(v2.postTriageAssessment).toHaveBeenCalledOnce());
});
