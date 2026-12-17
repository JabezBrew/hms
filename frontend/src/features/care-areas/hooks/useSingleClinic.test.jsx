import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { careAreasApi } from '@/features/care-areas/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import { useSingleClinic } from './useCareAreaQueries';

vi.mock('@/features/care-areas/api', () => ({ careAreasApi: { singleActiveClinic: vi.fn() } }));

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
  careAreasApi.singleActiveClinic.mockResolvedValue('c1');
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.resetAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it('never requests clinic shortcuts without a visible area and current appointment read access', () => {
  const hook = renderHook((enabled) => useSingleClinic(enabled), { wrapper: Wrapper, initialProps: false });
  user.role = 'inpatient_doctor';
  hook.rerender(true);
  user.role = 'doctor';
  user.adminAccess.capabilities = ['patient.demographics.view'];
  hook.rerender(true);
  expect(hook.result.current).toBeNull();
  expect(careAreasApi.singleActiveClinic).not.toHaveBeenCalled();
});

it('drops the cached shortcut as soon as the facility or permission changes', async () => {
  const hook = renderHook(() => useSingleClinic(true), { wrapper: Wrapper });
  await waitFor(() => expect(hook.result.current).toBe('c1'));
  careAreasApi.singleActiveClinic.mockImplementationOnce(() => new Promise(() => {}));
  user.accessContext.facility_id = 'facility-b';
  hook.rerender();
  expect(hook.result.current).toBeNull();
  const pending = careAreasApi.singleActiveClinic.mock.calls[1][0].signal;
  user.accessContext.patient_visibility = [];
  hook.rerender();
  expect(pending.aborted).toBe(true);
  expect(hook.result.current).toBeNull();
  expect(careAreasApi.singleActiveClinic).toHaveBeenCalledTimes(2);
});
