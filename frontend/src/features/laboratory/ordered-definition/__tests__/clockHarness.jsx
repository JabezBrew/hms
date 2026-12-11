// Synthetic HTTP fixture using the real configured token/network/clock path.
// This helper does not authenticate a real actor or prove server persistence.
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { providerUser } from '@/features/auth/providerUser';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { clockToken, clockNetwork } from '@/features/auth/__tests__/clock-fixtures';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { activateWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { networkApi } from '@/features/settings/network/api';

export const json = (data, page) => new Response(JSON.stringify({ data, ...(page ? { page } : {}) }), { headers: { 'content-type': 'application/json' } });
export async function createClockHarness(respond = () => json({})) {
  const runtime = window.__HMS_RUNTIME_CONFIG__;
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  let bearer, token, binding, networkOverrides = {};
  const model = { user: null, decision: null, client: new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } }) };
  const fetchMock = vi.fn(async (url, options) => new URL(url).pathname === '/api/v2/auth/network-access'
    ? json({ ...clockNetwork(), ...networkOverrides }) : respond(url, options));
  vi.stubGlobal('fetch', fetchMock);
  configureV2ApiClient({ getAccessToken: () => bearer, getFacilityCode: () => 'QA28', canRefreshSession: () => false });
  async function confirm() {
    model.decision = await networkApi.current();
    binding.update({ confirmed: true, decision: model.decision });
  }
  async function replaceToken(next = clockToken({ ordinary: true })) {
    binding?.release(); token = next; bearer = token.access_token;
    model.user = providerUser(adaptV2AuthTokenResponse({ data: token }), 'QA28');
    const principal = { id: model.user.id, facility_id: model.user.accessContext.facility_id, active_profile: model.user.accessContext.active_profile,
      session_version: model.user.accessContext.session_version, permission_version: model.user.accessContext.permission_version };
    const authority = authorizationIdentity(model.user), transport = getV2ClientScopeKey();
    binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: JSON.stringify(principal) });
    activateWriteUncertainty(principal, { authority, transport });
    await confirm();
  }
  await replaceToken();
  function Wrapper({ children }) {
    return <AuthContext.Provider value={{ user: model.user }}><ReadOnlyModeProvider network={{ confirmed: true, decision: model.decision }}><QueryClientProvider client={model.client}>{children}</QueryClientProvider></ReadOnlyModeProvider></AuthContext.Provider>;
  }
  return { model, Wrapper, fetchMock, bearer: () => bearer, replaceToken,
    async updatePolicy(overrides) { networkOverrides = { ...networkOverrides, ...overrides }; await confirm(); },
    dispose() { binding?.release(); model.client.clear(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; },
  };
}
