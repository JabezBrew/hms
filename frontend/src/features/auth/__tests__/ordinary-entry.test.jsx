import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/lib/auth';
import { AuthContext } from '@/lib/auth/AuthContext';
import { queryClient } from '@/lib/react-query';
import { NetworkAccessBoundary } from '@/features/settings/network/NetworkAccessBoundary';
import { IdentityVerificationNotice } from '../IdentityVerificationNotice';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { providerUser } from '../providerUser';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/session';
import { authorizationScope } from '@/shared/lib/authorizationScope';
import { clearWorkflowContinuity } from '@/shared/lib/workflowContinuity';
import { publishFactorRequirement, dismissFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import { token, jwtFor, credential, options, json, failure, networkDecision, ordinaryToken, fixtureClock } from './fixtures';
let auth, initial, routes, ordinary, finish; const runtime=window.__HMS_RUNTIME_CONFIG__;
function Probe(){auth=useAuth();return <><button onClick={()=>auth.login('synthetic@example.test','Synthetic password','HMS').catch(()=>{})}>Sign in synthetic actor</button>{auth.user&&<NetworkAccessBoundary><p>Synthetic authorized workspace</p><button onClick={()=>auth.reauthenticate(auth.user.email,'Synthetic exact password','HMS').then(()=>{finish=true;}).catch(()=>{finish=false;})}>Confirm this session</button></NetworkAccessBoundary>}</>;}
beforeEach(()=>{vi.stubGlobal('crypto',webcrypto);localStorage.clear();sessionStorage.clear();queryClient.clear();queryClient.setDefaultOptions({queries:{retry:false,gcTime:0},mutations:{retry:false}});__resetV2ApiClientForTests();clearWorkflowContinuity();dismissFactorRequirement();window.__HMS_RUNTIME_CONFIG__={apiMode:'rust-v2',v2ApiBaseUrl:'http://localhost/api/v2',defaultFacilityCode:'HMS'};routes=[];finish=null;ordinary=true;vi.stubGlobal('PublicKeyCredential',class{});vi.stubGlobal('navigator',{...navigator,credentials:{get:vi.fn().mockResolvedValue(credential())}});
  vi.stubGlobal('fetch', vi.fn(async (url, request) => {
    const path = new URL(url).pathname;
    routes.push(path);
    if (path.endsWith('/auth/login')) return json(initial);
    if (path.endsWith('/auth/network-access')) return json(networkDecision(request.headers.Authorization?.replace('Bearer ', '')));
    if (path.endsWith('/auth/reauthenticate')) return json(confirmation());
    if (path.endsWith('/assurance/options')) return ordinary ? failure('factor_required', 403) : json(options());
    if (path.endsWith('/assurance/verify')) return json(confirmation());
    return json({});
  }));
});
afterEach(()=>{cleanup();queryClient.clear();__resetV2ApiClientForTests();clearWorkflowContinuity();dismissFactorRequirement();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.restoreAllMocks();window.__HMS_RUNTIME_CONFIG__=runtime;});
function setup(enrolled) {
  ordinary = !enrolled;
  initial = token(enrolled ? 'passkey' : null, {
    permissions: ['inventory.view', 'inventory.manage', 'patient.demographics.view'],
    features: ['inventory'], patient_visibility: ['demographics'],
  });
  const issued = Date.parse(initial.user.auth_security.auth_clock.issuer_observed_at);
  initial.access_token = jwtFor(initial, { auth_time: Math.floor(issued / 1000) - 120 }, issued);
}

function confirmation() {
  // Sample once during the actual request. Independent wall clock reads can
  // place the proof outside the measured lifetime of a submillisecond response.
  const now = Date.now();
  const refreshed = structuredClone(initial);
  const security = refreshed.user.auth_security;
  security.assurance_version++;
  if (!ordinary) {
    security.session_assurance.verified_at = new Date(now).toISOString();
    security.session_assurance.expires_at = new Date(now + 900_000).toISOString();
  }
  refreshed.access_token = jwtFor(refreshed, { auth_time: Math.floor(now / 1000) }, now);
  security.auth_clock = fixtureClock(now, refreshed.access_token);
  return ordinary ? ordinaryToken(refreshed) : refreshed;
}

it.each([false,true])('real ordinary/enrolled facts choose the supported current-session proof, enrolled=%s',async enrolled=>{setup(enrolled);render(<QueryClientProvider client={queryClient}><MemoryRouter><AuthProvider><Probe/></AuthProvider></MemoryRouter></QueryClientProvider>);fireEvent.click(await screen.findByText('Sign in synthetic actor'));await screen.findByText('Synthetic authorized workspace');fireEvent.click(screen.getByText('Confirm this session'));await waitFor(()=>expect(finish).not.toBeNull());expect(finish).toBe(true);expect(auth.user.accessContext.auth_security.assurance_version).toBe(2);expect(routes.filter(path=>path.endsWith('/auth/login'))).toHaveLength(1);expect(routes.some(path=>path.endsWith('/auth/logout'))).toBe(false);expect(routes.some(path=>path.endsWith('/auth/reauthenticate'))).toBe(!enrolled);expect(navigator.credentials.get).toHaveBeenCalledTimes(enrolled?1:0);if(!enrolled)expect(routes.some(path=>path.includes('/assurance/'))).toBe(false);});
it('offers password confirmation to the actual ordinary account without inventing a passkey requirement',()=>{setup(false);const user=providerUser(adaptV2AuthTokenResponse({data:initial}));configureV2ApiClient({getAccessToken:()=>initial.access_token,getFacilityCode:()=> 'HMS'});render(<AuthContext.Provider value={{user,reauthenticate:vi.fn()}}><IdentityVerificationNotice/></AuthContext.Provider>);act(()=>publishFactorRequirement(authorizationScope(user,getV2ClientScopeKey())));fireEvent.click(screen.getByRole('button',{name:'Verify identity'}));expect(screen.getByRole('button',{name:'Confirm password'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Use passkey'})).not.toBeInTheDocument();});
