import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { usePurchaseOrder } from '@/features/inventory/hooks';
import PurchaseOrderDetailPage from '../PurchaseOrderDetailPage';

vi.mock('@/features/inventory/hooks', () => ({
  usePurchaseOrder: vi.fn(() => ({
    data: {
      id: 'po-1',
      po_number: 'PO-1',
      supplier_name: 'Local Supplier',
      status: 'draft',
      created_at: '2026-05-12T08:00:00Z',
      items: [],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  })),
  useApprovePurchaseOrder: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useSendPurchaseOrder: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('PurchaseOrderDetailPage', () => {
  afterEach(() => { delete window.__HMS_RUNTIME_CONFIG__; });

  it('shows standalone status and supplier without fabricating item counts, prices or messages sent', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    usePurchaseOrder.mockReturnValue({ data: {
      id: 'po-test', supplier_name: 'Test Supplier', status: 'approved', created_at: '2026-05-12T08:00:00Z',
    } });
    render(
      <MemoryRouter initialEntries={['/inventory/purchase-orders/po-test?action=send']}>
        <Routes>
          <Route path="/inventory/purchase-orders/:id" element={<PurchaseOrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('dialog', { name: 'Mark as sent' })).toHaveAccessibleDescription(/contact the supplier separately/i);
    expect(screen.getByText(/Line items and prices are unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/Items \(0\)|\$0\.00/)).toBeNull();
  });

  it('shows the approve action for draft purchase orders', () => {
    render(
      <MemoryRouter initialEntries={['/inventory/purchase-orders/po-1']}>
        <Routes>
          <Route path="/inventory/purchase-orders/:id" element={<PurchaseOrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
  });

  it('keeps the full standalone reference separate from the heading and identifies ordered records', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const id = 'a4ac19a5-0000-4000-8000-000000000001';
    usePurchaseOrder.mockReturnValueOnce({ data: {
      id, po_number: id, status: 'ordered', supplier_name: 'Test Supplier', created_at: '2026-05-12T08:00:00Z',
    } });
    render(
      <MemoryRouter initialEntries={[`/inventory/purchase-orders/${id}`]}>
        <Routes>
          <Route path="/inventory/purchase-orders/:id" element={<PurchaseOrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('heading', { name: 'Purchase order Ordered', level: 1 })).toBeVisible();
    expect(screen.getByText(id)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Purchase order actions' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });
});
