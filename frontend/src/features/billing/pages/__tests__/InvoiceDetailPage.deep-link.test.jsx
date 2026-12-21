import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import InvoiceDetailPage from '../InvoiceDetailPage';

const detail = vi.hoisted(() => ({ items: [] }));

vi.mock('@/features/billing/hooks', () => ({
  useInvoice: () => ({
    data: {
      id: 'invoice-1',
      invoice_number: 'INV-001',
      status: 'paid',
      created_at: '2026-01-01T10:00:00Z',
      patient: 'patient-1',
      patient_name: 'Patient One',
      patient_mrn: 'P-001',
      total_amount: 125,
      amount_paid: 125,
      balance_due: 0,
      insurance_amount: 0,
      has_claim: false,
      items: detail.items,
      payments: [
        {
          id: 'payment-1',
          payment_date: '2026-01-01T10:30:00Z',
          payment_method: 'cash',
          amount: 125,
          receipt_number: 'RCT-001',
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useGenerateClaim: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useReceiptPrint', () => ({
  useReceiptPrint: () => ({
    printReceipt: vi.fn(),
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

function renderPage(route = '/billing/invoices/invoice-1?payment=payment-1') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route path="/billing/invoices/:id" element={<InvoiceDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('InvoiceDetailPage Omni Search payment deep links', () => {
  it('renders the issued description, quantity and amounts alongside patient identity', () => {
    detail.items = [{ service_name: 'Consultation', quantity: 2, unit_price: 62.5, total_price: 125 }];
    renderPage();
    detail.items = [];
    expect(screen.getByRole('button', { name: 'Patient One' })).toBeVisible();
    expect(screen.getByText('P-001')).toBeVisible();
    const row = screen.getByText('Consultation').closest('tr');
    expect(row).toHaveTextContent('2');
    expect(row).toHaveTextContent('62.50');
    expect(row).toHaveTextContent('125.00');
  });

  it('shows unavailable line evidence explicitly while retaining the ledger totals', () => {
    renderPage();
    expect(screen.getByText('Item details are unavailable for this invoice.')).toBeVisible();
    expect(screen.getByText('Subtotal').parentElement).toHaveTextContent('125.00');
  });

  it('marks the targeted payment row from the payment route param', () => {
    renderPage();

    const target = document.querySelector('[data-omni-target="true"]');
    expect(target).toHaveTextContent('RCT-001');
  });

  it('keeps recovery reachable after the invoice reaches paid status', () => {
    renderPage();

    expect(screen.getByText('Payment recovery surface')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record Payment' })).not.toBeInTheDocument();
  });
});
