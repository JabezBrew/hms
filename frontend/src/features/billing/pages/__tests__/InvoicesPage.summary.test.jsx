import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import InvoicesPage from '../InvoicesPage';

const invoices = vi.hoisted(() => vi.fn());
vi.mock('@/features/billing/hooks', () => ({ useInvoices: invoices }));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatient: () => ({}) }));
vi.mock('@/components/patients/PatientContextPanel', () => ({ default: () => null }));

const page = () => <MemoryRouter><InvoicesPage /></MemoryRouter>;

describe('Invoice list context', () => {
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
