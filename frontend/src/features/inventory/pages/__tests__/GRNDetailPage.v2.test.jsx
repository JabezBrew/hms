import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import GRNDetailPage from '../GRNDetailPage';

const { acceptGrn, notifySuccess } = vi.hoisted(() => ({
  acceptGrn: vi.fn().mockResolvedValue({ status: 'accepted' }),
  notifySuccess: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: notifySuccess, error: vi.fn() },
}));

vi.mock('@/features/inventory/hooks', () => ({
  useGRN: () => ({
    data: {
      id: 'grn-1',
      grn_number: 'GRN-001',
      status: 'inspecting',
      supplier_name: 'Acme Medical',
      received_date: '2026-05-01',
      created_at: '2026-05-01T08:00:00Z',
      items: [
        {
          id: 'item-1',
          item_name: 'Paracetamol 500mg',
          sku: 'MED-001',
          ordered_quantity: 10,
          received_quantity: 10,
          accepted_quantity: 10,
          item_status: 'pending',
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useUpdateGRNItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useInspectGRN: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAcceptGRN: () => ({ mutateAsync: acceptGrn, isPending: false }),
}));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/inventory/grns/grn-1']}>
      <Routes>
        <Route path="/inventory/grns/:id" element={<GRNDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('GRNDetailPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('explains and confirms Rust V2 note acceptance without claiming a stock update', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();

    const { container } = renderPage();

    expect(screen.getByText('GRN-001')).toBeInTheDocument();
    const openAcceptance = screen.getByRole('button', { name: 'Accept GRN' });
    expect(container.querySelector('.lucide-pencil')).toBeNull();
    expect(
      screen.getByText(/grn item editing is not available in rust v2/i),
    ).toBeInTheDocument();

    await user.click(openAcceptance);
    const dialog = screen.getByRole('dialog', { name: 'Accept GRN?' });
    expect(dialog).toHaveAccessibleDescription(/record the delivery in stock separately/i);
    expect(within(dialog).queryByText('Total Received')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Accept GRN' }));

    await waitFor(() => expect(notifySuccess.mock.calls).toEqual([['GRN accepted']]));
    expect(acceptGrn).toHaveBeenCalledExactlyOnceWith('grn-1');
  });

  it('keeps item editing and stock posting available in Django mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    const user = userEvent.setup();

    const { container } = renderPage();

    expect(container.querySelector('.lucide-pencil')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Accept & Update Stock' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept GRN & Update Stock' });
    expect(dialog).toHaveAccessibleDescription(/create stock entries for all accepted items/i);
    expect(within(dialog).getByText('Total Received')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Accept & Update Stock' }));

    await waitFor(() => expect(notifySuccess.mock.calls).toEqual([['GRN accepted - stock updated']]));
  });
});
