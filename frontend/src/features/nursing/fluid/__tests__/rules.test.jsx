import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import FluidRulesPage from '../FluidRulesPage';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ModeledReadOnlyModeProvider as ReadOnlyModeProvider } from '@/tests/networkClockModel';
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { activateWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
let allowed = true;
const actor = () => ({ id: 'f3000000-0000-4000-8000-000000000001', accessContext: { facility_id: 'f3000000-0000-4000-8000-000000000002', active_profile: 'hospital' }, adminAccess: { capabilities: allowed ? ['admin.authority.manage'] : [] } });
const network = { confirmed: true, decision: { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 } };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const originalFetch = globalThis.fetch; const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
let settings; let writes; let unknown; let conflict;
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); allowed = true; unknown = false; conflict = false; writes = []; settings = { version: 1, configured: true, values: { min_daily_intake_target: 1500, max_daily_output_threshold: 3000, negative_balance_alert_threshold: -500, positive_balance_alert_threshold: 2000, enable_intake_alerts: false, enable_output_alerts: false, enable_balance_alerts: false } }; window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; __resetV2ApiClientForTests(); configureV2ApiClient({ getAccessToken: () => 'synthetic-token', getFacilityCode: () => 'HMS', canRefreshSession: () => false }); const user = actor(); const principal = { id: user.id, facility_id: user.accessContext.facility_id, active_profile: 'hospital' }; const guard = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), principal }); guard.update(network); activateWriteUncertainty(principal); globalThis.fetch = vi.fn(async (_url, options) => { if (options.method !== 'POST') return json({ data: settings }); const body = JSON.parse(options.body); writes.push(body); if (unknown) return json({ error: { code: 'fluid_write_unconfirmed', message: 'Unconfirmed write' } }, 409); if (conflict) { settings = { ...settings, version: 2 }; return json({ error: { code: 'fluid_observation_conflict', message: 'Facility rules changed. Reload before continuing.' } }, 409); } settings = { ...settings, values: body.values, version: body.expected_version + 1 }; return json({ data: settings }); }); });
afterEach(() => { globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = originalRuntime; __resetV2ApiClientForTests(); vi.unstubAllGlobals(); });
function page() { return render(<AuthContext.Provider value={{ user: actor() }}><ReadOnlyModeProvider network={network}><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 1 } } })}><MemoryRouter><HelmetProvider><BreadcrumbProvider><FluidRulesPage /></BreadcrumbProvider></HelmetProvider></MemoryRouter></QueryClientProvider></ReadOnlyModeProvider></AuthContext.Provider>); }
async function review() { fireEvent.change(await screen.findByLabelText('Reason for this rule version'), { target: { value: 'Synthetic reviewed daily policy' } }); fireEvent.change(screen.getByLabelText('Intake target (ml per UTC day)'), { target: { value: '1600' } }); fireEvent.click(screen.getByRole('switch', { name: 'Assess intake below target' })); fireEvent.click(screen.getByRole('button', { name: 'Review rule change' })); }
it('publishes only a reviewed complete facility version with reason and explicit enabled flags', async () => { page(); await review(); expect(writes).toHaveLength(0); fireEvent.click(screen.getByRole('button', { name: 'Publish reviewed rules' })); expect(await screen.findByText('Facility rule version 2 confirmed.')).toBeInTheDocument(); expect(writes).toHaveLength(1); expect(writes[0]).toMatchObject({ expected_version: 1, reason: 'Synthetic reviewed daily policy', values: { min_daily_intake_target: 1600, enable_intake_alerts: true, enable_output_alerts: false } }); expect(writes[0].client_request_id).toMatch(/^[0-9a-f-]{36}$/); });
it('retains an unknown rule command and retries the exact UUID/version/values with no automatic retry', async () => { unknown = true; page(); await review(); fireEvent.click(screen.getByRole('button', { name: 'Publish reviewed rules' })); await screen.findByText(/This change may already be saved/); expect(writes).toHaveLength(1); expect(screen.getByLabelText('Intake target (ml per UTC day)')).toBeDisabled(); expect(screen.queryByRole('button', { name: 'Reload current rules' })).not.toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Retry exact rule change' })); await waitFor(() => expect(writes).toHaveLength(2)); expect(writes[1]).toEqual(writes[0]); });
it('requires a fresh explicit review after a definite optimistic-version conflict', async () => { conflict = true; page(); await review(); fireEvent.click(screen.getByRole('button', { name: 'Publish reviewed rules' })); await screen.findByText(/Facility rules changed/); fireEvent.click(screen.getByRole('button', { name: 'Reload current rules' })); await screen.findByText('Facility rules · version 2'); expect(screen.getByLabelText('Reason for this rule version')).toHaveValue(''); expect(writes).toHaveLength(1); });
it('does not load or expose facility writes without explicit configuration permission', () => { allowed = false; page(); expect(screen.getByText('Facility configuration access required')).toBeInTheDocument(); expect(globalThis.fetch).not.toHaveBeenCalled(); });

it.each([
  ['Intake target (ml per UTC day)', 'min_daily_intake_target'],
  ['High output threshold (ml per UTC day)', 'max_daily_output_threshold'],
  ['Negative balance threshold (ml)', 'negative_balance_alert_threshold'],
  ['Positive balance threshold (ml)', 'positive_balance_alert_threshold'],
])('requires an explicit value for %s and accepts zero', async (label, key) => {
  page();
  const field = await screen.findByLabelText(label);
  fireEvent.change(field, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Reason for this rule version'), { target: { value: 'Synthetic rule review' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review rule change' }));
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription('Enter a threshold in millilitres.');
  expect(screen.queryByRole('button', { name: 'Publish reviewed rules' })).toBeNull();
  expect(writes).toHaveLength(0);

  fireEvent.change(field, { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review rule change' }));
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Publish reviewed rules' }));
  expect(await screen.findByText('Facility rule version 2 confirmed.')).toBeInTheDocument();
  expect(writes).toHaveLength(1);
  expect(writes[0].values[key]).toBe(0);
});
