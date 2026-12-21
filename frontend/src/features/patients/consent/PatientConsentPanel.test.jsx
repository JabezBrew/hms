import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PatientConsentPanel from './PatientConsentPanel';

const stubs = vi.hoisted(() => ({
  list: vi.fn(),
  change: vi.fn(),
  recover: vi.fn(),
  candidate: vi.fn(),
  acknowledge: vi.fn(),
  readScope: true,
  snapshot: { entries: [], unavailable: false },
}));
vi.mock('./access', () => ({
  usePatientConsentAccess: () => stubs.readScope ? {
    scope: 'test-scope',
    isWriteAllowed: () => true,
    principal: { id: 'actor' },
  } : null,
}));
vi.mock('./api', () => ({
  consentKeys: { patient: () => ['synthetic-consent'] },
  changePatientConsent: stubs.change,
  getOriginalConsent: stubs.recover,
  listPatientConsent: stubs.list,
}));
vi.mock('@/lib/api/v2/writeUncertainty', () => ({
  acknowledgeWriteReview: stubs.acknowledge,
  consentCommandRecoveryCandidate: stubs.candidate,
  getWriteUncertaintySnapshot: () => stubs.snapshot,
  subscribeWriteUncertainty: () => () => {},
}));

const patientId = '10000000-0000-4000-8000-000000000001';
const active = {
  id: '10000000-0000-4000-8000-000000000002',
  scope: 'referral_coordination',
  status: 'active',
  purpose: 'Reviewed in clinic',
  created_at: '2026-12-01T14:00:00Z',
  expires_at: null,
  revoked_at: null,
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const content = () => <QueryClientProvider client={client}>
    <PatientConsentPanel open onClose={vi.fn()} patientId={patientId} patientName="Synthetic Patient" />
  </QueryClientProvider>;
  const result = render(content());
  return { rerender: () => result.rerender(content()) };
}

beforeEach(() => {
  vi.clearAllMocks();
  stubs.readScope = true;
  stubs.snapshot = { entries: [], unavailable: false };
  stubs.list.mockResolvedValue({ rows: [], nextCursor: null });
});

describe('local patient consent', () => {
  it('keeps the patient, scope and purpose fixed between review and dispatch', async () => {
    stubs.change.mockResolvedValue({ kind: 'grant', applied: true, grant: active });
    renderPanel();
    const dialog = await screen.findByRole('dialog', { name: 'Patient consent' });
    await within(dialog).findByText('No consent records.');
    expect(dialog).toHaveAttribute('data-chronicle-split');
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Consent scope'), { target: { value: active.scope } });
    fireEvent.change(within(dialog).getByLabelText('Purpose'), { target: { value: `  ${active.purpose}  ` } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Review consent' }));
    expect(stubs.change).not.toHaveBeenCalled();
    expect(within(dialog).getByText(active.purpose)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record consent' }));
    await within(dialog).findByText('Consent recorded.');
    expect(stubs.change).toHaveBeenCalledWith(patientId, {
      requestId: expect.any(String),
      kind: 'grant',
      body: { purpose: active.purpose, scope: active.scope, expires_at: null },
    }, expect.any(AbortSignal));
  });

  it('requires review before revoke and reports an expired observation faithfully', async () => {
    stubs.list.mockResolvedValue({ rows: [active], nextCursor: null });
    stubs.change.mockResolvedValue({ kind: 'revoke', applied: false, grant: { ...active, status: 'expired' } });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Review revocation for Referral coordination' }));
    expect(stubs.change).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revocation' }));
    expect(await screen.findByText('Consent had already expired.')).toBeVisible();
    expect(stubs.change).toHaveBeenCalledWith(patientId, expect.objectContaining({ kind: 'revoke', grantId: active.id }), expect.any(AbortSignal));
  });

  it('checks the original receipt before acknowledging an uncertain command', async () => {
    stubs.snapshot = { entries: [{ id: 'synthetic-entry', reviewed: true }], unavailable: false };
    const candidate = { requestId: 'synthetic-request', entryId: 'synthetic-entry' };
    stubs.candidate.mockResolvedValue(candidate);
    const assertCurrent = vi.fn();
    stubs.recover.mockResolvedValue({ receipt: { kind: 'grant', applied: true, grant: active }, assertCurrent });
    renderPanel();
    expect(screen.queryByRole('button', { name: 'Review consent' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Check original request' }));
    const acknowledge = await screen.findByRole('button', { name: 'Acknowledge original request' });
    expect(stubs.acknowledge).not.toHaveBeenCalled();
    fireEvent.click(acknowledge);
    await waitFor(() => expect(stubs.acknowledge).toHaveBeenCalledWith(candidate.entryId, { id: 'actor' }));
    expect(stubs.recover).toHaveBeenCalledWith(patientId, candidate, expect.any(AbortSignal));
    expect(assertCurrent).toHaveBeenCalledOnce();
    expect(stubs.change).not.toHaveBeenCalled();
  });

  it('conceals an earlier purpose when current access disappears', async () => {
    stubs.list.mockResolvedValue({ rows: [active], nextCursor: null });
    const view = renderPanel();
    expect(await screen.findByText(active.purpose)).toBeVisible();
    stubs.readScope = false;
    view.rerender();
    expect(screen.getByText('Current consent access could not be confirmed.')).toBeVisible();
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-chronicle-split');
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeInTheDocument();
    expect(screen.queryByText(active.purpose)).toBeNull();
    expect(screen.queryByText('Synthetic Patient')).toBeNull();
  });
});
