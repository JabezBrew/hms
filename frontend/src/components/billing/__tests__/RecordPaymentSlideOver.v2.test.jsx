import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import RecordPaymentSlideOver from '../RecordPaymentSlideOver';

const { actorId, openCashSession, ownedCashSessions, paymentRecovery, recordPayment, getRecordedPayment } = vi.hoisted(() => ({
  actorId: '2b021972-eb58-49f0-ba89-ce1997302255',
  openCashSession: vi.fn().mockResolvedValue({}),
  ownedCashSessions: vi.fn(),
  paymentRecovery: vi.fn(),
  recordPayment: vi.fn().mockResolvedValue({}),
  getRecordedPayment: vi.fn(),
}));

vi.mock('@/features/billing/api', () => ({
  billingApi: { getRecordedPaymentCommand: getRecordedPayment },
}));
vi.mock('@/features/billing/hooks/usePaymentCommandRecovery', () => ({
  usePaymentCommandRecovery: paymentRecovery,
}));
vi.mock('@/lib/api/v2/networkAccessGuard', async (original) => ({
  ...await original(),
  currentNetworkPrincipal: () => ({ id: actorId }),
}));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({
  useScopedNotifications: () => () => ({ isCurrent: () => true }),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/features/billing/hooks', () => ({
  useActiveFacilityBillingSettings: () => ({
    data: [{ cash_control_enabled: true }],
  }),
  useCurrentCashSession: () => ({ data: { session: null } }),
  useOwnedOpenCashSessions: ownedCashSessions,
  useCashDrawers: () => ({
    isSuccess: true,
    data: [
      { id: 'drawer-1', name: 'Main drawer', code: 'MAIN' },
      { id: 'drawer-2', name: 'West drawer', code: 'WEST' },
    ],
  }),
  useOpenCashSession: () => ({ mutateAsync: openCashSession, isPending: false }),
  useRecordPayment: () => ({ mutateAsync: recordPayment, isPending: false }),
  useCreatePaymentIntent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }) => (
    <select
      aria-label="Payment Method"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({ children }) => children,
  SelectValue: () => null,
  SelectContent: ({ children }) => children,
  SelectItem: ({ value, children }) => <option value={value}>{children}</option>,
}));

const invoice = {
  id: 'invoice-1',
  invoice_number: 'INV-001',
  patient_name: 'Synthetic Patient',
  patient_mrn: 'P-TEST',
  balance_due: 75,
  total_amount: 100,
  amount_paid: 25,
  patient_phone: '0240000000',
};

function renderPanel(onClose = vi.fn()) {
  return render(
    <RecordPaymentSlideOver
      open
      onClose={onClose}
      invoice={invoice}
      onRefreshInvoice={vi.fn()}
    />,
  );
}

async function chooseMobileMoney() {
  const user = userEvent.setup();
  await user.selectOptions(screen.getByLabelText(/payment method/i), 'mobile_money');
}

