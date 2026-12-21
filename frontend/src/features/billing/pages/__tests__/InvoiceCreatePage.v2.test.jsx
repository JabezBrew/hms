import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import InvoiceCreatePage from '../InvoiceCreatePage';
import { patientsApi } from '@/lib/api/patients';
import { apiClient } from '@/lib/api-client';

const billing = vi.hoisted(() => ({ create: vi.fn(), services: [] }));
vi.mock('@/features/billing/hooks', () => ({
  useCreateInvoice: () => ({ mutateAsync: billing.create, isPending: false }),
  useServices: () => ({ data: billing.services, isLoading: false }),
}));

const shims = ['hasPointerCapture', 'releasePointerCapture', 'setPointerCapture', 'scrollIntoView']
  .filter((name) => !Object.hasOwn(Element.prototype, name));
beforeAll(() => {
  for (const name of shims) {
    Object.defineProperty(Element.prototype, name, { configurable: true, value: name === 'hasPointerCapture' ? () => false : () => {} });
  }
});
afterAll(() => { for (const name of shims) delete Element.prototype[name]; });

const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const displayCurrency = new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS', minimumFractionDigits: 2 });

function invoicePage(entry = '/billing/invoices/new?patient=patient-1') {
  return (
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/billing/invoices/new" element={<InvoiceCreatePage />} />
        <Route path="/billing/invoices/:id" element={<p>Invoice recorded</p>} />
      </Routes>
    </MemoryRouter>
  );
}

vi.mock('@/components/patients/PatientSelector', () => ({
  default: () => <div data-testid="patient-selector" />,
}));

vi.mock('@/lib/api/patients', () => ({
  patientsApi: {
    getPatient: vi.fn(),
  },
}));

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

describe('InvoiceCreatePage Rust V2 bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    billing.services = [];
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    patientsApi.getPatient.mockResolvedValue({
      id: 'patient-1',
      first_name: 'Ama',
      last_name: 'Mensah',
      medical_record_number: 'MRN-MAIN-2026-000001',
    });
    apiClient.get.mockRejectedValue(new Error('legacy patient endpoint should not be called'));
  });

  afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = oldRuntime; });

  it('loads a preselected patient through the patient API bridge', async () => {
    render(invoicePage());

    await waitFor(() => {
      expect(patientsApi.getPatient).toHaveBeenCalledWith('patient-1', { signal: expect.any(AbortSignal) });
    });
    expect(apiClient.get).not.toHaveBeenCalledWith('/patients/patient-1/');
    expect(await screen.findByText('Ama Mensah')).toBeInTheDocument();
    expect(screen.getByText('MRN: MRN-MAIN-2026-000001')).toBeInTheDocument();
  });

  it('loads only the patient from the admission handoff in private route state', async () => {
    render(invoicePage({
      pathname: '/billing/invoices/new',
      state: { 'billing:invoicesPrivateFilters': { patientId: 'patient-1' } },
    }));
    expect(await screen.findByText('Ama Mensah')).toBeVisible();
    expect(patientsApi.getPatient).toHaveBeenCalledTimes(1);
  });

  it('refuses a mismatched patient during handoff', async () => {
    render(invoicePage({
      pathname: '/billing/invoices/new',
      state: { 'billing:invoicesPrivateFilters': { patientId: 'another-patient' } },
    }));
    expect(await screen.findByText(/could not confirm the patient/i)).toBeVisible();
    expect(screen.queryByText('Ama Mensah')).not.toBeInTheDocument();
  });

  it('shows one service and only fields supported by the Rust invoice contract', async () => {
    render(invoicePage());
    await screen.findByText('Ama Mensah');

    expect(screen.getByText('Select one service and enter its quantity.')).toBeVisible();
    expect(screen.getAllByRole('combobox', { name: /service/i })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Add Item' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Due Date')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Service or item description')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Notes' })).not.toBeInTheDocument();
  });

  it('retains the legacy invoice fields and ability to add a second item', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    const user = userEvent.setup();
    render(invoicePage());
    await screen.findByText('Ama Mensah');

    await user.click(screen.getByRole('button', { name: 'Add Item' }));
    expect(screen.getAllByRole('combobox', { name: /service/i })).toHaveLength(2);
    expect(screen.getByLabelText('Due Date')).toBeVisible();
    expect(screen.getAllByPlaceholderText('Service or item description')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Notes' })).toBeVisible();
  });

  it('offers explicitly priced zero-fee services and omits active services with no price', async () => {
    billing.services = [
      { id: 'unpriced', name: 'Service without a price', base_price: 0, service_price_id: null },
      { id: 'free', name: 'Complimentary service', base_price: 0, service_price_id: 'live-zero-price' },
      { id: 'priced', name: 'Standard service', base_price: 45, service_price_id: 'live-rate' },
    ];
    billing.create.mockResolvedValue({ id: 'created' });
    const user = userEvent.setup();
    render(invoicePage());
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('combobox', { name: /service/i }));
    expect(screen.queryByRole('option', { name: /service without a price/i })).not.toBeInTheDocument();
    const free = screen.getByRole('option', { name: /complimentary service/i });
    expect(free).toHaveTextContent(displayCurrency.format(0));
    expect(screen.getByRole('option', { name: /standard service/i })).toBeVisible();
    await user.click(free);
    await user.click(screen.getByRole('button', { name: /create invoice/i }));

    expect(billing.create).toHaveBeenCalledWith({
      patient: 'patient-1',
      items: [{ service: 'free', service_price_id: 'live-zero-price', quantity: 1 }],
    });
  });

  it('requires a current price when a picked service becomes unpriced', async () => {
    billing.services = [{ id: 'selected', name: 'Changing service', base_price: 30, service_price_id: 'first-price' }];
    const user = userEvent.setup();
    const view = render(invoicePage());
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('combobox', { name: /service/i }));
    await user.click(screen.getByRole('option', { name: /changing service/i }));
    billing.services = [{ id: 'selected', name: 'Changing service', base_price: 0, service_price_id: null }];
    view.rerender(invoicePage());
    await user.click(screen.getByRole('button', { name: /create invoice/i }));

    expect(screen.getByText('Choose services with current prices.')).toBeVisible();
    expect(billing.create).not.toHaveBeenCalled();
  });
});
