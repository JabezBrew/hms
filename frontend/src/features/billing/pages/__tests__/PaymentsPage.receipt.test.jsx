import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import PaymentsPage from '../PaymentsPage';

const { payments, insurance, invoices, actor } = vi.hoisted(() => ({
  payments: vi.fn(), insurance: vi.fn(), invoices: vi.fn(),
  actor: {
    id: 'cashier', role: 'billing',
    accessContext: { active_profile: 'hospital', facility_id: 'facility', features: ['patients', 'billing'] },
    adminAccess: { capabilities: ['patient.demographics.view', 'billing.view'] },
  },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor }) }));
vi.mock('@/features/billing/hooks', () => ({
  usePayments: payments, usePatientInsurance: insurance, usePatientInvoices: invoices,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const payment = {
  id: 'payment-1', invoice_id: 'invoice-1', invoice: 'invoice-1', invoice_number: 'INV-1',
  patient_code: 'TEST-1', patient_name: 'TEST-1', patient_mrn: 'TEST-1',
  payment_method: 'cash', receipt_number: 'RCT-1', amount_minor: 5000, currency: 'GHS', amount: 50,
};
const receipt = {
  id: 'receipt-1', payment_id: payment.id, invoice_id: payment.invoice_id,
  receipt_number: payment.receipt_number, amount_minor: 5000, currency: 'GHS',
};
const json = (data) => new Response(JSON.stringify({ data }), {
  headers: { 'Content-Type': 'application/json' },
});

function renderHistory() {
  return render(<MemoryRouter><PaymentsPage /></MemoryRouter>);
}

describe('Payment History', () => {
  beforeEach(() => {
    actor.accessContext.patient_visibility = ['demographics', 'billing'];
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
    __resetV2ApiClientForTests();
    configureV2ApiClient({ getAccessToken: () => 'test', getFacilityCode: () => 'HMS' });
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(window, 'open').mockReturnValue(null);
    payments.mockReturnValue({ data: { count: 21, count_exact: false, next: 'next', results: [payment] } });
  });

  afterEach(() => {
    __resetV2ApiClientForTests();
    delete window.__HMS_RUNTIME_CONFIG__;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('keeps patient context in the payment panel and discards mismatched and unrelated fields', async () => {
    const patientId = 'private-id';
    const unrelated = { clinical_notes: 'Private clinical note', allergies: 'Private allergy', phone: 'Private contact' };
    payments.mockReturnValue({ data: { results: [{ ...payment, patient_id: patientId, ...unrelated }] } });
    insurance.mockReturnValue({ data: { results: [{ id: 'plan', patient_id: patientId, policy_number: 'Policy-A', member_id: 'Member-A', ...unrelated }] } });
    invoices.mockReturnValue({ data: [{ id: 'inv', patient_id: 'other-id', invoice_number: 'Other invoice' }] });
    const { rerender } = renderHistory();
    expect(insurance).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'TEST-1' }));
    const panel = screen.getByRole('dialog', { name: 'Payment details' });
    expect(panel).toHaveTextContent('Policy-A');
    expect(panel).toHaveTextContent('Member-A');
    expect(panel).toHaveTextContent('Recent invoice balances unavailable');
    expect(panel).not.toHaveTextContent(/Private|Other invoice/);
    expect(panel.querySelector('a[href*="patients"]')).toBeNull();
    expect(document.title).not.toMatch(/TEST-1|Policy-A|Member-A/);
    expect(insurance).toHaveBeenCalledWith(patientId, { limit: 3, authorization_scope: expect.any(String) });
    actor.accessContext.patient_visibility = ['demographics'];
    rerender(<MemoryRouter><PaymentsPage /></MemoryRouter>);
    expect(screen.queryByText(/Policy-A/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Payment details' })).not.toBeInTheDocument();
    expect(insurance).toHaveBeenCalledTimes(1);
  });

  it('keeps payment filters and suppresses stale receipts on a failed read', async () => {
    const { rerender } = renderHistory();
    const search = screen.getByRole('searchbox');
    search.focus();
    expect(screen.getByRole('table', { name: 'Payments' })).toBeVisible();
    const refetch = vi.fn();
    payments.mockReturnValue({ error: new Error('internal detail'), data: { results: [payment] }, refetch });
    rerender(<MemoryRouter><PaymentsPage /></MemoryRouter>);
    expect(search).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Payments unavailable');
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('renders a usable empty history when no payments match', () => {
    payments.mockReturnValue({ data: { count: 0, count_exact: true, next: null, results: [] } });
    renderHistory();
    expect(screen.getByText('No payments found')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  });

  it('distinguishes minimum page counts, labels date direction, and keeps search mounted during loading', () => {
    const { rerender } = renderHistory();
    expect(screen.getByText('At least 21 payments found')).toBeVisible();
    expect(screen.getByText('TEST-1').closest('[role="cell"]')).toHaveTextContent('INV-1');
    expect(screen.getByLabelText('From')).toBeVisible();
    expect(screen.getByLabelText('To')).toBeVisible();
    const search = screen.getByRole('searchbox');
    search.focus();
    payments.mockReturnValue({ isLoading: true });
    rerender(<MemoryRouter><PaymentsPage /></MemoryRouter>);
    expect(search).toHaveFocus();
    payments.mockReturnValue({ data: { count: 1, results: [payment] } });
    rerender(<MemoryRouter><PaymentsPage /></MemoryRouter>);
    expect(screen.getByText('1 payment found')).toBeVisible();
  });

  it('prints an issued receipt without a receipt UUID on the payment row or a generation POST', async () => {
    const write = vi.fn();
    const print = vi.fn();
    window.open.mockReturnValue({
      document: { open: vi.fn(), write, close: vi.fn(), readyState: 'complete' },
      focus: vi.fn(), print,
    });
    fetch.mockResolvedValueOnce(json(receipt)).mockResolvedValueOnce(json({
      id: payment.invoice_id, invoice_number: 'INV-1', patient_code: 'TEST-1', currency: 'GHS', gross_amount_minor: 5000,
      paid_amount_minor: 5000, balance_minor: 0, lines: [],
    }));
    renderHistory();
    await userEvent.click(screen.getByRole('button', { name: 'Print' }));
    await waitFor(() => expect(print).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, expect.stringMatching(/payments\/payment-1\/receipt$/), expect.objectContaining({ method: 'GET' }));
    expect(fetch).toHaveBeenNthCalledWith(2, expect.stringMatching(/invoices\/invoice-1\/print-detail$/), expect.objectContaining({ method: 'GET' }));
    expect(write).toHaveBeenCalledWith(expect.stringContaining('RCT-1'));
  });

  it('does not print an invoice for a different patient', async () => {
    fetch.mockResolvedValueOnce(json(receipt)).mockResolvedValueOnce(json({
      id: payment.invoice_id, invoice_number: 'INV-1', patient_code: 'OTHER', currency: 'GHS',
      gross_amount_minor: 5000, paid_amount_minor: 5000, balance_minor: 0, lines: [],
    }));
    renderHistory();
    await userEvent.click(screen.getByRole('button', { name: 'Print' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to load receipt details'));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(window.open).not.toHaveBeenCalled();
  });

  it.each([
    { payment_id: 'other' }, { invoice_id: 'other' }, { receipt_number: 'other' }, { amount_minor: 1 }, { currency: 'USD' },
  ])('rejects conflicting receipt evidence before accessing invoice details (%j)', async (mismatch) => {
    fetch.mockResolvedValueOnce(json({ ...receipt, ...mismatch }));
    renderHistory();
    await userEvent.click(screen.getByRole('button', { name: 'Print' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to load receipt details'));
    expect(fetch).toHaveBeenCalledOnce();
    expect(window.open).not.toHaveBeenCalled();
  });
});
