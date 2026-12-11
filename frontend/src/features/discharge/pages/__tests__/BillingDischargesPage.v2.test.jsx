import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BillingDischargesPage from '../BillingDischargesPage';

const request = vi.hoisted(() => vi.fn());
const caseId = '31b40000-0000-4000-8000-000000000001';
const admissionId = '31b40000-0000-4000-8000-000000000002';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'staff' }, sessionReady: true }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ networkConfirmed: true, canRead: true }) }));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => 'billing-scope' }));
vi.mock('@/lib/api/v2/client', () => ({ v2Request: request }));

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
