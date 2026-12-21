import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import { MemoryRouter } from 'react-router-dom';
import SecuritySettingsPage from '@/features/settings/pages/SecuritySettingsPage';
import MFAStatus from '../MFAStatus';
import { authApi } from '@/lib/api/auth';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, v2Request } from '@/lib/api/v2/session';
import { challengeId, credential, failure, fixtureClock, json, jwtFor, keyId, options, token } from '@/features/auth/__tests__/fixtures';

let runtime; let client; let handler; let proof; let reauthenticate; let create; let copy; let currentUser; let bearer;
const row = { id: keyId, label: 'Synthetic key', created_at: '2026-10-01T00:00:00Z', last_used_at: null, disabled_at: null };
const keyPage = (rows = [row], page = { has_next: false, next_cursor: null }) => new Response(JSON.stringify({ data: rows, page }), { headers: { 'content-type': 'application/json' } });
function User(raw) { return { id: raw.id, email: raw.email, facilityCode: raw.facility_code, adminAccess: { capabilities: raw.permissions }, accessContext: { ...raw } }; }
function Wrap({ user = currentUser }) { return <AuthContext.Provider value={{ user, reauthenticate }}><QueryClientProvider client={client}><MFAStatus /></QueryClientProvider></AuthContext.Provider>; }
const status = () => { const now = Date.now(); return { auth_clock: fixtureClock(now, bearer), assurance: proof, password_verified_at: new Date(now - 1000).toISOString(), password_fresh_until: new Date(now + 899000).toISOString() }; };
const originalCredentials = Object.getOwnPropertyDescriptor(navigator, 'credentials');
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
beforeEach(() => {
  const session = token('passkey'); const second = Math.floor(Date.now() / 1000); bearer = jwtFor(session, { iat: second, exp: second + 600, auth_time: second - 5 });
  runtime = window.__HMS_RUNTIME_CONFIG__; window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' }; __resetV2ApiClientForTests(); configureV2ApiClient({ getAccessToken: () => bearer, getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 2 } } }); currentUser = User(session.user); proof = session.user.auth_security.session_assurance; reauthenticate = vi.fn().mockResolvedValue(currentUser); create = vi.fn().mockResolvedValue({ ...credential(), response: { ...credential().response, attestationObject: new Uint8Array([4]).buffer } }); copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('PublicKeyCredential', class {}); Object.defineProperty(navigator, 'credentials', { configurable: true, value: { create, get: vi.fn().mockResolvedValue(credential()) } }); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  handler = async (path) => path.endsWith('/auth/assurance') ? json(status()) : path.endsWith('/auth/mfa/passkeys') ? keyPage() : path.endsWith('/register/options') ? json({ ...options(), user: { id: 'AQI', name: 'synthetic@example.test', displayName: 'Synthetic' }, rp: { id: 'localhost', name: 'Synthetic' }, pubKeyCredParams: [] }) : path.endsWith('/register/verify') ? json({ verified: true }) : path.endsWith('/recovery-codes') ? json({ codes: ['SYNTHETIC-CODE-ONE', 'SYNTHETIC-CODE-TWO'] }) : json(row);
  vi.stubGlobal('fetch', vi.fn((url, request) => handler(new URL(url).pathname, request, new URL(url).searchParams)));
});
afterEach(() => { cleanup(); client.clear(); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = runtime; vi.unstubAllGlobals(); if (originalCredentials) Object.defineProperty(navigator, 'credentials', originalCredentials); else delete navigator.credentials; if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard); else delete navigator.clipboard; vi.useRealTimers(); });
async function fresh() { render(<Wrap />); await screen.findByDisplayValue('Synthetic key'); await waitFor(() => expect(screen.getByText('Add passkey')).toBeEnabled()); }
async function replace() { fireEvent.change(screen.getByLabelText('Current password (when confirmation is required)'), { target: { value: 'Synthetic current password' } }); fireEvent.click(screen.getByRole('button', { name: 'Replace recovery codes' })); fireEvent.click(screen.getByRole('button', { name: 'Replace codes' })); }

it('offers passwords and active sessions without querying or displaying factors', async () => {
  handler = async () => json([]);
  render(
    <MemoryRouter>
      <AuthContext.Provider value={{ user: currentUser }}>
        <QueryClientProvider client={client}><PageMetaProvider><SecuritySettingsPage /></PageMetaProvider></QueryClientProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { name: 'Change Password' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Active Sessions' })).toBeVisible();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/api/v2/auth/sessions']);
  expect(screen.queryByText(/passkey|multi.factor|recovery codes|authenticator/i)).toBeNull();
});

