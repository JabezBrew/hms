import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  usePatientChronicleStartup,
  useRegisterPatient,
  useUpdatePatient,
  usePatientCurrentContexts,
  usePatientHistory,
  usePatientIdentityLookup,
  usePatientIdentityLookupSession,
} from '../usePatientQueries';
import { omniSearchKeys } from '@/shared/lib/omniSearchKeys';
import { patientsApi } from '@/features/patients/api';
import { createClockHarness } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';

vi.mock('@/features/patients/api', () => ({
  patientsApi: {
    getCurrentContexts: vi.fn(),
    getPatientHistory: vi.fn(),
    getPatientChronicleStartup: vi.fn(),
    getIdentityLookup: vi.fn(),
    lookupIdentity: vi.fn(),
    registerPatient: vi.fn(),
    updatePatient: vi.fn(),
  },
}));

let harness;
const createWrapperWithClient = () => ({ queryClient: harness.model.client, wrapper: harness.Wrapper });
afterEach(() => { cleanup(); harness?.dispose(); });

function createWrapper() {
  return createWrapperWithClient().wrapper;
}

describe('usePatientQueries Rust V2 behavior', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    patientsApi.getCurrentContexts.mockResolvedValue({
      patient_id: 'patient-1',
      outpatient: [],
      inpatient: [],
      emergency: [],
    });
    patientsApi.getPatientHistory.mockResolvedValue([]);
    patientsApi.getPatientChronicleStartup.mockResolvedValue({ patient: { id: 'patient-1' } });
    patientsApi.getIdentityLookup.mockResolvedValue({
      lookup_id: 'lookup-1',
      candidates: [],
      strong_duplicate_found: false,
    });
    patientsApi.lookupIdentity.mockResolvedValue({
      lookup_id: 'lookup-1',
      candidates: [],
      strong_duplicate_found: false,
    });
    harness = await createClockHarness();
  });

  it('expires cached omni misses and previous identities after registration and changes', async () => {
    const { queryClient, wrapper } = createWrapperWithClient();
    const key = omniSearchKeys.results({ scope: 'current', q: 'Synthetic', limit: 5 });
    const { result } = renderHook(() => ({
      register: useRegisterPatient(),
      update: useUpdatePatient(),
    }), { wrapper });
    queryClient.setQueryData(key, { patients: [] });
    await act(async () => { await result.current.register.mutateAsync({}); });
    expect(queryClient.getQueryState(key).isInvalidated).toBe(true);
    queryClient.setQueryData(key, { patients: [{ id: 'patient-1' }] });
    await act(async () => {
      await result.current.update.mutateAsync({ id: 'patient-1', data: { first_name: 'New' } });
    });
    expect(queryClient.getQueryState(key).isInvalidated).toBe(true);
  });

  it('threads React Query AbortSignal into patient history reads', async () => {
    renderHook(() => usePatientHistory('patient-1'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(patientsApi.getPatientHistory).toHaveBeenCalledWith('patient-1', {
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('threads React Query AbortSignal into shaped Chronicle startup reads', async () => {
    renderHook(() => usePatientChronicleStartup('patient-1', {}, { enabled: true }), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(patientsApi.getPatientChronicleStartup).toHaveBeenCalledWith('patient-1', {}, {
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('threads React Query AbortSignal into current context reads', async () => {
    renderHook(() => usePatientCurrentContexts('patient-1'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(patientsApi.getCurrentContexts).toHaveBeenCalledWith('patient-1', {
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('runs identity lookup as a mutation so raw identity fields never become query keys', async () => {
    const { queryClient, wrapper } = createWrapperWithClient();
    const { result } = renderHook(() => usePatientIdentityLookup(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        first_name: 'Ama',
        last_name: 'Mensah',
        date_of_birth: '1989-04-15',
        phone_number: '0240000000',
      });
    });

    expect(patientsApi.lookupIdentity).toHaveBeenCalledWith({
      first_name: 'Ama',
      last_name: 'Mensah',
      date_of_birth: '1989-04-15',
      phone_number: '0240000000',
    });
    const serializedQueryKeys = JSON.stringify(
      queryClient.getQueryCache().getAll().map((query) => query.queryKey),
    );
    expect(serializedQueryKeys).not.toContain('Ama');
    expect(serializedQueryKeys).not.toContain('Mensah');
    expect(serializedQueryKeys).not.toContain('1989-04-15');
    expect(serializedQueryKeys).not.toContain('0240000000');
  });

  it('restores identity lookup sessions by opaque lookup id only', async () => {
    const { queryClient, wrapper } = createWrapperWithClient();
    renderHook(() => usePatientIdentityLookupSession('lookup-1'), { wrapper });

    await waitFor(() => {
      expect(patientsApi.getIdentityLookup).toHaveBeenCalledWith('lookup-1', {
        signal: expect.any(AbortSignal),
      });
    });
    const serializedQueryKeys = JSON.stringify(
      queryClient.getQueryCache().getAll().map((query) => query.queryKey),
    );
    expect(serializedQueryKeys).toContain('lookup-1');
    expect(serializedQueryKeys).not.toContain('Ama');
    expect(serializedQueryKeys).not.toContain('1989-04-15');
  });
});