describe('RecordPaymentSlideOver Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ownedCashSessions.mockReturnValue({ isSuccess: true, scope: 'actor-scope', sessions: [] });
    paymentRecovery.mockReturnValue({ actorId });
    recordPayment.mockResolvedValue({});
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('does not propose collecting the entire episode invoice from the patient', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    render(<RecordPaymentSlideOver open onClose={vi.fn()} invoice={{ ...invoice, admission_case_id: 'admission' }} />);
    expect(screen.getByLabelText(/payment amount/i)).toHaveValue(null);
    expect(screen.queryByRole('button', { name: 'Full Amount' })).not.toBeInTheDocument();
    expect(screen.getByText(/verified patient share/i)).toBeInTheDocument();
  });

  it('requires an open session for cash but lets a bank transfer post without one', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();

    renderPanel();
    expect(screen.getByText('Synthetic Patient')).toBeVisible();
    expect(screen.getByText('P-TEST · INV-001')).toBeVisible();

    const submit = screen.getByRole('button', { name: /record payment \(manual\)/i });
    expect(screen.getByRole('button', { name: 'Open Session' })).toBeDisabled();
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(recordPayment).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText(/payment method/i), 'bank_transfer');
    expect(screen.queryByRole('button', { name: 'Open Session' })).not.toBeInTheDocument();
    await user.click(submit);
    expect(recordPayment).toHaveBeenCalledExactlyOnceWith({
      invoiceId: invoice.id,
      actorId,
      data: {
        amount: 75,
        payment_method: 'bank_transfer',
        client_request_id: expect.any(String),
      },
    });
  });

  it('posts the explicitly selected open cash session rather than the newest one', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    ownedCashSessions.mockReturnValue({
      isSuccess: true,
      scope: 'actor-scope',
      sessions: [
        { id: 'session-1', drawer_code: 'MAIN', currency: 'GHS' },
        { id: 'session-2', drawer_code: 'WEST', currency: 'GHS' },
        { id: 'session-eur', drawer_code: 'EURO', currency: 'EUR' },
      ],
    });
    const user = userEvent.setup();
    renderPanel();

    const submit = screen.getByRole('button', { name: /record payment \(manual\)/i });
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /cash drawer/i }));
    expect(screen.queryByRole('option', { name: 'EURO' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'WEST' }));

    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(recordPayment).toHaveBeenCalledExactlyOnceWith({
      invoiceId: invoice.id,
      actorId,
      data: {
        amount: 75,
        payment_method: 'cash',
        cash_session_id: 'session-2',
        client_request_id: expect.any(String),
      },
    });
  });

  it.each(['recorded', 'void'])('retries only the original request and describes its live %s status', async (status) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const onClose = vi.fn();
    recordPayment.mockRejectedValueOnce({ status: 0 }).mockResolvedValueOnce({ status });
    paymentRecovery.mockImplementation(() => ({
      actorId,
      candidate: recordPayment.mock.calls.length ? {
        requestId: recordPayment.mock.calls[0][0].data.client_request_id,
        entryId: 'pending-entry',
      } : null,
    }));
    getRecordedPayment.mockRejectedValueOnce({
      status: 404,
      data: { error: { code: 'payment_command_not_found' } },
    });
    const user = userEvent.setup();
    renderPanel(onClose);
    await user.selectOptions(screen.getByLabelText(/payment method/i), 'bank_transfer');
    const submit = screen.getByRole('button', { name: /record payment \(manual\)/i });
    await user.click(submit);

    expect(onClose).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Retry original payment' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check original payment' }));
    await user.click(await screen.findByRole('button', { name: 'Retry original payment' }));

    expect(recordPayment).toHaveBeenCalledTimes(2);
    expect(recordPayment.mock.calls[1][0]).toEqual(recordPayment.mock.calls[0][0]);
    expect(onClose).toHaveBeenCalledTimes(1);
    if (status === 'void') {
      expect(toast.info).toHaveBeenCalledWith('The original payment was recorded and has since been voided.');
      expect(toast.success).not.toHaveBeenCalled();
    } else {
      expect(toast.success).toHaveBeenCalledWith('Payment recorded successfully');
    }
  });

  it('starts only one payment when submit is activated twice before the first response', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    let complete;
    recordPayment.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    const user = userEvent.setup();
    renderPanel();

    await user.selectOptions(screen.getByLabelText(/payment method/i), 'bank_transfer');
    await user.dblClick(screen.getByRole('button', { name: /record payment \(manual\)/i }));

    expect(recordPayment).toHaveBeenCalledTimes(1);
    await act(async () => complete({}));
  });

  it('opens only the drawer the cashier selects', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();
    renderPanel();

    const open = screen.getByRole('button', { name: 'Open Session' });
    expect(open).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /cash drawer/i }));
    await user.click(screen.getByRole('option', { name: 'West drawer (WEST)' }));
    await user.click(open);

    expect(openCashSession).toHaveBeenCalledExactlyOnceWith({
      drawer_id: 'drawer-2',
      opening_float_amount: 0,
    });
  });

  it('selects the newly opened session only once confirmed for the same owner', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();
    const session = { id: 'west-session', drawer_id: 'drawer-2', drawer_code: 'WEST', status: 'open', currency: 'GHS' };
    openCashSession.mockResolvedValueOnce(session);
    const { rerender } = renderPanel();
    await user.click(screen.getByRole('button', { name: /cash drawer/i }));
    await user.click(screen.getByRole('option', { name: 'West drawer (WEST)' }));
    await user.click(screen.getByRole('button', { name: 'Open Session' }));
    const submit = screen.getByRole('button', { name: /record payment \(manual\)/i });
    expect(submit).toBeDisabled();
    ownedCashSessions.mockReturnValue({ isSuccess: true, scope: 'actor-scope', sessions: [session] });
    rerender(<RecordPaymentSlideOver open invoice={invoice} onClose={vi.fn()} />);
    expect(submit).toBeEnabled();
    expect(screen.getByRole('button', { name: /cash drawer/i })).toHaveTextContent('WEST');
    ownedCashSessions.mockReturnValue({ isSuccess: true, scope: 'other-scope', sessions: [session] });
    rerender(<RecordPaymentSlideOver open invoice={invoice} onClose={vi.fn()} />);
    expect(submit).toBeDisabled();
  });

  it('keeps manual mobile money payments but hides Hubtel prompts in Rust V2 mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderPanel();
    await chooseMobileMoney();

    expect(screen.queryByText(/hubtel collection/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /send prompt/i })).not.toBeInTheDocument();
    expect(
      screen.getByText(/hubtel payment prompts are unavailable/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /record payment \(manual\)/i })).toBeInTheDocument();
  });

  it('keeps Hubtel prompts available outside Rust V2 mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderPanel();
    await chooseMobileMoney();

    expect(screen.getByText(/hubtel collection/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send prompt/i })).toBeInTheDocument();
  });
});
