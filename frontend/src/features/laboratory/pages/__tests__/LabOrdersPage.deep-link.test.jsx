import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import LabOrdersPage from '../LabOrdersPage';

const { refreshWorklist } = vi.hoisted(() => ({ refreshWorklist: vi.fn() }));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { role: 'admin' } }),
}));

vi.mock('@/hooks/use-debounce', () => ({
  useDebounce: (value) => value,
}));

vi.mock('@/shared/hooks/useAfterInitialPaint', () => ({
  useAfterInitialPaint: () => true,
}));

vi.mock('@/features/staff/hooks', () => ({
  usePractitioners: () => ({ data: [] }),
}));

vi.mock('@/features/laboratory/hooks', () => ({
  usePaginatedLabOrders: () => ({
    data: { count: 0, page: 1, results: [] },
    isLoading: false,
    isFetching: false,
    refetch: refreshWorklist,
  }),
}));

vi.mock('@/components/laboratory', () => ({
  LabOrderDetailSlideOver: ({ open, orderId, onWorklistRefresh }) => open ? (
    <div>
      <div data-testid="lab-order-target">{orderId}</div>
      <button type="button" onClick={() => onWorklistRefresh({ cancelRefetch: false })}>Receive order hint</button>
    </div>
  ) : null,
}));

describe('LabOrdersPage deep links', () => {
  it('opens the deep-linked order and lets its hints refresh the current worklist', () => {
    render(
      <MemoryRouter initialEntries={['/laboratory/orders?order=order-target']}>
        <LabOrdersPage />
      </MemoryRouter>
    );

    expect(screen.getByTestId('lab-order-target')).toHaveTextContent('order-target');

    fireEvent.click(screen.getByRole('button', { name: 'Receive order hint' }));
    expect(refreshWorklist).toHaveBeenCalledExactlyOnceWith({ cancelRefetch: false });
  });
});
