import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BillingDischargesPage from '../BillingDischargesPage';

const request = vi.hoisted(() => vi.fn());
const caseId = '31b40000-0000-4000-8000-000000000001';
const admissionId = '31b40000-0000-4000-8000-000000000002';

const staff = vi.hoisted(() => ({
  id: 'staff', role: 'billing', adminAccess: { capabilities: [] },
  accessContext: { facility_id: 'facility', active_profile: 'hospital', features: ['billing'] },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: staff, sessionReady: true }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ networkConfirmed: true, canRead: true, canWrite: () => true }) }));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => 'billing-scope' }));
vi.mock('@/lib/api/v2/session', async (importOriginal) => ({ ...await importOriginal(), v2Request: request }));

const dischargeCase = {
  id: 'discharge-1',
  patient_name: 'Ama Mensah',
  ward_name: 'Medical Ward',
  medical_record_number: 'MRN-001',
  status: 'awaiting_clearance',
  medical_ready_at: '2026-05-12T08:00:00Z',
  billing_cutoff_at: '2026-05-12T08:00:00Z',
  invoice_summary: {
    invoice_count: 2,
    patient_balance_due: '120.00',
  },
  blockers: [
    {
      id: 'task-billing',
      task_type: 'billing_clearance',
      status: 'pending',
      blocking: true,
    },
  ],
  tasks: [
    {
      id: 'task-billing',
      task_type: 'billing_clearance',
      status: 'pending',
      blocking: true,
    },
  ],
};

vi.mock('@/shared/hooks/usePageMeta', () => ({
  usePageMeta: () => null,
}));

vi.mock('@/features/discharge/hooks/useDischargeCaseQueries', () => ({
  useDischargeCases: () => ({
    data: [dischargeCase],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDischargeCase: () => ({
    data: dischargeCase,
  }),
  useUpdateBillingCutoff: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useClearBilling: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

function renderPage(id = 'discharge-1') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/billing/discharges?case=${id}`]}>
        <BillingDischargesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('BillingDischargesPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    staff.accessContext.patient_visibility = ['demographics', 'billing'];
    staff.adminAccess.capabilities = ['billing.view', 'patient.demographics.view'];
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('loads the exact admission and leaves an open insurer balance separate from a settled patient balance', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    request.mockImplementation(async ({ path }) => path.endsWith('/{id}') ? {
      data: { discharge_case_id: caseId, admission_case_id: admissionId,
        currencies: [{ currency: 'GHS', patient_due_minor: '0', insurer_due_minor: '10200', draft_claim_minor: '0', review_required_count: 0 }] },
    } : { data: [{ discharge_case_id: caseId, admission_case_id: admissionId, patient_display_name: 'Synthetic Patient' }] });

    renderPage(caseId);

    expect(await screen.findByText('Patient balance settled')).toBeInTheDocument();
    expect(await screen.findByText('GHS 102.00')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Synthetic Patient' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save cutoff/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /clear billing/i })).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ pathParams: { id: caseId } }));
  });

  it('limits an exception to the current reviewed balance and keeps the debt visible', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    staff.adminAccess.capabilities = ['billing.view', 'billing.manage', 'admission.manage', 'patient.demographics.view'];
    const user = userEvent.setup();
    const revision = 'a'.repeat(64);
    const invoiceId = '31b40000-0000-4000-8000-000000000003';
    let approved = false;
    request.mockImplementation(async ({ method, path }) => {
      if (method === 'POST') {
        approved = true;
        return { data: { id: caseId, admission_case_id: admissionId, status: 'completed',
          blockers: [{ blocker_type: 'billing_clearance', status: 'overridden' }] } };
      }
      return path.endsWith('/{id}') ? {
        data: { discharge_case_id: caseId, admission_case_id: admissionId, billing_revision: revision,
          exception_approved: approved, currencies: [{ currency: 'GHS', patient_invoice_id: invoiceId, patient_due_minor: '12500',
            insurer_due_minor: '30000', draft_claim_minor: '0', review_required_count: 0 }] },
      } : { data: approved ? [] : [{ discharge_case_id: caseId, admission_case_id: admissionId, patient_display_name: 'Synthetic Patient' }] };
    });
    renderPage(caseId);
    expect(await screen.findByRole('link', { name: 'Open invoice' })).toHaveAttribute('href', `/billing/invoices/${invoiceId}`);
    await user.click(await screen.findByRole('button', { name: 'Review exception' }));
    const save = screen.getByRole('button', { name: 'Approve exception' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText('Reason for exception'), 'Reviewed by finance');
    await user.dblClick(save);
    expect(await screen.findByText('No open finance tasks.')).toBeVisible();
    expect(await screen.findByText('Finance exception approved')).toBeVisible();
    expect(screen.getByText('GHS 125.00')).toBeVisible();
    expect(request.mock.calls.filter(([config]) => config.method === 'POST')).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: '/api/v2/discharges/{id}/blockers/override', pathParams: { id: caseId },
      body: { blocker_type: 'billing_clearance', reason: 'Reviewed by finance', expected_billing_revision: revision },
    }));
  });

  it('keeps admissions-only accounts out of the finance workspace', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    staff.adminAccess.capabilities = ['admission.manage', 'patient.demographics.view'];
    renderPage(caseId);
    expect(screen.getByText('Discharge billing access unavailable')).toBeVisible();
    expect(request).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /exception/i })).not.toBeInTheDocument();
  });

  it('requires billing visibility before reading the queue or a deep-linked balance', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    staff.accessContext.patient_visibility = ['demographics'];
    renderPage(caseId);
    expect(screen.getByText('Discharge billing access unavailable')).toBeVisible();
    expect(request).not.toHaveBeenCalled();
  });

  it('withholds a balance for the right discharge but the wrong admission', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    request.mockImplementation(async ({ path }) => path.endsWith('/{id}') ? {
      data: { discharge_case_id: caseId, admission_case_id: caseId, currencies: [] },
    } : { data: [{ discharge_case_id: caseId, admission_case_id: admissionId, patient_display_name: 'Synthetic Patient' }] });
    renderPage(caseId);
    expect(await screen.findByText('Unable to load the selected balance')).toBeInTheDocument();
    expect(screen.queryByText(/no active invoices/i)).not.toBeInTheDocument();
  });

  it('does not show a settled balance for a different discharge', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    request.mockImplementation(async ({ path }) => path.endsWith('/{id}') ? {
      data: { discharge_case_id: admissionId, admission_case_id: admissionId, currencies: [] },
    } : { data: [] });
    renderPage(caseId);
    expect(await screen.findByText('Unable to load the selected balance')).toBeInTheDocument();
    expect(screen.queryByText('Patient balance settled')).not.toBeInTheDocument();
  });

  it('keeps billing clearance actions available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderPage();

    expect(screen.getByRole('button', { name: /save cutoff/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear billing/i })).toBeInTheDocument();
  });
});
