import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CashSessionsPage from '../CashSessionsPage';

const fixtures = vi.hoisted(() => ({ user: null, detail: vi.fn(), record: vi.fn(), receipt: vi.fn() }));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: fixtures.user }),
}));

vi.mock('@/features/billing/api/cashReview', () => ({
  cashReviewApi: { detail: fixtures.detail, record: fixtures.record, receipt: fixtures.receipt },
}));

vi.mock('@/features/billing/hooks', () => ({
  useCashSessions: () => ({
    data: {
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: 'session-1',
          opened_at: '2026-05-12T08:00:00Z',
          opened_by_name: 'Cashier One',
          status: 'closed',
          expected_cash_amount: 100,
          counted_cash_amount: 98,
          variance_cash_amount: -2,
          is_flagged: true,
          review_notes: 'Needs review',
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useCurrentCashSession: () => ({
    data: { session: null },
    refetch: vi.fn(),
  }),
  useCashSessionTotals: () => ({ data: null }),
  useOpenCashSession: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCloseCashSession: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useReviewCashSession: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/components/ui/VirtualizedTable', () => ({
  VirtualizedTable: ({ rows = [], columns = [] }) => (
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

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/billing/cash-sessions']}>
        <CashSessionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CashSessionsPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.user = { role: 'admin' };
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('requires explicit billing management authority for the Rust review action', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderPage();

    expect(screen.queryByRole('button', { name: /review/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open session/i })).toBeInTheDocument();
  });

  it('loads the exact closed balance and records one reviewed note through Rust', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    fixtures.user = { role: 'billing_officer', adminAccess: { capabilities: ['billing.manage'] } };
    const close = {
      closed_at: '2026-05-12T09:00:00Z', expected_cash_minor: 10000,
      counted_cash_minor: 9800, variance_minor: -200, currency: 'GHS',
    };
    const detail = { cash_session_id: 'session-1', close, review: null };
    fixtures.detail.mockResolvedValue(detail);
    fixtures.record.mockResolvedValue({ ...detail, review: {
      close, notes: 'Synthetic variance review', reviewed_at: '2026-05-12T09:10:00Z',
    } });
    const user = userEvent.setup();
    renderPage();
    expect(fixtures.detail).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByRole('dialog', { name: 'Review cash session' })).toBeVisible();
    const note = await screen.findByLabelText('Review note (optional)');
    expect(note).toHaveValue('');
    expect(fixtures.detail).toHaveBeenCalledWith('session-1', { signal: expect.any(AbortSignal) });
    await user.type(note, 'Synthetic variance review');
    await user.click(screen.getByRole('button', { name: 'Record review' }));
    expect(fixtures.record).toHaveBeenCalledOnce();
    expect(fixtures.record).toHaveBeenCalledWith('session-1', {
      client_request_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
      expected_closed_at: close.closed_at,
      notes: 'Synthetic variance review',
    });
    expect(await screen.findByText(/Review recorded/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record review' })).not.toBeInTheDocument();
  });

  it('retains the original request after a lost response and checks it only after a user action', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    fixtures.user = { adminAccess: { capabilities: ['billing.manage'] } };
    const close = {
      closed_at: '2026-05-12T09:00:00Z', expected_cash_minor: 10000,
      counted_cash_minor: 9800, variance_minor: -200, currency: 'GHS',
    };
    const detail = { cash_session_id: 'session-1', close, review: null };
    fixtures.detail.mockResolvedValue(detail);
    fixtures.record.mockRejectedValueOnce(Object.assign(new Error('Connection lost'), { status: 0 }));
    fixtures.receipt.mockResolvedValue({ ...detail, review: {
      close, notes: null, reviewed_at: '2026-05-12T09:10:00Z',
    } });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    const record = await screen.findByRole('button', { name: 'Record review' });
    await waitFor(() => expect(record).toBeEnabled());
    await user.click(record);
    const check = await screen.findByRole('button', { name: 'Check original review' });
    expect(fixtures.receipt).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Record review' })).not.toBeInTheDocument();
    const requestId = fixtures.record.mock.calls[0][1].client_request_id;
    await user.click(check);
    expect(await screen.findByText(/Review recorded/)).toBeVisible();
    expect(fixtures.receipt).toHaveBeenCalledWith('session-1', requestId, { signal: expect.any(AbortSignal) });
    expect(fixtures.record).toHaveBeenCalledOnce();
  });

  it('keeps admin review actions available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderPage();

    expect(screen.getByRole('button', { name: /review/i })).toBeInTheDocument();
  });
});
