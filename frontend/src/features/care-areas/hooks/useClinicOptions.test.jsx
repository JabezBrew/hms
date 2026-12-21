import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { careAreasApi } from '@/features/care-areas/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import { useClinicOptions } from './useCareAreaQueries';

vi.mock('@/features/care-areas/api', () => ({ careAreasApi: { clinicOptions: vi.fn() } }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
let user;
let client;

function Wrapper({ children }) {
  return (
    <AuthContext.Provider value={{ user, facilityCode: 'QA' }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </AuthContext.Provider>
  );
}

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  client = new QueryClient();
  user = {
    id: 'actor', role: 'doctor',
    adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] },
    accessContext: {
      facility_id: 'facility-a', active_profile: 'clinic',
      patient_visibility: ['demographics'], features: ['appointments'],
    },
  };
  careAreasApi.clinicOptions.mockResolvedValue({ options: [{ id: 'c1' }] });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.resetAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it('does not request clinics without current appointment read access', () => {
  user.adminAccess.capabilities = ['patient.demographics.view'];
  const hook = renderHook(() => useClinicOptions(null), { wrapper: Wrapper });
  expect(hook.result.current.data).toBeUndefined();
  expect(careAreasApi.clinicOptions).not.toHaveBeenCalled();
});

it('drops the clinic directory as soon as the facility or permission changes', async () => {
  const hook = renderHook(() => useClinicOptions(null), { wrapper: Wrapper });
  await waitFor(() => expect(hook.result.current.data?.options[0].id).toBe('c1'));
  careAreasApi.clinicOptions.mockImplementationOnce(() => new Promise(() => {}));
  user.accessContext.facility_id = 'facility-b';
  hook.rerender();
  expect(hook.result.current.data).toBeUndefined();
  const pending = careAreasApi.clinicOptions.mock.calls[1][0].signal;
  user.accessContext.patient_visibility = [];
  hook.rerender();
  expect(pending.aborted).toBe(true);
  expect(hook.result.current.data).toBeUndefined();
  expect(careAreasApi.clinicOptions).toHaveBeenCalledTimes(2);
});
