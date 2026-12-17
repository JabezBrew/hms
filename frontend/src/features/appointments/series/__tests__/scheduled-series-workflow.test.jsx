import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '@/lib/api/v2/client';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, resetWriteUncertaintyForTests } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { seriesApi } from '../api';
import { scheduledSeriesApi } from '../scheduledSeriesApi';
import { SeriesBookingEntry } from '../SeriesBookingEntry';
import SeriesAutomationSettingsPage from '../SeriesAutomationSettingsPage';

vi.mock('../api', () => ({ seriesApi: { slots: vi.fn(), create: vi.fn() } }));
vi.mock('../scheduledSeriesApi', async (original) => ({
  ...await original(), scheduledSeriesApi: { automation: vi.fn(), updateAutomation: vi.fn(), schedule: vi.fn(), list: vi.fn(), receipt: vi.fn(), revoke: vi.fn() },
}));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));

const actor = {
  id: 'actor', email: 'synthetic@example.com', facilityCode: 'HMS',
  accessContext: { facility_id: 'facility', active_profile: 'hospital', permission_version: 2, session_version: 4 },
  adminAccess: { capabilities: ['appointment.manage'] },
};
const admin = { ...actor, accessContext: { ...actor.accessContext, auth_security: { passkey_enrolled: false, privileged_actions_allowed: true, session_assurance: { method: null } } }, adminAccess: { capabilities: ['admin.authority.manage'] } };
const serviceIdentity = '00000000-0000-4000-8000-000000000001';
const patient = { patientId: 'patient', patientName: 'Synthetic patient' };
const context = { ...patient, clinicId: 'clinic', clinicName: 'Clinic', serviceId: 'service', serviceName: 'Review', practitionerId: 'doctor', practitionerName: 'Dr Synthetic' };
const writable = { confirmed: true, decision: { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 } };
const readOnly = { confirmed: true, decision: { ...writable.decision, classification: 'offsite', read_only: true } };
const origin = new Date(Date.now() + 6 * 86400000); origin.setUTCHours(9, 0, 0, 0);
const at = (deltaHours) => new Date(origin.getTime() + deltaHours * 3600000).toISOString();
const slots = [0, 2].map((delta, index) => ({
  session_id: `session-${index + 1}`, session_name: `Session ${index + 1}`, clinic_id: context.clinicId,
  practitioner_user_id: context.practitionerId, start: at(delta), end: at(delta + 1), status: 'available', capacity: { remaining: 1, overbook_remaining: 0 },
}));
const plan = {
  id: 'plan', state: 'staged', execute_at: at(-3), expires_at: at(-2), booking_series_id: null,
  occurrences: slots.map((slot) => ({ session_id: slot.session_id, practitioner_user_id: slot.practitioner_user_id, starts_at: slot.start, ends_at: slot.end })),
};

let client;
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seriesApi.slots.mockResolvedValue(slots);
  scheduledSeriesApi.automation.mockResolvedValue({ version: 1, enabled: true, service_identity_id: null });
  scheduledSeriesApi.schedule.mockResolvedValue(plan);
  scheduledSeriesApi.list.mockResolvedValue({ data: [plan], page: { has_next: false } });
  scheduledSeriesApi.revoke.mockResolvedValue({ ...plan, state: 'cancelled' });
});
afterEach(() => { client.clear(); delete window.__HMS_RUNTIME_CONFIG__; });

function wrap(children, user = actor, reauthenticate, network = writable) {
  return <AuthContext.Provider value={{ user, reauthenticate }}><ModeledReadOnlyModeProvider network={network}><QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider></ModeledReadOnlyModeProvider></AuthContext.Provider>;
}

