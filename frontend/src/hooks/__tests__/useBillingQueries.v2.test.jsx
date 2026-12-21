import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useBillingRule,
  useClaim,
  useInvoice,
  useNhisMappingImportJob,
  useOwnedOpenCashSessions,
  usePatientInsuranceById,
} from '../useBillingQueries';
import { billingApi } from '@/features/billing/api';
import { AuthContext } from '@/lib/auth/AuthContext';

vi.mock('@/features/billing/api', () => ({
  billingApi: {
    getBillingRule: vi.fn(),
    getCashSessions: vi.fn(),
    getClaim: vi.fn(),
    getInvoice: vi.fn(),
    getNhisMappingImportJob: vi.fn(),
    getPatientInsuranceById: vi.fn(),
  },
}));

function createWrapper(getUser = () => null) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 0,
        retry: false,
      },
    },
  });

  return function Wrapper({ children }) {
    return (
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ user: getUser() }}>{children}</AuthContext.Provider>
      </QueryClientProvider>
    );
  };
}

describe('useBillingQueries Rust V2 behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    billingApi.getBillingRule.mockResolvedValue({});
    billingApi.getClaim.mockResolvedValue({});
    billingApi.getInvoice.mockResolvedValue({});
    billingApi.getNhisMappingImportJob.mockResolvedValue({});
    billingApi.getPatientInsuranceById.mockResolvedValue({});
  });

  it('requests authorized invoice lines on the V2 detail surface', async () => {
    const original = window.__HMS_RUNTIME_CONFIG__;
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    try {
      const wrapper = createWrapper();
      renderHook(() => useInvoice('invoice-1'), { wrapper });
      await waitFor(() => expect(billingApi.getInvoice).toHaveBeenCalledWith('invoice-1', {
        signal: expect.any(AbortSignal), includeLines: true,
      }));
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = original;
    }
  });

  it('threads React Query AbortSignal into billing detail reads', async () => {
    const wrapper = createWrapper();

    renderHook(() => useInvoice('invoice-1'), { wrapper });
    renderHook(() => useClaim('claim-1'), { wrapper });
    renderHook(() => useBillingRule('rule-1'), { wrapper });

    await waitFor(() => {
      expect(billingApi.getInvoice).toHaveBeenCalledWith('invoice-1', {
        signal: expect.any(AbortSignal),
      });
      expect(billingApi.getClaim).toHaveBeenCalledWith('claim-1', {
        signal: expect.any(AbortSignal),
      });
      expect(billingApi.getBillingRule).toHaveBeenCalledWith('rule-1', {
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('threads React Query AbortSignal into billing ancillary detail reads', async () => {
    const wrapper = createWrapper();

    renderHook(() => usePatientInsuranceById('insurance-1'), { wrapper });
    renderHook(() => useNhisMappingImportJob('mapping-job-1'), { wrapper });

    await waitFor(() => {
      expect(billingApi.getPatientInsuranceById).toHaveBeenCalledWith('insurance-1', {
        signal: expect.any(AbortSignal),
      });
      expect(billingApi.getNhisMappingImportJob).toHaveBeenCalledWith('mapping-job-1', {
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('pages through open sessions for the signed-in cashier and clears the previous actor’s choices', async () => {
    let user = { id: 'actor-1' };
    const first = { id: 'first', status: 'open', opened_by_user_id: 'actor-1' };
    const second = { id: 'second', status: 'open', opened_by_user_id: 'actor-1' };
    const other = { id: 'other', status: 'open', opened_by_user_id: 'actor-2' };
    billingApi.getCashSessions
      .mockResolvedValueOnce({ results: [first, other], next: 'cursor-2' })
      .mockResolvedValueOnce({ results: [second], next: null })
      .mockResolvedValueOnce({ results: [other], next: null });

    const { result, rerender } = renderHook(() => useOwnedOpenCashSessions({ enabled: true }), {
      wrapper: createWrapper(() => user),
    });
    await waitFor(() => expect(result.current.sessions).toEqual([first]));
    const firstScope = result.current.scope;
    await act(() => result.current.fetchNextPage());
    await waitFor(() => expect(result.current.sessions).toEqual([first, second]));
    expect(billingApi.getCashSessions).toHaveBeenNthCalledWith(2, {
      status: 'open', mine: true, page_size: 25, cursor: 'cursor-2', signal: expect.any(AbortSignal),
    });

    user = { id: 'actor-2' };
    rerender();
    expect(result.current.scope).not.toBe(firstScope);
    expect(result.current.sessions).toEqual([]);
    await waitFor(() => expect(result.current.sessions).toEqual([other]));
  });
});
