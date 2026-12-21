import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PharmacyQueue } from '../PharmacyQueue';

let medications;
const originalRuntime = window.__HMS_RUNTIME_CONFIG__;

vi.mock('@/features/nursing/hooks', () => ({
  usePendingDispensingGrouped: () => ({ data: medications, isLoading: false }),
  useBulkDispense: () => ({ isPending: false }),
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: {
  id: 'test-user',
  accessContext: { features: ['pharmacy', 'patients'], patient_visibility: ['demographics', 'prescription'] },
  adminAccess: { capabilities: ['pharmacy.dispense', 'patient.demographics.view'] },
} }) }));
vi.mock('@/features/pharmacy/components/DispensingIssueRecovery', () => ({
  DispensingIssueRecovery: () => null,
}));
vi.mock('@/features/pharmacy/components/DispensingConfirmationDialog', () => ({
  DispensingConfirmationDialog: ({ medication }) => (
    <output>{medication.patient} · {medication.id}</output>
  ),
}));

function renderQueue(count, singlePatient = false) {
  medications = Array.from({ length: count }, (_, index) => ({
    id: `medication-${index}`,
    patient: `patient-${singlePatient ? 0 : index}`,
    patient_name: `Synthetic patient ${singlePatient ? 0 : index}`,
    patient_mrn: 'Synthetic code',
    medication_name: `Product ${index}`,
  }));
  return render(<PharmacyQueue />);
}

describe('Pharmacy queue windowing', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    // jsdom has no layout. Give the real virtualizer variable-height sections.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
      if (!this.hasAttribute('data-index')) return parseInt(this.style.height, 10) || 0;
      const rows = this.querySelectorAll('button').length - 1;
      return this.querySelector('article') ? 80 + 72 * rows : 80;
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
  });

  it.each([false, true])('bounds the number of rendered medications in both views (single patient %s)', (singlePatient) => {
    renderQueue(96, singlePatient);
    expect(screen.getAllByText('Dispense').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Dispense').length).toBeLessThan(40);
    expect(screen.getByText('Product 0')).toBeInTheDocument();
    fireEvent.click(screen.getByText('All Medications'));
    expect(screen.getByText('All Pending Medications (96)')).toBeInTheDocument();
    expect(screen.getAllByText('Dispense').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Dispense').length).toBeLessThan(40);
  });

  it.each(['By Patient', 'All Medications'])('targets the correct offscreen row after scrolling in %s', (view) => {
    const { container } = renderQueue(96);
    fireEvent.click(screen.getByText(view));
    const spacer = container.querySelector('[data-index]').parentElement;
    const viewport = spacer.parentElement;
    fireEvent.scroll(viewport, {
      target: { scrollTop: parseInt(spacer.style.height, 10) - viewport.offsetHeight },
    });
    expect(screen.queryByText('Product 0')).not.toBeInTheDocument();
    expect(screen.getByText('Product 95')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('Dispense').at(-1));
    expect(screen.getByText('patient-95 · medication-95')).toBeInTheDocument();
  });

  it.each(['By Patient', 'All Medications'])('debounces local search and preserves the selected identities in %s', (view) => {
    vi.useFakeTimers();
    renderQueue(96);
    fireEvent.click(screen.getByText(view));
    const input = screen.getByLabelText('Search by patient name or medication');
    expect(screen.queryByText('Product 95')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'Product 9' } });
    act(() => vi.advanceTimersByTime(100));
    fireEvent.change(input, { target: { value: 'Product 95' } });
    act(() => vi.advanceTimersByTime(249));
    expect(screen.getByText('Product 0')).toBeInTheDocument();
    expect(screen.getAllByText('Dispense')[0]).toBeDisabled();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('Product 95')).toBeInTheDocument();
    expect(screen.queryByText('Product 0')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Patient'));
    expect(screen.getByRole('region', { name: 'Patient details' })).toHaveTextContent('Synthetic patient 95');
    expect(screen.getByRole('button', { name: 'Patient' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(input).toHaveValue('Product 95');
    fireEvent.click(screen.getByText('Dispense'));
    expect(screen.getByText('patient-95 · medication-95')).toBeInTheDocument();
  });

  it('retains patient-wide selection across virtual sections outside V2', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    renderQueue(96, true);
    expect(screen.getByText(/1–6 of 96 medications/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(screen.getByText('96 medications selected')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox').every((control) => control.getAttribute('aria-checked') === 'true')).toBe(true);
  });

  it('distinguishes a filtered miss from an empty queue and clears the search in place', () => {
    vi.useFakeTimers();
    renderQueue(4);
    const search = screen.getByLabelText('Search by patient name or medication');
    fireEvent.change(search, { target: { value: 'nonmatching' } });
    act(() => vi.advanceTimersByTime(250));
    expect(screen.getByRole('heading', { name: 'No matching medications' })).toBeInTheDocument();
    expect(screen.queryByText('Queue Empty')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    act(() => vi.advanceTimersByTime(250));
    expect(search).toHaveValue('');
    expect(screen.getAllByText('Dispense')).toHaveLength(4);
  });

  it('keeps all 40 rows mounted at the cutoff', () => {
    renderQueue(40);
    expect(screen.getAllByText('Dispense')).toHaveLength(40);
    fireEvent.click(screen.getByText('All Medications'));
    expect(screen.getAllByText('Dispense')).toHaveLength(40);
  });
});
