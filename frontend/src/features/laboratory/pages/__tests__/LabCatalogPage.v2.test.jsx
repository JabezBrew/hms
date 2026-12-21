import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import LabCatalogPage from '../LabCatalogPage';

const catalogRead = vi.hoisted(() => vi.fn());
const panelRead = vi.hoisted(() => vi.fn());

vi.mock('@/features/laboratory/hooks', () => ({
  useLabTests: (filters) => catalogRead(filters) ?? ({
    data: {
      count: 1,
      results: [
        {
          id: 'test-1',
          name: 'Full Blood Count',
          description: 'CBC equivalent',
          loinc_code: 'FBC',
          category: 'hematology',
          price: '45.00',
          tat_hours: 4,
          specimen_type: 'blood',
          is_system_default: false,
          is_facility_modified: false,
          is_active: true,
        },
      ],
    },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useLabTest: (id) => ({
    data: id
      ? {
          id,
          name: 'Full Blood Count',
          description: 'CBC equivalent',
          loinc_code: 'FBC',
          category: 'hematology',
          price: '45.00',
          tat_hours: 4,
          specimen_type: 'blood',
          is_system_default: false,
          is_facility_modified: false,
          is_active: true,
        }
      : null,
    isLoading: false,
  }),
  useLabPanels: filters => panelRead(filters) ?? ({
    data: {
      count: 1,
      results: [
        {
          id: 'panel-1',
          name: 'Renal Function Panel',
          description: 'Kidney profile',
          code: 'RFT',
          test_count: 3,
          price: '80.00',
          is_system_default: false,
          is_facility_modified: false,
          is_active: true,
        },
      ],
    },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useLabPanel: (id) => ({
    data: id
      ? {
          id,
          name: 'Renal Function Panel',
          description: 'Kidney profile',
          code: 'RFT',
          test_count: 3,
          price: '80.00',
          is_system_default: false,
          is_facility_modified: false,
          is_active: true,
        }
      : null,
    isLoading: false,
  }),
  useDeleteLabTest: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteLabPanel: () => ({ mutateAsync: vi.fn(), isPending: false }),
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

vi.mock('@/components/laboratory/LabTestCustomizeSlideOver', () => ({
  LabTestCustomizeSlideOver: () => null,
}));

vi.mock('@/components/laboratory/AddLabTestSlideOver', () => ({
  AddLabTestSlideOver: () => null,
}));

vi.mock('@/hooks/useSlideOver', () => ({
  useSlideOver: () => [false, vi.fn(), vi.fn()],
}));

function RouteProbe() {
  const { search, state } = useLocation();
  return <output data-testid="route">{search} page {state?.['laboratory:catalogTable']?.page}</output>;
}

function renderLabCatalogPage(initialEntry = '/laboratory/catalog') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LabCatalogPage />
      <RouteProbe />
    </MemoryRouter>,
  );
}

describe('LabCatalogPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    catalogRead.mockReset();
    panelRead.mockReset();
  });

  afterEach(() => {
    cleanup();
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('renders the Rust V2 lab catalog as read-only because catalog mutations have no generated contract', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderLabCatalogPage();

    expect(screen.getByText('Full Blood Count')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add test/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
    expect(
      screen.getByText(/this catalog is read-only/i),
    ).toBeInTheDocument();
  });

  it('switches by pointer and keyboard with a single navigation that resets the page', async () => {
    const user = userEvent.setup();
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    renderLabCatalogPage({ pathname: '/laboratory/catalog', state: { 'laboratory:catalogTable': { page: 2, searchQuery: 'renal' } } });
    await user.click(screen.getByRole('tab', { name: 'Panels' }));
    expect(screen.getByTestId('route')).toHaveTextContent('?tab=panels page 1');
    expect(screen.getByText('Renal Function Panel')).toBeVisible();
    expect(panelRead).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, search: 'renal', page: 1 }));
    await user.keyboard('{ArrowLeft}{Enter}');
    expect(screen.getByRole('tab', { name: 'Tests' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Full Blood Count')).toBeVisible();
    await user.keyboard('{ArrowRight}{Space}');
    expect(screen.getByRole('tab', { name: 'Panels' })).toHaveAttribute('aria-selected', 'true');
  });

  it('clears a deep-linked panel when switching to Tests', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    renderLabCatalogPage('/laboratory/catalog?panel=panel-1');
    await userEvent.click(screen.getByRole('tab', { name: 'Tests' }));
    expect(screen.getByTestId('route')).toHaveTextContent('?tab=tests page 1');
    expect(screen.queryByText(/selected panel/i)).toBeNull();
  });

  it('summarizes visible definitions without issuing one-row cursor estimates as total counts', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    catalogRead.mockReturnValue({ data: {
      count: 4, count_exact: false, next: 'cursor',
      results: [
        { id: '1', name: 'A', is_system_default: true },
        { id: '2', name: 'B', is_system_default: false },
        { id: '3', name: 'C', is_system_default: true, is_facility_modified: true },
      ],
    } });
    renderLabCatalogPage();
    expect(screen.getByText('3 tests on this page · 1 modified · 1 custom')).toBeVisible();
    for (const read of [catalogRead, panelRead]) {
      expect(read).not.toHaveBeenCalledWith(expect.objectContaining({ page_size: 1 }));
    }
  });

  it('keeps an unavailable panel catalog distinct from a valid empty list', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    panelRead.mockReturnValue({ isError: true });
    renderLabCatalogPage('/laboratory/catalog?tab=panels');
    expect(screen.getByText(/current panel catalog could not be loaded/)).toBeVisible();
    expect(screen.queryByText('No panels found')).toBeNull();
  });

  it('sizes just the test placeholder rows from verified page metadata', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    catalogRead.mockImplementation(({ page_size: limit }) => limit === 24
      ? { isLoading: true, isFetching: true, catalogMetadata: { pageSize: 24, rows: 2 } }
      : undefined);
    renderLabCatalogPage();
    // A table header and two inert rows. No catalog totals appear before the first page arrives.
    expect(screen.getByRole('tabpanel').querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
    expect(screen.queryByText('Full Blood Count')).toBeNull();
    expect(screen.queryByText('No tests found')).toBeNull();
  });

  it('reports an unavailable test catalog instead of displaying retained or empty rows', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    catalogRead.mockImplementation(({ page_size: limit }) => limit === 24 ? { isError: true } : undefined);
    renderLabCatalogPage();
    expect(screen.getByText(/current test catalog could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText('Full Blood Count')).toBeNull();
    expect(screen.queryByText('No tests found')).toBeNull();
  });

  it('keeps lab catalog mutation controls available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderLabCatalogPage();

    expect(screen.getByRole('button', { name: /add test/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
  });

  it('shows the selected panel from a catalog deep link', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderLabCatalogPage('/laboratory/catalog?tab=panels&panel=panel-1');

    expect(screen.getByText(/selected panel/i)).toBeInTheDocument();
    expect(screen.getAllByText('Renal Function Panel').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-omni-target="true"]')).toBeInTheDocument();
  });
});
