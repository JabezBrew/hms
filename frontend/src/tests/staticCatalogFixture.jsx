import { webcrypto } from 'node:crypto';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { __resetCockpitCacheForTests, __setCockpitCacheAdapterForTests } from '@/lib/cockpit-cache';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';

export function catalogFixture() {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  __resetV2ApiClientForTests();
  const records = new Map();
  const adapter = {
    getRecord: vi.fn(async id => structuredClone(records.get(id))),
    putRecord: vi.fn(async record => records.set(record.id, structuredClone(record))),
    deleteRecord: vi.fn(async id => records.delete(id)),
    clearRecords: vi.fn(async () => records.clear()),
    listRecords: vi.fn(async () => Array.from(records.values())),
  };
  __setCockpitCacheAdapterForTests(adapter);

  const user = {
    id: '10101010-0000-4000-8000-000000000002', facilityCode: 'QA',
    accessContext: { facility_id: '10101010-0000-4000-8000-000000000001', active_profile: 'hospital',
      session_version: 1, permission_version: 1, patient_visibility: ['demographics'], features: ['laboratory', 'appointments', 'wards', 'encounters'] },
    adminAccess: { capabilities: ['system.deployment_capabilities.view', 'appointment.view', 'patient.demographics.view',
      'ward.view', 'clinical_documentation.view', 'laboratory.order.manage'] },
  };
  const network = {
    confirmed: true, decision: { access_allowed: true, classification: 'onsite', read_only: false, policy_version: 1 },
  };
  const auth = { user, isAuthenticated: true, sessionReady: true, getAccessToken: () => 'synthetic.token.payload',
    getSessionBudget: () => ({ remaining: 600_000, localRemaining: 600_000, checking: false }) };
  configureV2ApiClient({ getAccessToken: auth.getAccessToken, getFacilityCode: () => user.facilityCode });
  const binding = bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user),
    principal: { id: user.id, facility_id: user.accessContext.facility_id },
    readOwnerValue: JSON.stringify([user.id, user.accessContext]),
  });
  binding.update(network);
  const createClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  function Wrapper({ children }) {
    const [client] = useState(createClient);
    return <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth}>
        <ModeledReadOnlyModeProvider network={network}>{children}</ModeledReadOnlyModeProvider>
      </AuthContext.Provider>
    </QueryClientProvider>;
  }
  function reset() {
    binding.release();
    __resetV2ApiClientForTests();
    __resetCockpitCacheForTests();
    vi.unstubAllGlobals();
  }
  return { wrapper: Wrapper, records, adapter, user, auth, network, binding, createClient, reset };
}
