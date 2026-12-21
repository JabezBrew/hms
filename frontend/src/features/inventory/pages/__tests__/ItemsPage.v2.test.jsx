import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ItemsPage from '../ItemsPage';

const fixture = vi.hoisted(() => ({
  unitPrice: 2.5,
  remember: vi.fn(),
  scope: 'first',
  location: vi.fn(),
  filteredItems: false,
  partial: false,
}));

vi.mock('../../procurement/usePurchaseRequestAccess', () => ({
  usePurchaseRequestAccess: () => fixture.purchase,
}));
vi.mock('../../locations/useStorageLocationAccess', () => ({
  useStorageLocationAccess: () => ({ scope: fixture.scope, canRead: true }),
}));
vi.mock('../../procurement/useRequisitionSelection', () => ({
  useRequisitionSelection: () => fixture.remember,
}));

vi.mock('@/features/inventory/hooks', () => ({
  useStorageLocation: fixture.location,
  useInventoryItems: (params) => ({
    data: {
      count: fixture.partial ? 3 : params?.location ? 0 : fixture.filteredItems && !params?.search ? 2 : 1,
      count_exact: !fixture.partial,
      results: params?.location ? [] : [
        ...(fixture.filteredItems && !params?.search ? [{
          id: '77777777-0000-4000-8000-000000000002',
          name: 'Other supply',
          sku: 'SUP-002',
          unit: 'unit',
          item_type: 'supply',
          controlled: fixture.controlled,
        }] : []),
        {
          id: '77777777-0000-4000-8000-000000000001',
          name: 'Paracetamol 500mg',
          sku: 'MED-001',
          item_type: 'medication',
          unit: 'tablet',
          controlled: false,
          category_name: 'Medicines',
          total_stock: 120,
          reorder_level: 20,
          unit_price: fixture.unitPrice,
          unit_of_measure: 'tablet',
          is_controlled: false,
          nearest_expiry: null,
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useInventoryCategories: () => ({
    data: { results: [{ id: 'cat-1', name: 'Medicines' }] },
  }),
  useSuppliers: () => ({
    data: { results: [{ id: 'supplier-1', name: 'Acme Medical' }] },
  }),
}));

vi.mock('@/components/ui/VirtualizedTable', () => ({
  default: ({ rows = [], columns = [] }) => (
    <div>
      {rows.map((row) => (
        <div key={row.id}>
          {columns.map((column) => (
            <div key={column.key}>{column.render ? column.render(row) : row[column.key]}</div>
          ))}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }) => <>{children}</>,
  DropdownMenuContent: ({ children }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onClick, className, disabled }) => (
    <button type="button" disabled={disabled} onClick={onClick} className={className}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

function CurrentDestination() {
  const location = useLocation();
  return <output aria-label="Destination">{location.pathname}{location.search}</output>;
}

function renderPage(route = '/inventory/items') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ItemsPage />
      <CurrentDestination />
    </MemoryRouter>,
  );
}

describe('ItemsPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.unitPrice = 2.5;
    fixture.purchase = true;
    fixture.filteredItems = false;
    fixture.controlled = false;
    fixture.partial = false;
    fixture.scope = 'first';
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('sends a row purchase request directly to procurement', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'New purchase requisition' }));
    expect(screen.getByLabelText('Destination')).toHaveTextContent('/inventory/procurement?action=create&items=77777777-0000-4000-8000-000000000001');
  });

  it('hides purchase actions and selection for readers', async () => {
    fixture.purchase = false;
    renderPage();
    await screen.findByRole('button', { name: 'View Details' });
    expect(screen.queryByRole('button', { name: 'New purchase requisition' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Select page' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Select Paracetamol/ })).toBeNull();
  });

  it('identifies selected rows outside a filtered page and allows removing just those rows', async () => {
    fixture.filteredItems = true;
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Select Other supply/i }));
    expect(screen.getByRole('checkbox', { name: 'Select page' })).toBePartiallyChecked();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'MED-001' } });
    expect(await screen.findByText('1 selected outside this page')).toBeVisible();
    expect(screen.getByText('Other supply (SUP-002)')).toBeVisible();
    expect(screen.getByText('1 matching item')).toBeVisible();
    const selectPage = screen.getByRole('checkbox', { name: 'Select page' });
    expect(selectPage).not.toBeChecked();
    expect(screen.getByRole('button', { name: /including 1 hidden item/i })).toBeVisible();
    fireEvent.click(selectPage);
    expect(screen.getByText('2 selected')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove hidden items' }));
    expect(screen.queryByText('Other supply (SUP-002)')).toBeNull();
    expect(selectPage).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Create purchase requisition' }));
    expect(fixture.remember).toHaveBeenCalledWith([expect.objectContaining({ id: '77777777-0000-4000-8000-000000000001' })]);
  });

  it('blocks ordinary requisitions containing a controlled item even after it leaves the page', async () => {
    fixture.filteredItems = true;
    fixture.controlled = true;
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Select Other supply/i }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'MED-001' } });
    expect(await screen.findByText('1 selected outside this page')).toBeVisible();
    expect(screen.getByText(/Other supply is not eligible/)).toBeVisible();
    expect(screen.getByRole('button', { name: /including 1 hidden item/i })).toBeDisabled();
    expect(fixture.remember).not.toHaveBeenCalled();
  });

  it('resets selection when authority changes', async () => {
    const view = renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select page' }));
    expect(screen.getByText('1 selected')).toBeVisible();
    fixture.scope = 'second';
    view.rerender(<MemoryRouter><ItemsPage /></MemoryRouter>);
    expect(await screen.findByRole('checkbox', { name: 'Select page' })).not.toBeChecked();
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('labels an empty stock view with its location and clears the filter', async () => {
    const id = '99999999-0000-4000-8000-000000000001';
    fixture.location.mockReturnValue({ data: { id, name: 'Example store' } });
    renderPage('/inventory/items?location=' + id);
    expect(await screen.findByText('Stock at Example store')).toBeVisible();
    expect(fixture.location).toHaveBeenCalledWith(id, { scope: 'first' });
    expect(screen.getByText('0 matching items')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('Stock at Example store')).toBeNull();
    expect(screen.getByText('1 item in catalog')).toBeVisible();
  });

  it('uses page counts for cursor results with no exact total', () => {
    fixture.filteredItems = fixture.partial = true;
    renderPage();
    expect(screen.getByText('2 items on this page · More available')).toBeVisible();
    expect(screen.queryByText('3 items in catalog')).toBeNull();
    expect(fixture.location).not.toHaveBeenCalled();
  });

  it('renders inventory items as read-only in Rust V2 mode when item mutations have no contract', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderPage();

    expect(await screen.findByText('Paracetamol 500mg')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add item/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(
      await screen.findByText(/Use catalog administration to add ordinary items/i),
    ).toBeInTheDocument();
  });

  it.each([undefined, null])('shows an unavailable price when no price is returned (%s)', async (unitPrice) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    fixture.unitPrice = unitPrice;
    renderPage();
    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
  });

  it('preserves an explicitly returned zero price', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    fixture.unitPrice = 0;
    renderPage();
    expect(await screen.findByText('$0.00')).toBeInTheDocument();
  });

  it('keeps inventory item mutation controls available outside Rust V2 mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderPage();

    expect(screen.getByRole('button', { name: /add item/i })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /edit/i })).toBeInTheDocument();
  });
});
