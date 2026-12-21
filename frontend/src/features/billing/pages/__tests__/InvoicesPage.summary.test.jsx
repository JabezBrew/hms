import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import InvoicesPage from '../InvoicesPage';

const invoices = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { adminAccess: { capabilities: ['billing.view'] } } }) }));
const details = vi.hoisted(() => ({ patient: vi.fn(() => ({})), balances: vi.fn(), insurance: vi.fn() }));
vi.mock('@/features/billing/hooks', () => ({
  useInvoices: invoices,
  usePatientInvoices: details.balances,
  usePatientInsurance: details.insurance,
}));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatientDemographics: details.patient }));

const page = () => <MemoryRouter><InvoicesPage /></MemoryRouter>;

describe('Invoice list context', () => {
  it('opens one patient inline and keeps each supplied balance in its own currency', async () => {
    const user = userEvent.setup();
    const row = { id: 'invoice-a', patient: 'record-a', invoice_number: 'INV-A', status: 'issued' };
    invoices.mockReturnValue({ data: { results: [row], count: 1 } });
    details.patient.mockReturnValue({ data: { id: row.patient, name: 'Synthetic record' } });
    details.insurance.mockReturnValue({ data: { results: [{ id: 'plan', plan_name: 'Example cover' }] } });
    details.balances.mockReturnValue({ data: [
      { ...row, patient_id: row.patient, currency: 'GHS', balance_due: 0, total_amount: 200 },
      { id: 'invoice-b', patient_id: row.patient, currency: 'USD', balance_due: 45, invoice_number: 'INV-B' },
    ] });
    const { rerender } = render(page());
    expect(screen.getByRole('table', { name: 'Invoices' })).toBeVisible();
    expect(details.balances).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: 'Patient' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(details.balances).toHaveBeenCalledWith(row.patient, { limit: 3 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const section = screen.getByRole('region', { name: 'Patient details' });
    expect(section).toHaveTextContent('Example cover');
    expect(section).not.toHaveTextContent('0%');
    expect(section).toHaveTextContent(/0\.00/);
    expect(section).toHaveTextContent(/45\.00/);
    expect(section).not.toHaveTextContent(/200\.00|Outstanding/);
    details.patient.mockReturnValue({ isError: true, data: { id: row.patient, name: 'Synthetic record' } });
    rerender(page());
    expect(screen.getByRole('alert')).toHaveTextContent('Patient details unavailable');
    expect(screen.queryByText('Example cover')).not.toBeInTheDocument();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the invoice search mounted and hides stale results after a failed read', async () => {
    const refetch = vi.fn();
    invoices.mockReturnValue({ data: { results: [{ id: 'test', invoice_number: 'EXAMPLE' }] } });
    const { rerender } = render(page());
    const input = screen.getByRole('searchbox');
    input.focus();
    invoices.mockReturnValue({ error: new Error('internal detail'), refetch });
    rerender(page());
    expect(input).toHaveFocus();
    expect(screen.queryByText('EXAMPLE')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Invoices unavailable');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
  });


  it('keeps the invoice and MRN together and distinguishes cursor minimums from exact counts', () => {
    const record = {
      id: 'billing-1', invoice_number: 'INV-001', patient_name: 'EX-1', patient_mrn: 'EX-1',
      status: 'issued', total_amount: 15, balance_due: 15, currency: 'GHS',
    };
    invoices.mockReturnValue({ data: { results: [record], count: 21, count_exact: false, next: 'more' } });
    const { rerender } = render(page());
    expect(screen.getByText('At least 21 invoices found')).toBeVisible();
    const identity = screen.getByText('INV-001').closest('[role="cell"]');
    expect(identity).toHaveAttribute('data-identity-cell', 'true');
    expect(within(identity).getByText('MRN EX-1')).toBeVisible();
    const search = screen.getByRole('searchbox', { name: /invoice number or patient/i });
    search.focus();
    invoices.mockReturnValue({ isLoading: true });
    rerender(page());
    expect(search).toHaveFocus();
    expect(screen.getByText('Loading invoices…')).toBeVisible();
    expect(screen.queryByText('INV-001')).not.toBeInTheDocument();
    invoices.mockReturnValue({ data: { results: [record], count: 1, count_exact: true } });
    rerender(page());
    expect(screen.getByText('1 invoice found')).toBeVisible();
  });
});
