import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ReferralInbox from '@/features/referrals/pages/ReferralInbox';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, resetWriteUncertaintyForTests } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { scheduleInputDigest } from './receipt';

const ids = Array.from({ length: 10 }, (_, n) => `92310000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`);
const [referralId, patientId, actorId, facilityId, clinicId, serviceId, sessionId, practitionerId, appointmentId, otherPatientId] = ids;
const row = { id: referralId, referral_number: 'SYNTHETIC', patient: patientId, patient_name: 'Synthetic patient', status: 'accepted', priority: 'routine', to_service: 'Synthetic clinic referral' };

vi.mock('@/features/referrals/hooks', () => ({
  useReferral: () => ({}),
  useReferralInbox: () => ({ data: { referrals: [row] } }),
  useReferralSlaDashboard: () => ({}),
  useClinicWaitlistSummary: () => ({}),
  useAcceptReferral: () => ({}),
  useDeclineReferral: () => ({}),
  useCompleteReferral: () => ({}),
}));

const updatedAt = '2026-11-03T09:00:00Z';
const context = { id: referralId, patient_id: patientId, patient_display_name: row.patient_name, status: 'accepted', to_service: row.to_service, scheduled_appointment_id: null, updated_at: updatedAt };
const clinic = { id: clinicId, name: 'Synthetic clinic', is_active: true };
const service = { id: serviceId, code: 'SYNTHETIC', name: 'Synthetic follow-up service', is_active: true, default_duration_minutes: 30, version: 1, created_at: '2026-11-03T09:00:00Z', updated_at: '2026-11-03T09:00:00Z' };
const date = new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10);
const slot = { id: `${sessionId}:1`, session_id: sessionId, session_name: 'Synthetic afternoon session', clinic_id: clinicId, practitioner_user_id: practitionerId, start: `${date}T13:00:00Z`, end: `${date}T13:30:00Z`, status: 'free' };
const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' };
const decision = { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 };
const runtime = window.__HMS_RUNTIME_CONFIG__;
const schedulePath = `/api/v2/patients/${patientId}/referrals/${referralId}/scheduling`;
let client, actor, slots, currentReferral, receivedMode, requests, pendingService, saved, receiptDigestMismatch;

const respond = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
const writes = () => requests.filter(request => request.method === 'POST');

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  __resetV2ApiClientForTests();
  actor = { id: actorId, role: 'doctor', facilityCode: 'QA', adminAccess: { capabilities: ['appointment.view', 'appointment.manage', 'referral.manage', 'patient.demographics.view'] }, accessContext: { facility_id: facilityId, active_profile: 'hospital', permission_version: 1, features: ['patients', 'referrals', 'appointments'], patient_visibility: ['demographics'] } };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-REFERRAL-BOOKING', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  const binding = { transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(actor), principal };
  bindModeledNetworkGuard(binding).update({ confirmed: true, decision });
  activateWriteUncertainty(principal, { authority: binding.authorityScope, transport: binding.transportScope });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  slots = [slot]; currentReferral = context; saved = null; receivedMode = 'success'; receiptDigestMismatch = false;
  requests = [];
  pendingService = false;
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const request = { path: new URL(url).pathname, method: options.method, query: new URL(url).searchParams, body: options.body && JSON.parse(options.body) };
    requests.push(request);
    if (request.path === `${schedulePath}/commands`) {
      const existing = Boolean(saved);
      const input = request.body;
      saved ||= {
        client_request_id: input.client_request_id, patient_id: patientId, referral_id: referralId,
        recorded_by_user_id: actorId, recorded_at: updatedAt, input_digest: await scheduleInputDigest(input), replayed: false,
        appointment: { id: appointmentId, clinic_id: input.clinic_id, service_id: input.service_id, session_id: input.session_id,
          practitioner_user_id: input.practitioner_user_id, starts_at: input.starts_at, ends_at: input.ends_at,
          overbook_reason_present: Boolean(input.overbook_reason), manual_booking_reason_present: false },
      };
      if (receivedMode === 'lost') throw new TypeError('Synthetic booking reply loss');
      if (receivedMode === 'wrong-patient') return respond({ ...saved, patient_id: otherPatientId });
      return respond({ ...saved, replayed: existing });
    }
    if (request.path === `${schedulePath}/requests/${saved?.client_request_id}`) {
      return respond(receiptDigestMismatch ? { ...saved, input_digest: '0'.repeat(64) } : saved);
    }
    if (request.path === `/api/v2/referrals/${referralId}`) return respond(currentReferral);
    if (request.path === '/api/v2/clinics') return respond([clinic]);
    if (request.path === `/api/v2/clinics/${clinicId}`) return respond(clinic);
    if (request.path === '/api/v2/scheduling/services') return respond([service]);
    if (request.path === `/api/v2/scheduling/services/${serviceId}/administration`) {
      if (pendingService) return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
      return respond(service);
    }
    if (request.path === '/api/v2/scheduling/availability') return respond({ slots });
    throw new Error(`Unexpected synthetic request to ${request.path}`);
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

