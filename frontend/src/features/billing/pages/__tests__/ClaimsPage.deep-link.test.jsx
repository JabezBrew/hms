import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import ClaimsPage from '../ClaimsPage';

vi.mock('@/features/billing/hooks', () => ({
  useClaims: ({ status }) => ({
    data: {
      count: status === 'draft' ? 21 : 1,
      count_exact: status !== 'draft',
      next: status === 'draft' ? 'more' : null,
      results: [
        {
          id: 'claim-1',
          claim_number: 'CLM-001',
          patient_name: 'Patient One',
          invoice_number: 'INV-001',
          insurance_provider: 'NHIS',
          status: 'submitted',
          claimed_amount: 125,
          approved_amount: 0,
          created_at: '2026-01-01T10:00:00Z',
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useClaim: (id) => ({
    data: id
      ? {
          id,
          claim_number: 'CLM-001',
          patient_name: 'Patient One',
          status: 'submitted',
          claimed_amount: 125,
        }
      : null,
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/components/ui/VirtualizedTable', () => ({
  default: ({ rows = [], columns = [], getRowClassName, onRowClick }) => (
    <div>
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          className={getRowClassName?.(row)}
          onClick={() => onRowClick?.(row)}
        >
          {columns.map((column) => (
            <span key={column.key}>{column.render ? column.render(row) : row[column.key]}</span>
          ))}
        </button>
      ))}
    </div>
  ),
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(route = '/billing/claims') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route
          path="/billing/claims"
          element={(
            <>
              <LocationProbe />
              <ClaimsPage />
            </>
          )}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ClaimsPage Omni Search deep links', () => {
  it('renders a target claim panel from the claim route param', () => {
    renderPage('/billing/claims?claim=claim-1');

    const target = document.querySelector('[data-omni-target="true"]');
    expect(target).toHaveTextContent('CLM-001');
    expect(target).toHaveTextContent('Patient One');
  });

  it('keeps claim row navigation on the registered claims route', () => {
    renderPage();

    const row = screen.getByRole('button', { name: /CLM-001/i });
    expect(row).toHaveTextContent(/Approved: .*0\.00/);
    expect(row).toHaveTextContent('Created');
    fireEvent.click(row);

    expect(screen.getByTestId('location-probe')).toHaveTextContent('/billing/claims?claim=claim-1');
  });

  it('preserves page and filter on selection and dismisses the summary on new search', () => {
    renderPage('/billing/claims?status=submitted&page=2');
    fireEvent.click(screen.getByRole('button', { name: /CLM-001/i }));
    expect(screen.getByTestId('location-probe')).toHaveTextContent('status=submitted&page=2&claim=claim-1');
    expect(screen.getByRole('region', { name: 'Selected claim' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search claims'), { target: { value: 'synthetic-search' } });
    expect(screen.queryByRole('region', { name: 'Selected claim' })).not.toBeInTheDocument();
    expect(screen.getByTestId('location-probe').textContent).toBe('/billing/claims?status=submitted&page=1');
  });

  it('dismisses selected balances when changing status', async () => {
    const user = userEvent.setup();
    renderPage('/billing/claims?claim=claim-1');
    screen.getByRole('combobox', { name: 'Claim status' }).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('option', { name: 'Rejected' }));
    expect(screen.queryByRole('region', { name: 'Selected claim' })).not.toBeInTheDocument();
    expect(screen.getByTestId('location-probe')).toHaveTextContent('status=rejected');
  });

  it('labels a lower bound and closes the previous claim on page change', () => {
    renderPage('/billing/claims?status=draft&claim=claim-1');
    expect(screen.getByText('At least 21 claims found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
    expect(screen.queryByRole('region', { name: 'Selected claim' })).not.toBeInTheDocument();
    expect(screen.getByTestId('location-probe').textContent).toBe('/billing/claims?status=draft&page=2');
  });
});