describe('inactive passkey component with a simulated factor service', () => {
  // These three operations are absent from the password-only client. Keep
  // exercising the dormant component without enabling the production bridge.
  beforeEach(() => {
    const post = async (path, body, signal) => (await v2Request({ method: 'POST', path, body, signal })).data;
    vi.spyOn(authApi, 'mfaWebAuthnRegistrationOptions').mockImplementation((session, { signal }) =>
      post('/api/v2/auth/mfa/webauthn/register/options', { mfa_session: session }, signal));
    vi.spyOn(authApi, 'mfaWebAuthnRegistrationVerify').mockImplementation((value, session, { signal }) =>
      post('/api/v2/auth/mfa/webauthn/register/verify', { credential: value, mfa_session: session }, signal));
    vi.spyOn(authApi, 'mfaRecoveryGenerate').mockImplementation(({ currentPassword, signal }) =>
      post('/api/v2/auth/mfa/recovery-codes', { current_password: currentPassword }, signal));
  });
  afterEach(() => vi.restoreAllMocks());
  it('separates recovery assurance from enrolled keys and offers no TOTP or password-only key setup', async () => { proof = token('recovery').user.auth_security.session_assurance; render(<Wrap />); await screen.findByText('Signed in using recovery. Passkey-required changes remain unavailable.'); expect(screen.getByText('Add passkey')).toBeDisabled(); expect(screen.queryByText(/Set Up App/)).not.toBeInTheDocument(); expect(screen.getByText(/First-key setup uses an identity-checked operator token/)).toBeInTheDocument(); });
  it('uses current-session assertion and explicit password confirmation without a new login', async () => { await fresh(); fireEvent.change(screen.getByLabelText('Current password (when confirmation is required)'), { target: { value: 'Synthetic password ' } }); fireEvent.click(screen.getByText('Verify an existing passkey')); await waitFor(() => expect(reauthenticate).toHaveBeenCalledWith(currentUser.email, 'Synthetic password ', 'HMS', { signal: expect.any(AbortSignal) })); expect(screen.getByLabelText('Current password (when confirmation is required)')).toHaveValue(''); expect(fetch.mock.calls.some(([url]) => url.endsWith('/auth/login'))).toBe(false); });
  it('registers against the exact challenge only after current fresh proof', async () => { await fresh(); fireEvent.click(screen.getByText('Add passkey')); await screen.findByText('The security change was confirmed.'); const body = JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/register/verify'))[1].body); expect(body).toMatchObject({ mfa_session: challengeId, credential: { id: 'synthetic-browser-credential' } }); expect(create).toHaveBeenCalledTimes(1); });
  it('does not claim registration from a malformed verified response', async () => { const base = handler; handler = async (path, request) => path.endsWith('/register/verify') ? json({ verified: false }) : base(path, request); await fresh(); fireEvent.click(screen.getByText('Add passkey')); await screen.findByText(/security change could not be confirmed and may already be saved/); expect(screen.queryByText('The security change was confirmed.')).not.toBeInTheDocument(); expect(screen.getByText('Add passkey')).toBeDisabled(); });
  it('reports browser cancellation without claiming verification or silently retrying', async () => { create.mockRejectedValue(new DOMException('Synthetic cancellation', 'NotAllowedError')); await fresh(); fireEvent.click(screen.getByText('Add passkey')); await screen.findByText(/cancelled or not approved/); expect(fetch.mock.calls.some(([url]) => url.endsWith('/register/verify'))).toBe(false); expect(create).toHaveBeenCalledTimes(1); });
  it('aborts a pending ceremony on leaving the security view', async () => { let finish; create.mockImplementation(() => new Promise((resolve) => { finish = resolve; })); const view = render(<Wrap />); await screen.findByDisplayValue('Synthetic key'); fireEvent.click(screen.getByText('Add passkey')); await waitFor(() => expect(finish).toBeTypeOf('function')); const signal = create.mock.calls[0][0].signal; view.unmount(); expect(signal.aborted).toBe(true); await act(async () => finish(credential())); expect(fetch.mock.calls.some(([url]) => url.endsWith('/register/verify'))).toBe(false); });
  it('renames the selected key with exact metadata and explicit last-key disable rejection', async () => { let renamed = false; const base = handler; handler = async (path, request) => { if (path.endsWith(`/${keyId}`) && request.method === 'PATCH') { renamed = true; return json({ ...row, label: 'Reviewed synthetic key' }); } if (path.endsWith('/disable')) return failure('last_usable_passkey'); return base(path, request); }; await fresh(); fireEvent.change(screen.getByLabelText('Passkey name'), { target: { value: 'Reviewed synthetic key' } }); fireEvent.click(screen.getByText('Save name')); await waitFor(() => expect(renamed).toBe(true)); await waitFor(() => expect(screen.getByText('Disable passkey')).toBeEnabled()); fireEvent.click(screen.getByText('Disable passkey')); fireEvent.click(screen.getAllByText('Disable passkey').at(-1)); await screen.findByText('Synthetic operation denied.'); expect(JSON.parse(fetch.mock.calls.find(([, request]) => request.method === 'PATCH')[1].body)).toEqual({ label: 'Reviewed synthetic key' }); });
  it('shows recovery codes once, clears password, and supports deliberate copy/hide/clear', async () => { await fresh(); await replace(); await screen.findByText('SYNTHETIC-CODE-ONE'); expect(screen.getByLabelText('Current password (when confirmation is required)')).toHaveValue(''); const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true); fireEvent.click(screen.getByText('Copy codes')); expect(copy).not.toHaveBeenCalled(); fireEvent.click(screen.getByText('Copy codes')); confirm.mockRestore(); await waitFor(() => expect(copy).toHaveBeenCalledWith('SYNTHETIC-CODE-ONE\nSYNTHETIC-CODE-TWO')); fireEvent.click(screen.getByText('Hide codes')); expect(screen.queryByText('SYNTHETIC-CODE-ONE')).not.toBeInTheDocument(); fireEvent.click(screen.getByText('Show codes')); fireEvent.click(screen.getByText('Done')); expect(screen.queryByLabelText('New recovery codes')).not.toBeInTheDocument(); expect(JSON.stringify(localStorage)).not.toContain('SYNTHETIC-CODE'); });
  it('cancels recovery replacement before any write', async () => { await fresh(); fireEvent.change(screen.getByLabelText('Current password (when confirmation is required)'), { target: { value: 'Synthetic password' } }); fireEvent.click(screen.getByText('Replace recovery codes')); fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(fetch.mock.calls.some(([url]) => url.endsWith('/recovery-codes'))).toBe(false); });
  it('preserves returned one-time codes on failed refresh and denies another mutation', async () => { let saved = false; const base = handler; handler = async (path, request) => { if (path.endsWith('/recovery-codes')) { saved = true; return json({ codes: ['SYNTHETIC-ONLY-RETURN'] }); } if (saved) return failure('status_unavailable', 503); return base(path, request); }; await fresh(); await replace(); await screen.findByText('SYNTHETIC-ONLY-RETURN'); await waitFor(() => expect(screen.getByText('Add passkey')).toBeDisabled()); expect(screen.getByText('SYNTHETIC-ONLY-RETURN')).toBeInTheDocument(); });
  it('does not retry lost replacement and warns that previous codes may be invalid', async () => { const base = handler; handler = async (path, request) => { if (path.endsWith('/recovery-codes')) throw new TypeError('Synthetic response lost'); return base(path, request); }; await fresh(); await replace(); await screen.findByText(/Old recovery codes may already be invalid/); expect(fetch.mock.calls.filter(([url]) => url.endsWith('/recovery-codes'))).toHaveLength(1); expect(screen.getByText('Add passkey')).toBeDisabled(); });
  it('keeps an explicit uncertain409 replacement locked rather than presenting a definite rejection', async () => { const base = handler; handler = async (path, request) => path.endsWith('/recovery-codes') ? failure('factor_write_unconfirmed', 409) : base(path, request); await fresh(); await replace(); await screen.findByText(/Old recovery codes may already be invalid/); expect(fetch.mock.calls.filter(([url]) => url.endsWith('/recovery-codes'))).toHaveLength(1); expect(screen.getByText('Add passkey')).toBeDisabled(); });
  it('removes copied one-time codes immediately when the current account changes', async () => { const view = render(<Wrap />); await screen.findByDisplayValue('Synthetic key'); await replace(); await screen.findByText('SYNTHETIC-CODE-ONE'); view.rerender(<Wrap user={{ ...currentUser, id: '99999999-0000-4000-8000-000000000099' }} />); expect(screen.queryByText('SYNTHETIC-CODE-ONE')).not.toBeInTheDocument(); });
  it('removes fresh-factor affordances at the exact local expiry without a new response', async () => { vi.useFakeTimers({ shouldAdvanceTime: true }); proof = { ...proof, expires_at: new Date(Date.now() + 1000).toISOString() }; await fresh(); await act(async () => vi.advanceTimersByTimeAsync(1000)); expect(screen.getByText('Add passkey')).toBeDisabled(); expect(screen.queryByText('A passkey verified this sign-in recently.')).not.toBeInTheDocument(); });

});