function mount(networkDecision = decision) {
  return render(<AuthContext.Provider value={{ user: actor }}>
    <ModeledReadOnlyModeProvider network={{ confirmed: true, decision: networkDecision }}>
      <QueryClientProvider client={client}>
        <MemoryRouter><ReferralInbox /></MemoryRouter>
      </QueryClientProvider>
    </ModeledReadOnlyModeProvider>
  </AuthContext.Provider>);
}

async function selectOption(user, label, text) {
  const trigger = await screen.findByRole('combobox', { name: label });
  await waitFor(() => expect(trigger).toBeEnabled());
  trigger.focus();
  await user.keyboard('{Enter}');
  const option = await screen.findByRole('option', { name: text });
  option.focus();
  await user.keyboard('{Enter}');
}

async function chooseSlot() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Schedule appointment' }));
  await screen.findByRole('dialog', { name: 'Schedule referral appointment' });
  await waitFor(() => expect(requests.some(request => request.path === '/api/v2/scheduling/services')).toBe(true));
  await waitFor(() => expect(screen.queryByText('Loading booking choices…')).not.toBeInTheDocument());
  await selectOption(user, 'Clinic', 'Synthetic clinic');
  await selectOption(user, 'Service', 'Synthetic follow-up service');
  fireEvent.change(screen.getByLabelText('Date (UTC)'), { target: { value: date } });
  await selectOption(user, 'Session time (UTC)', /Synthetic afternoon session/);
  return user;
}

it.each(['appointment.manage', 'appointment.view', 'referral.manage'])('keeps scheduling unavailable without %s', permission => {
  actor.adminAccess.capabilities = actor.adminAccess.capabilities.filter(value => value !== permission);
  mount();
  expect(screen.queryByRole('button', { name: 'Schedule appointment' })).not.toBeInTheDocument();
  expect(requests).toHaveLength(0);
});

it('requires a currently writable network decision', () => {
  mount({ ...decision, read_only: true });
  expect(screen.queryByRole('button', { name: 'Schedule appointment' })).not.toBeInTheDocument();
  expect(requests).toHaveLength(0);
});

it('keeps booking unavailable when the Appointments feature is disabled', () => {
  actor.accessContext.features = ['patients', 'referrals'];
  mount();
  expect(screen.queryByRole('button', { name: 'Schedule appointment' })).not.toBeInTheDocument();
  expect(requests).toHaveLength(0);
});

