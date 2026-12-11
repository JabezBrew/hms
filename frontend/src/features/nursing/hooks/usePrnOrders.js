import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { nursingKeys } from '@/hooks/nursing/nursingQueryKeys';
import { getPrnOrdersPage, requestPrnDose } from '../api/prn';

const MAX_PRN_ORDER_PAGES = 100;

function nextPrnPage(lastPage, pages, _lastParam, params) {
  const next = lastPage.nextCursor;
  return next && pages.length < MAX_PRN_ORDER_PAGES && !params.includes(next) ? next : undefined;
}

export function usePrnOrders(admissionId, patientId) {
  const query = useInfiniteQuery({
    queryKey: nursingKeys.prnOrders(admissionId, getV2ClientScopeKey(), patientId),
    initialPageParam: null,
    queryFn: ({ pageParam, signal }) => getPrnOrdersPage(admissionId, pageParam, { signal, patientId }),
    getNextPageParam: nextPrnPage,
    enabled: Boolean(admissionId),
    staleTime: 0,
    refetchInterval: () => document.hidden ? false : 30000,
  });
  const lastPage = query.data?.pages.at(-1);
  const incomplete = Boolean(lastPage?.nextCursor && !query.hasNextPage);
  return { ...query, isError: query.isError || incomplete };
}

export function useRequestPrnDose() {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ signal, ...payload }) => requestPrnDose(payload, { signal }),
    onSettled: async () => {
      await Promise.allSettled([nursingKeys.prnOrdersAll(), nursingKeys.marGridAll(), nursingKeys.medicationAdministrationsAll(), nursingKeys.medicationAdministrationHistoryAll(), nursingKeys.pendingDispensingAll(), nursingKeys.patientMarAll(), nursingKeys.medicationsDueNow(), nursingKeys.patientMonitoringAll()].map((queryKey) => client.invalidateQueries({ queryKey })));
    },
  });
}
