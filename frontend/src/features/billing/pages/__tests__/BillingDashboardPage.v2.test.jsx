import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BillingDashboardPage from '../BillingDashboardPage';

const fixture = vi.hoisted(() => ({ open: vi.fn(), session: null }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'cashier', adminAccess: { capabilities: fixture.grants } } }) }));
vi.mock('@/features/billing/hooks', () => ({
  useBillingDashboardMetrics: () => ({ data: {} }),
  useRecentInvoices: () => fixture.invoices,
  useRecentPayments: () => ({ data: [] }),
  useActiveFacilityBillingSettings: () => ({}),
  useCurrentCashSession: () => fixture.session,
  useCashSessionTotals: () => ({}),
  useOpenCashSession: () => ({ mutateAsync: fixture.open }),
  useCloseCashSession: () => ({}),
  useCashDrawers: () => ({
    isSuccess: true,
    data: [
      { id: 'drawer-1', name: 'Main', code: 'MAIN' },
      { id: 'drawer-2', name: 'West', code: 'WEST' },
    ],
  }),
}));

function renderDashboard() {
  render(<MemoryRouter><BillingDashboardPage /></MemoryRouter>);
}

describe('Billing dashboard cash session', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    fixture.open.mockReset();
    fixture.grants = ['billing.view', 'billing.manage'];
    fixture.invoices = { data: [] };
    fixture.session = { data: { session: null } };
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('keeps a read-only overview free of drawer writes, invoice creation and duplicate workspace links', () => {
    fixture.grants = ['billing.view'];
    renderDashboard();
    expect(screen.getByText('No open cash session')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'New Invoice' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'More billing tools' })).not.toBeInTheDocument();
  });

  it('keeps the cash drawer and other work available if recent invoices fail', async () => {
    fixture.invoices = { error: new Error('internal detail'), refetch: vi.fn() };
    renderDashboard();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Recent invoices unavailable');
    expect(screen.queryByText('No recent invoices')).not.toBeInTheDocument();
    expect(screen.getByText('No recent payments')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open Session' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixture.invoices.refetch).toHaveBeenCalledOnce();
  });

  it('requires an explicit drawer and a valid float before opening a session', async () => {
    const user = userEvent.setup();
    renderDashboard();
    const submit = screen.getByRole('button', { name: 'Open Session' });
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /cash drawer/i }));
    await user.click(screen.getByRole('option', { name: 'West (WEST)' }));
    const amount = screen.getByRole('spinbutton', { name: /opening float/i });
    await user.clear(amount);
    expect(submit).toBeDisabled();
    await user.type(amount, '0');
    await user.click(submit);
    expect(fixture.open).toHaveBeenCalledExactlyOnceWith({ drawer_id: 'drawer-2', opening_float_amount: 0 });
  });

  it('offers recovery instead of opening a drawer when the current session cannot be confirmed', async () => {
    const user = userEvent.setup();
    fixture.session = { isError: true, refetch: vi.fn() };
    renderDashboard();
    expect(screen.getByRole('alert')).toHaveTextContent('Current session could not be confirmed.');
    expect(screen.queryByRole('button', { name: 'Open Session' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixture.session.refetch).toHaveBeenCalledOnce();
    expect(fixture.open).not.toHaveBeenCalled();
  });
});