it('uses the exact referral and selected provider interval, then verifies the scheduled result', async () => {
  mount();
  const user = await chooseSlot();
  expect(writes()).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Schedule and link appointment' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Schedule appointment' })).toHaveFocus());
  const availability = requests.filter(request => request.path === '/api/v2/scheduling/availability');
  expect(availability.map(({ query }) => Object.fromEntries(query))).toEqual(Array.from({ length: 2 }, () => ({ clinic_id: clinicId, service_id: serviceId, start_date: date, limit: '100' })));
  expect(writes()).toEqual([expect.objectContaining({ path: `${schedulePath}/commands`, body: {
    client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/), expected_referral_updated_at: updatedAt,
    clinic_id: clinicId, service_id: serviceId, session_id: sessionId, practitioner_user_id: practitionerId, starts_at: slot.start, ends_at: slot.end,
  } })]);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('requires and submits the reviewed reason for an overbook slot', async () => {
  slots = [{ ...slot, status: 'overbook_available' }];
  mount();
  const user = await chooseSlot();
  const submit = screen.getByRole('button', { name: 'Schedule and link appointment' });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Overbooking reason' }), { target: { value: '  Synthetic booking reason  ' } });
  await user.click(submit);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes().map(write => write.body.overbook_reason)).toEqual(['Synthetic booking reason']);
});

it('refuses a changed availability interval on the current exact-service and slot preflight', async () => {
  mount();
  const user = await chooseSlot();
  slots = [{ ...slot, end: `${date}T13:45:00Z` }];
  await user.click(screen.getByRole('button', { name: 'Schedule and link appointment' }));
  expect(await screen.findByText(/The referral or session changed/)).toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('cancels a pending exact-service check before sending any booking', async () => {
  mount();
  const user = await chooseSlot();
  pendingService = true;
  await user.click(screen.getByRole('button', { name: 'Schedule and link appointment' }));
  expect(await screen.findByRole('button', { name: 'Checking availability…' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(0);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('treats a mismatched scheduling response as unconfirmed and issues no second command', async () => {
  receivedMode = 'wrong-patient';
  mount();
  const user = await chooseSlot();
  await user.click(screen.getByRole('button', { name: 'Schedule and link appointment' }));
  expect(await screen.findByText(/The booking may already be saved/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Schedule and link appointment' })).not.toBeInTheDocument();
  expect(writes()).toHaveLength(1);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  currentReferral = { ...context, status: 'scheduled', scheduled_appointment_id: appointmentId };
  await user.click(screen.getByRole('button', { name: 'Refresh referral status' }));
  expect(await screen.findByRole('link', { name: 'Open linked appointment' })).toHaveAttribute('href', `/appointments/${appointmentId}`);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
});

it('holds the UUID and reviewed slot across a lost response so only the exact retry is sent', async () => {
  mount();
  const user = await chooseSlot();
  receivedMode = 'lost';
  await user.click(screen.getByRole('button', { name: 'Schedule and link appointment' }));
  const retry = await screen.findByRole('button', { name: 'Retry exact reviewed booking' });
  expect(writes()).toHaveLength(1);
  receivedMode = 'success';
  await user.click(retry);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(2);
  expect(writes()[1]).toEqual(writes()[0]);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('requires a matching original digest and separate acknowledgment after the body is discarded', async () => {
  const mounted = mount();
  const user = await chooseSlot();
  receivedMode = 'lost';
  await user.click(screen.getByRole('button', { name: 'Schedule and link appointment' }));
  await screen.findByRole('button', { name: 'Retry exact reviewed booking' });
  mounted.unmount();
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(principal, { authority: authorizationIdentity(actor), transport: getV2ClientScopeKey() });
  await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  mount();
  await user.click(screen.getByRole('button', { name: 'Schedule appointment' }));
  const check = await screen.findByRole('button', { name: 'Check original booking' });
  expect(screen.queryByRole('button', { name: 'Retry exact reviewed booking' })).not.toBeInTheDocument();
  receiptDigestMismatch = true;
  await user.click(check);
  await screen.findByText(/The original booking could not be confirmed/);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  receiptDigestMismatch = false;
  await user.click(check);
  const acknowledge = await screen.findByRole('button', { name: 'Acknowledge original booking' });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  expect(screen.getByRole('link', { name: 'Open booked appointment' })).toHaveAttribute('href', `/appointments/${appointmentId}`);
  await user.click(acknowledge);
  await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(0));
  expect(writes()).toHaveLength(1);
});
