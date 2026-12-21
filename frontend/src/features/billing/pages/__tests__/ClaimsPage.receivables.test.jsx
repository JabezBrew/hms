import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import ClaimsPage from '../ClaimsPage';

const CLAIM_ID = '812dd88d-fc21-4175-a9ec-20b14bc86af9';
const ACTOR = {
  role: 'billing',
  id: 'e03faede-3fd2-4568-803e-75faec73276d',
  facilityCode: 'HMS',
  adminAccess: { capabilities: ['nhis.claim.manage', 'patient.demographics.view'] },
  accessContext: { facility_id: '6b26cc23-473f-4838-8fbc-5ee10c32bbc6', active_profile: 'hospital',
    features: ['billing', 'nhis'], patient_visibility: ['demographics', 'billing'] },
};
const claim = {
  id: CLAIM_ID,
  claim_number: 'SYNTHETIC-CLAIM-1',
  nhis_service_code: 'COVERED-1',
  clinical_notes: 'Unrelated clinical narrative',
  status: 'submitted',
  amount_minor: 40000,
  currency: 'GHS',
  payer_receivable_minor: 31235,
  patient_liability_minor: 0,
  written_off_minor: 8765,
  reconciled_at: '2026-05-12T12:00:00Z',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('NHIS receivables for the current selected claim', () => {
  let client;
  let decision;
  let readClaim;
  const priorRuntime = window.__HMS_RUNTIME_CONFIG__;

  beforeEach(async () => {
    __resetV2ApiClientForTests();
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
    const token = clockToken();
    configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
    const binding = bindNetworkAccessGuard({
      transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(ACTOR),
      principal: { id: ACTOR.id, facility_id: ACTOR.accessContext.facility_id, active_profile: 'hospital' },
    });
    readClaim = vi.fn(() => json({ data: claim }));
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/v2/auth/network-access') return json({ data: clockNetwork() });
      if (pathname === '/api/v2/nhis/claims') {
        return json({
          data: [{ ...claim, payer_receivable_minor: 1, written_off_minor: 1 }],
          page: { limit: 20, has_next: false, next_cursor: null },
        });
      }
      if (pathname === `/api/v2/nhis/claims/${CLAIM_ID}` && options.method === 'GET') return readClaim(options);
      throw new Error('Unexpected claim test request');
    }));
    decision = await networkApi.current();
    binding.update({ confirmed: true, decision });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    client.clear();
    __resetV2ApiClientForTests();
    vi.unstubAllGlobals();
    window.__HMS_RUNTIME_CONFIG__ = priorRuntime;
  });

  function page(actor = ACTOR, confirmed = true) {
    return (
      <AuthContext.Provider value={{ user: actor }}>
        <ReadOnlyModeProvider network={{ confirmed, decision }}>
          <QueryClientProvider client={client}><ClaimsPage /></QueryClientProvider>
        </ReadOnlyModeProvider>
      </AuthContext.Provider>
    );
  }

  function mount({ route = `/billing/claims?claim=${CLAIM_ID}`, actor = ACTOR } = {}) {
    return render(<MemoryRouter initialEntries={[route]}>{page(actor)}</MemoryRouter>);
  }

  it('uses the exact authorized detail after selecting a claim by keyboard', async () => {
    mount({ route: '/billing/claims' });
    const user = userEvent.setup();
    const row = await screen.findByRole('row', { name: /SYNTHETIC-CLAIM-1/ });
    expect(readClaim).not.toHaveBeenCalled();
    expect(row).not.toHaveTextContent('Approved:');
    row.focus();
    await user.keyboard('{Enter}');

    const table = within(await screen.findByRole('grid', { name: 'Claim receivables' }));
    const panel = screen.getByRole('dialog', { name: 'Claim details' });
    expect(panel).toHaveTextContent('COVERED-1');
    expect(panel).not.toHaveTextContent('Unrelated clinical narrative');
    expect(panel.querySelector('a[href*="chronicle"]')).toBeNull();
    expect(table.getByRole('row', { name: /Payer receivable/ })).toHaveTextContent('312.35');
    expect(table.getByRole('row', { name: /Patient liability/ })).toHaveTextContent('0.00');
    expect(table.getByRole('row', { name: /Written off/ })).toHaveTextContent('87.65');
    expect(screen.getByText(/Reconciled on/)).toHaveTextContent('2026');
    expect(readClaim).toHaveBeenCalledTimes(1);
    expect(readClaim.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);
    await user.click(screen.getByRole('button', { name: 'Close selected claim' }));
    expect(screen.queryByRole('region', { name: 'Selected claim' })).not.toBeInTheDocument();
  });

  it('conceals previous receivables during refresh and on a current access denial', async () => {
    mount();
    await screen.findByRole('grid', { name: 'Claim receivables' });
    let deny;
    readClaim.mockImplementationOnce(() => new Promise((resolve) => { deny = resolve; }));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Refresh selected claim' }));
    expect(await screen.findByText('Loading selected claim…')).toBeInTheDocument();
    expect(screen.queryByRole('grid', { name: 'Claim receivables' })).not.toBeInTheDocument();
    await act(async () => deny(json({ error: { code: 'patient_access_denied' } }, 403)));
    expect(await screen.findByText('Claim unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('grid', { name: 'Claim receivables' })).not.toBeInTheDocument();
  });

  it('conceals balances and skips exact detail without NHIS permission', async () => {
    mount({ actor: { ...ACTOR, adminAccess: { capabilities: [] } } });
    expect(await screen.findByText('Claim unavailable.')).toBeInTheDocument();
    expect(readClaim).not.toHaveBeenCalled();
    expect(screen.queryByRole('grid', { name: 'Claim receivables' })).not.toBeInTheDocument();
  });

  it('does not fetch claim details when billing visibility is missing', async () => {
    mount({ actor: { ...ACTOR, accessContext: { ...ACTOR.accessContext, patient_visibility: ['demographics'] } } });
    expect(await screen.findByText('Claim unavailable.')).toBeVisible();
    expect(readClaim).not.toHaveBeenCalled();
    expect(screen.queryByText('COVERED-1')).not.toBeInTheDocument();
  });

  it('never displays a different claim returned by the exact producer', async () => {
    readClaim.mockImplementationOnce(() => json({ data: { ...claim, id: ACTOR.id } }));
    mount();
    expect(await screen.findByText('Claim unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('grid', { name: 'Claim receivables' })).not.toBeInTheDocument();
  });

  it('requires a fresh detail after current connection proof is lost', async () => {
    const route = `/billing/claims?claim=${CLAIM_ID}`;
    const { rerender } = mount({ route });
    await screen.findByRole('grid', { name: 'Claim receivables' });
    rerender(<MemoryRouter initialEntries={[route]}>{page(ACTOR, false)}</MemoryRouter>);
    expect(screen.queryByRole('grid', { name: 'Claim receivables' })).not.toBeInTheDocument();

    readClaim.mockImplementationOnce(() => json({ data: { ...claim, payer_receivable_minor: 4567 } }));
    rerender(<MemoryRouter initialEntries={[route]}>{page()}</MemoryRouter>);
    expect(within(await screen.findByRole('grid', { name: 'Claim receivables' })).getByRole('row', { name: /Payer receivable/ })).toHaveTextContent('45.67');
    expect(readClaim).toHaveBeenCalledTimes(2);
  });
});
