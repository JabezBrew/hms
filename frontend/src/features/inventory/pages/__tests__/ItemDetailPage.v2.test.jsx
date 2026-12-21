import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ItemDetailPage from '../ItemDetailPage';

const fixture = vi.hoisted(() => ({ unitPrice: 2.5, failedLocations: false }));

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { adminAccess: { capabilities: [] } } }) }));

vi.mock('@/features/inventory/hooks', () => ({
  useInventoryItem: () => ({
    data: {
      id: 'item-1',
      name: 'Paracetamol 500mg',
      sku: 'MED-001',
      category_name: 'Medicines',
      unit_of_measure: 'tablet',
      total_stock: 120,
      reorder_level: 20,
      max_stock_level: 500,
      unit_price: fixture.unitPrice,
      is_controlled: false,
      is_active: true,
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useItemMovements: () => ({ data: { results: [] }, isLoading: false }),
  useItemExpiryTrackers: () => ({
    data: [{ id: 'lot-1', batch_number: 'Expired lot', quantity: 15, expiry_date: '2000-01-01' }],
    isLoading: false,
  }),
  useItemStockByLocation: () => ({
    data: [{ id: 'loc-1', location_name: 'Main Store', quantity_on_hand: 35, available_quantity: 35, reserved_quantity: 0 }],
    isLoading: false,
    isError: fixture.failedLocations,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }) => <>{children}</>,
  DropdownMenuContent: ({ children }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onClick }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

function renderPage(tab = 'overview') {
  return render(
    <MemoryRouter initialEntries={[`/inventory/items/item-1?tab=${tab}`]}>
      <Routes>
        <Route path="/inventory/items/:id" element={<ItemDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ItemDetailPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.unitPrice = 2.5;
    fixture.failedLocations = false;
  });

  it('does not invent a zero price or stock value when no price is returned', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    fixture.unitPrice = undefined;
    renderPage();
    expect(screen.getByText('Unit price').nextElementSibling).toHaveTextContent('Unavailable');
    expect(screen.getByText('Stock value').nextElementSibling).toHaveTextContent('Unavailable');
    expect(screen.getByText('Reorder quantity').nextElementSibling).toHaveTextContent('—');
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('shows the on-hand count without inferring reserved and available quantities', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    renderPage('locations');
    expect(screen.getByRole('columnheader', { name: 'On hand' })).toBeVisible();
    expect(screen.getByRole('row', { name: /Main Store/ })).toHaveTextContent('35');
    expect(screen.queryByRole('columnheader', { name: 'Reserved' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Available' })).toBeNull();
  });

  it('offers a retry and hides the prior rows after a failed stock read', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    fixture.failedLocations = true;
    renderPage('locations');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load stock by location');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.queryByText('Main Store')).toBeNull();
    expect(screen.queryByText('No stock at any location')).toBeNull();
  });

  it('keeps an expired first batch visible without recommending it', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    renderPage('batches');
    expect(screen.getByText('Expired lot')).toBeVisible();
    expect(screen.queryByText('FEFO')).toBeNull();
  });

  it('keeps item details read-only in Rust V2 mode when item mutation contracts are absent', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderPage();

    expect(screen.getByText('Paracetamol 500mg')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create requisition/i })).toBeInTheDocument();
    expect(
      screen.getByText(/Current metadata, dated corrections and active-state review/i),
    ).toBeInTheDocument();
  });

  it('keeps item editing available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderPage();

    expect(screen.getByRole('button', { name: /^edit$/i })).toBeInTheDocument();
  });
});