async function openSlotReview() {
  fireEvent.click(screen.getByRole('button', { name: 'Several appointments' }));
  fireEvent.click(await screen.findByRole('button', { name: /Session 1/ }));
  fireEvent.click(screen.getByRole('button', { name: /Session 2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review appointments' }));
}

async function reviewExactPlan() {
  await openSlotReview();
  fireEvent.click(await screen.findByRole('button', { name: 'Schedule booking for later' }));
  fireEvent.change(screen.getByLabelText('Book at (UTC)'), { target: { value: at(-3).slice(0, 16) } });
  fireEvent.change(screen.getByLabelText('Deadline (UTC)'), { target: { value: at(-2).slice(0, 16) } });
  fireEvent.click(screen.getByRole('button', { name: 'Review scheduled booking' }));
}

describe('scheduled appointment booking', () => {
  it('shows the exact review and stages the plan only on separate confirmation', async () => {
    render(wrap(<SeriesBookingEntry serviceAvailable context={context} />));
    await reviewExactPlan();
    expect(within(screen.getByRole('list', { name: 'Exact slots and clinician assignments' })).getAllByText('Dr Synthetic')).toHaveLength(2);
    expect(scheduledSeriesApi.schedule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm scheduled booking' }));
    await screen.findByText('Scheduled booking request recorded');
    expect(scheduledSeriesApi.schedule).toHaveBeenCalledWith({
      client_request_id: expect.any(String), patient_id: context.patientId, clinic_id: context.clinicId, service_id: context.serviceId,
      execute_at: plan.execute_at, expires_at: plan.expires_at, occurrences: plan.occurrences,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(seriesApi.create).not.toHaveBeenCalled();
    expect(screen.getByText('Awaiting booking')).toBeInTheDocument();
  });

  it('keeps a disabled facility on immediate booking', async () => {
    scheduledSeriesApi.automation.mockResolvedValue({ version: 1, enabled: false, service_identity_id: null });
    render(wrap(<SeriesBookingEntry serviceAvailable context={context} />));
    await openSlotReview();
    expect(screen.queryByRole('button', { name: 'Schedule booking for later' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm all appointments' })).toBeEnabled();
  });

  it('keeps the exact unknown command across dialog close and retries the original payload', async () => {
    scheduledSeriesApi.schedule.mockRejectedValueOnce(Object.assign(new Error('Check the scheduled request.'), { name: 'AppointmentSeriesUnconfirmedError' }));
    const entry = <SeriesBookingEntry serviceAvailable context={context} />;
    const view = render(wrap(entry));
    await reviewExactPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm scheduled booking' }));
    await screen.findByText('Scheduled booking status unknown');
    const original = structuredClone(scheduledSeriesApi.schedule.mock.calls[0][0]);
    fireEvent.click(screen.getByRole('button', { name: 'Close booking' }));
    fireEvent.click(screen.getByRole('button', { name: 'Several appointments' }));
    expect(screen.queryByRole('button', { name: 'Confirm all appointments' })).not.toBeInTheDocument();
    view.rerender(wrap(entry, actor, undefined, readOnly));
    expect(screen.queryByRole('button', { name: 'Retry same scheduled booking' })).not.toBeInTheDocument();
    expect(scheduledSeriesApi.schedule).toHaveBeenCalledTimes(1);
    view.rerender(wrap(entry));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry same scheduled booking' }));
    await screen.findByText('Scheduled booking request recorded');
    expect(scheduledSeriesApi.schedule.mock.calls.map(([input]) => input)).toEqual([original, original]);
  });

  it('reaches actor-owned plans with just the patient selected and requires revocation review', async () => {
    scheduledSeriesApi.list.mockResolvedValueOnce({ data: [plan], page: { has_next: false } });
    scheduledSeriesApi.list.mockResolvedValue({ data: [{ ...plan, state: 'cancelled' }], page: { has_next: false } });
    render(wrap(<SeriesBookingEntry context={patient} />));
    fireEvent.click(screen.getByRole('button', { name: 'Scheduled bookings' }));
    fireEvent.click(await screen.findByRole('button', { name: /Review plan to book at/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke scheduled booking' }));
    expect(scheduledSeriesApi.list).toHaveBeenCalledWith(patient.patientId, null, { signal: expect.any(AbortSignal) });
    expect(scheduledSeriesApi.revoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revocation' }));
    await screen.findByText('Scheduled booking revoked.');
    expect(scheduledSeriesApi.revoke).toHaveBeenCalledWith(plan.id, { signal: expect.any(AbortSignal) });
    expect(await screen.findByRole('gridcell', { name: 'Revoked' })).toBeInTheDocument();
  });

  it('reviews a patient-bound original after reload and acknowledges without sending another write', async () => {
    __resetV2ApiClientForTests();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('fetch', vi.fn());
    const [actorId, facilityId, patientId, clinicId, serviceId, requestId, scheduleId, sessionId] = Array.from({ length: 8 }, () => crypto.randomUUID());
    const user = { ...actor, id: actorId, accessContext: { ...actor.accessContext, facility_id: facilityId } };
    const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' };
    const occurrences = plan.occurrences.map((row) => ({ ...row, session_id: sessionId, practitioner_user_id: null }));
    const saved = { ...plan, patient_id: patientId, clinic_id: clinicId, service_id: serviceId, id: scheduleId,
      reviewed_at: at(-4), blocking_reason: null, failure_code: null, occurrences };
    const input = { client_request_id: requestId, patient_id: patientId, clinic_id: clinicId, service_id: serviceId,
      execute_at: saved.execute_at, expires_at: saved.expires_at, occurrences };
    const data = { client_request_id: requestId, facility_id: facilityId, recorded_by_user_id: actorId, schedule: saved };
    const path = '/api/v2/scheduling/appointment-series/schedules';
    const authority = authorizationIdentity(user);
    configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC', getFacilityCode: () => 'HMS', canRefreshSession: () => false });
    const transport = getV2ClientScopeKey();
    bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal }).update(writable);
    activateWriteUncertainty(principal, { authority, transport });
    let view;
    try {
      fetch.mockRejectedValueOnce(new TypeError('Synthetic stage response lost'));
      await expect(v2Request({ method: 'POST', path, body: input })).rejects.toMatchObject({ status: 0 });
      resetWriteUncertaintyForTests({ preserveStorage: true });
      activateWriteUncertainty(principal, { authority, transport });
      await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
      scheduledSeriesApi.list.mockResolvedValue({ data: [], page: { has_next: false } });
      scheduledSeriesApi.receipt.mockImplementation(({ requestId: found, patientId: selected }, { signal }) => v2Request({
        path: `${path}/requests/{client_request_id}`, pathParams: { client_request_id: found }, query: { patient_id: selected }, signal,
      }));
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } }));
      view = render(wrap(<SeriesBookingEntry context={{ ...patient, patientId }} />, user));
      fireEvent.click(screen.getByRole('button', { name: 'Scheduled bookings' }));
      await screen.findByText('You have no scheduled bookings for this patient.');
      expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
      fireEvent.click(await screen.findByRole('button', { name: 'Check original scheduling request' }));
      const recovered = await screen.findByRole('region', { name: 'Original scheduling request' });
      expect(within(recovered).getByRole('heading', { name: 'Original scheduling request found' })).toHaveFocus();
      expect(within(recovered).getByRole('list', { name: 'Reviewed appointment times' }).children).toHaveLength(2);
      expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
      fireEvent.click(within(recovered).getByRole('button', { name: 'Acknowledge original scheduling request' }));
      await screen.findByText('Original scheduling request reviewed.');
      expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
      expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['POST', 'GET']);
      expect(scheduledSeriesApi.schedule).not.toHaveBeenCalled();
    } finally {
      view?.unmount();
      __resetV2ApiClientForTests();
      vi.unstubAllGlobals();
    }
  });

  it('keeps a stale-authority staged record revocable', async () => {
    scheduledSeriesApi.list.mockResolvedValue({ data: [{ ...plan, blocking_reason: 'authority_stale' }], page: { has_next: false } });
    render(wrap(<SeriesBookingEntry context={patient} />));
    fireEvent.click(screen.getByRole('button', { name: 'Scheduled bookings' }));
    expect(await screen.findByRole('gridcell', { name: 'Cannot run' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Review plan to book at/ }));
    expect(screen.getByText('The authority for this plan is no longer current.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke scheduled booking' })).toBeEnabled();
  });

  it('allows plan reads on a read-only connection and conceals write controls', async () => {
    render(wrap(<SeriesBookingEntry serviceAvailable context={context} />, actor, undefined, readOnly));
    await openSlotReview();
    expect(screen.queryByRole('button', { name: 'Schedule booking for later' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm all appointments' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close booking' }));
    fireEvent.click(screen.getByRole('button', { name: 'Scheduled bookings' }));
    fireEvent.click(await screen.findByRole('button', { name: /Review plan to book at/ }));
    expect(screen.getByRole('region', { name: 'Scheduled booking details' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke scheduled booking' })).not.toBeInTheDocument();
  });

  it('removes reviewed scheduling and revoke confirmations when the connection becomes read-only', async () => {
    const entry = <SeriesBookingEntry serviceAvailable context={context} />;
    const view = render(wrap(entry));
    await reviewExactPlan();
    expect(screen.getByRole('button', { name: 'Confirm scheduled booking' })).toBeEnabled();
    view.rerender(wrap(entry, actor, undefined, readOnly));
    expect(screen.queryByRole('button', { name: 'Confirm scheduled booking' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close booking' }));
    view.rerender(wrap(entry));
    fireEvent.click(screen.getByRole('button', { name: 'Scheduled bookings' }));
    fireEvent.click(await screen.findByRole('button', { name: /Review plan to book at/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke scheduled booking' }));
    expect(screen.getByRole('button', { name: 'Confirm revocation' })).toBeEnabled();
    view.rerender(wrap(entry, actor, undefined, readOnly));
    expect(screen.queryByRole('button', { name: 'Confirm revocation' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Scheduled booking details' })).toBeInTheDocument();
    expect(scheduledSeriesApi.schedule).not.toHaveBeenCalled();
    expect(scheduledSeriesApi.revoke).not.toHaveBeenCalled();
  });
});

describe('facility opt-in', () => {
  async function reviewEnable() {
    fireEvent.change(await screen.findByLabelText('Scheduler service identity UUID'), { target: { value: serviceIdentity } });
    fireEvent.click(screen.getByRole('button', { name: 'Review enabling scheduled booking' }));
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'Synthetic password' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm and enable' })); });
  }

  it('requires the capability and sends the reviewed version only after password confirmation', async () => {
    scheduledSeriesApi.automation.mockResolvedValue({ version: 0, enabled: false, service_identity_id: null });
    scheduledSeriesApi.updateAutomation.mockResolvedValue({ version: 1, enabled: true, service_identity_id: serviceIdentity });
    const authenticate = vi.fn().mockResolvedValue(admin);
    const view = render(wrap(<SeriesAutomationSettingsPage />, { ...actor, role: 'admin' }, authenticate));
    expect(screen.getByText('Facility administration access required')).toBeInTheDocument();
    expect(scheduledSeriesApi.automation).not.toHaveBeenCalled();
    view.rerender(wrap(<SeriesAutomationSettingsPage />, admin, authenticate));
    await reviewEnable();
    await screen.findByText('Saved · Scheduled booking enabled.');
    expect(authenticate).toHaveBeenCalledWith(admin.email, 'Synthetic password', admin.facilityCode, { signal: expect.any(AbortSignal) });
    expect(scheduledSeriesApi.updateAutomation).toHaveBeenCalledWith({ expected_version: 0, enabled: true, service_identity_id: serviceIdentity }, { signal: expect.any(AbortSignal) });
  });

  it('does not change the policy when reauthentication changes permission scope', async () => {
    scheduledSeriesApi.automation.mockResolvedValue({ version: 0, enabled: false, service_identity_id: null });
    const authenticate = vi.fn().mockResolvedValue({ ...admin, accessContext: { ...admin.accessContext, permission_version: 3 } });
    render(wrap(<SeriesAutomationSettingsPage />, admin, authenticate));
    await reviewEnable();
    await screen.findByText('Your account or access changed. Review the facility setting again.');
    expect(scheduledSeriesApi.updateAutomation).not.toHaveBeenCalled();
  });

  it('shows the facility setting without edit controls on a read-only connection', async () => {
    scheduledSeriesApi.automation.mockResolvedValue({ version: 0, enabled: false, service_identity_id: null });
    const authenticate = vi.fn().mockResolvedValue(admin);
    render(wrap(<SeriesAutomationSettingsPage />, admin, authenticate, readOnly));
    await screen.findByText('Scheduled booking is disabled.');
    expect(screen.queryByLabelText('Scheduler service identity UUID')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review enabling scheduled booking' })).not.toBeInTheDocument();
    expect(authenticate).not.toHaveBeenCalled();
  });
});
