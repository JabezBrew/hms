import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import LabOrderDetailSlideOver from '../LabOrderDetailSlideOver';

const { orderQuery, observationAdmitted, useRustRealtime } = vi.hoisted(() => ({
  orderQuery: vi.fn(),
  observationAdmitted: vi.fn(),
  useRustRealtime: vi.fn(),
}));

vi.mock('@/features/laboratory/hooks', () => ({ useLabOrder: orderQuery }));
vi.mock('@/features/laboratory/ordered-definition/readScope', () => ({ observationAdmitted }));
vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../CancelOrderDialog', () => ({ CancelOrderDialog: () => null }));
vi.mock('../SpecimenCollectionDialog', () => ({ SpecimenCollectionDialog: () => null }));
vi.mock('../LabResultEntrySlideOver', () => ({ LabResultEntrySlideOver: () => null }));

function renderDetail(detail) {
  const client = new QueryClient();
  return render(detail, { wrapper: ({ children }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

const orderId = '01234567-89ab-4cde-8123-456789abcdef';
const otherOrderId = '89abcdef-0123-4567-89ab-cdef01234567';
const order = { id: orderId, status: 'completed' };
const refetch = vi.fn();
const refreshWorklist = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  orderQuery.mockImplementation(id => ({ data: id ? order : undefined, refetch }));
  observationAdmitted.mockImplementation(value => value === order);
});

it('refreshes the admitted selected order and current worklist through HTTP on a realtime hint', () => {
  renderDetail(<LabOrderDetailSlideOver open orderId={orderId.toUpperCase()} onWorklistRefresh={refreshWorklist} />);
  expect(useRustRealtime).toHaveBeenLastCalledWith('laboratory', true, expect.any(Function), orderId, expect.any(Function));
  const [, , hint] = useRustRealtime.mock.lastCall;

  hint();
  expect(refetch).toHaveBeenCalledExactlyOnceWith({ cancelRefetch: true });
  expect(refreshWorklist).toHaveBeenCalledExactlyOnceWith({ cancelRefetch: true });

  observationAdmitted.mockReturnValue(false);
  hint();
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(refreshWorklist).toHaveBeenCalledTimes(1);
});

it('requires an open slide-over with admitted details for the exact selected order', () => {
  const { rerender } = renderDetail(<LabOrderDetailSlideOver open orderId={otherOrderId} />);
  expect(useRustRealtime).toHaveBeenLastCalledWith('laboratory', false, expect.any(Function), null, expect.any(Function));

  observationAdmitted.mockReturnValue(false);
  rerender(<LabOrderDetailSlideOver open orderId={orderId} />);
  expect(useRustRealtime).toHaveBeenLastCalledWith('laboratory', false, expect.any(Function), null, expect.any(Function));

  rerender(<LabOrderDetailSlideOver open={false} orderId={orderId} />);
  expect(orderQuery).toHaveBeenLastCalledWith(null);
  expect(useRustRealtime).toHaveBeenLastCalledWith('laboratory', false, expect.any(Function), null, expect.any(Function));
});
