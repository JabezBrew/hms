import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import InvoiceDetailPage from '../InvoiceDetailPage';

const detail = vi.hoisted(() => ({ items: [], print: vi.fn(), receipt: vi.fn() }));
const invoiceId = '00000000-0000-0000-0000-000000000001';
const paymentId = '00000000-0000-0000-0000-000000000002';
const receiptId = '00000000-0000-0000-0000-000000000003';
const invoicePath = `/billing/invoices/${invoiceId}`;
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: {
  id: 'cashier', role: 'billing',
  accessContext: { active_profile: 'hospital', facility_id: 'facility', features: ['patients', 'billing'], patient_visibility: ['demographics', 'billing'] },
  adminAccess: { capabilities: detail.grants },
} }) }));
vi.mock('@/features/billing/api', () => ({ billingApi: { getInvoicePaymentReceipt: detail.receipt } }));

vi.mock('@/features/billing/hooks', () => ({
  useInvoice: () => ({
    data: {
      id: invoiceId,
      currency: 'GHS',
      invoice_number: 'INV-001',
      status: detail.status,
      created_at: '2026-01-01T10:00:00Z',
      patient: 'patient-1',
      patient_name: 'Patient One',
      patient_mrn: 'P-001',
      total_amount: 125,
      amount_paid: 125,
      balance_due: 0,
      items: detail.items,
      ...detail.extra,
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useGenerateClaim: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useReceiptPrint', () => ({
  useReceiptPrint: () => ({
    printReceipt: detail.print,
    printInvoice: vi.fn(),
    printingId: null,
  }),
}));

vi.mock('@/components/billing/RecordPaymentSlideOver', () => ({
  default: () => null,
}));

vi.mock('@/features/billing/components/PaymentCommandRecovery', () => ({
  InvoicePaymentRecovery: () => <p>Payment recovery surface</p>,
}));

vi.mock('@/lib/api/v2/runtime', async (original) => ({
  ...await original(),
  isRustV2ApiMode: () => true,
}));

function BillingProfileProbe() {
  const { search } = useLocation();
  return <p>{search}</p>;
}

function renderPage(route = invoicePath) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/patients/:id/profile" element={<BillingProfileProbe />} />
          <Route path="/billing/invoices/:id" element={<InvoiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('InvoiceDetailPage Omni Search payment deep links', () => {
  beforeEach(() => {
    detail.grants = ['patient.demographics.view', 'billing.view', 'billing.manage'];
    detail.status = 'paid';
    detail.extra = {};
    detail.print.mockReset();
    detail.receipt.mockReset();
  });

  it('renders the issued description, quantity and amounts alongside patient identity', () => {
    detail.extra = { patient_email: 'Private contact', notes: 'Private notes', lab_results: 'Private labs', allergies: 'Private allergies' };
    detail.items = [{ service_name: 'Consultation', quantity: 2, unit_price: 62.5, total_price: 125 }];
    renderPage();
    detail.items = [];
    expect(screen.getByRole('button', { name: 'Patient One' })).toBeVisible();
    expect(screen.getByText('P-001')).toBeVisible();
    expect(screen.queryByText(/Private/)).not.toBeInTheDocument();
    const row = screen.getByText('Consultation').closest('tr');
    expect(row).toHaveTextContent('2');
    expect(row).toHaveTextContent('62.50');
    expect(row).toHaveTextContent('125.00');
  });

  it('opens only the billing tab when inspecting an invoice patient', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Patient One' }));
    expect(screen.getByText('?tab=billing')).toBeVisible();
  });

  it('shows unavailable line evidence explicitly while retaining the ledger totals', () => {
    renderPage();
    expect(screen.getByText('Item details are unavailable for this invoice.')).toBeVisible();
    expect(screen.getByText('Total').parentElement).toHaveTextContent('125.00');
    expect(screen.queryByText('Subtotal')).not.toBeInTheDocument();
    expect(detail.receipt).not.toHaveBeenCalled();
  });

  it('looks up only the selected receipt when the Rust invoice omits payments', async () => {
    detail.receipt.mockResolvedValue({
      id: receiptId, invoice_id: invoiceId, payment_id: paymentId, receipt_number: 'RCT-001',
      currency: 'GHS', amount_minor: 12500, amount: 125, issued_at: '2026-01-01T10:00:00Z',
    });
    renderPage(`${invoicePath}?payment=${paymentId}`);
    const target = await screen.findByRole('region', { name: 'Selected payment receipt' });
    expect(target).toHaveAttribute('data-omni-target', 'true');
    expect(target).toHaveTextContent('RCT-001');
    expect(detail.receipt).toHaveBeenCalledExactlyOnceWith(invoiceId, paymentId, 'GHS', { signal: expect.any(AbortSignal) });
    await userEvent.click(screen.getByRole('button', { name: 'Print Receipt' }));
    expect(detail.print).toHaveBeenCalledWith(expect.objectContaining({
      id: paymentId, invoice_id: invoiceId, receipt_id: receiptId, receipt_number: 'RCT-001', amount_minor: 12500,
    }));
  });

  it('does not request or print a malformed receipt target', () => {
    renderPage(`${invoicePath}?payment=invalid`);
    expect(screen.getByRole('alert')).toHaveTextContent('could not be confirmed');
    expect(detail.receipt).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Print Receipt' })).not.toBeInTheDocument();
  });

  it('keeps the invoice visible while suppressing failed receipt data', async () => {
    detail.receipt.mockRejectedValue(new Error('internal'));
    renderPage(`${invoicePath}?payment=${paymentId}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
    expect(screen.getByText('INV-001')).toBeVisible();
    expect(screen.queryByText('internal')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print Receipt' })).not.toBeInTheDocument();
  });

  it('does not infer write, patient or encounter access from invoice fields', () => {
    detail.grants = ['billing.view'];
    detail.status = 'issued';
    detail.extra = { encounter: 'legacy', insurance_amount: 50, payments: [{ id: 'legacy' }] };
    renderPage();
    expect(screen.getByText('Patient One')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Patient One' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record Payment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate Claim' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View Encounter' })).not.toBeInTheDocument();
    expect(screen.queryByText('Payment History')).not.toBeInTheDocument();
  });

  it('keeps recovery reachable after the invoice reaches paid status', () => {
    renderPage();

    expect(screen.getByText('Payment recovery surface')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record Payment' })).not.toBeInTheDocument();
  });
});
