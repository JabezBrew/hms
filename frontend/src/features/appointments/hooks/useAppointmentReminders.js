import { useEffect, useReducer } from 'react';
import { useQuery } from '@tanstack/react-query';
import { clinicalResumeOptions, retryPreviewRead, useClinicalPollInterval } from '@/shared/hooks/useClinicalPollInterval';
import { fetchAppointmentReminders } from '../api/upcoming';
import { appointmentKeys } from './useAppointmentQueries';

export function useAppointmentReminders({ user, scope, enabled }) {
  const interval = useClinicalPollInterval(enabled ? 30_000 : false);
  const query = useQuery({
    queryKey: [...appointmentKeys.upcoming(), scope],
    queryFn: ({ signal }) => fetchAppointmentReminders({ user, signal }),
    enabled,
    staleTime: 30_000,
    refetchInterval: interval,
    retry: retryPreviewRead,
    ...clinicalResumeOptions,
  });
  const { data, dataUpdatedAt, isError, refetch } = query;
  const [, tick] = useReducer(value => value + 1, 0);
  // Measure elapsed time since this snapshot, even on a workstation with a
  // misconfigured clock. Never keep an expired row while its replacement loads.
  const snapshot = enabled && !isError ? data : null;
  const asOf = Date.parse(snapshot?.asOf);
  const expiresAt = item => dataUpdatedAt + Date.parse(item.startDateTime) - asOf;
  const now = Date.now();
  const rows = snapshot?.appointments.filter(item => expiresAt(item) > now) ?? [];
  const total = snapshot ? snapshot.total - (snapshot.appointments.length - rows.length) : 0;
  const next = rows.length ? expiresAt(rows[0]) : null;

  useEffect(() => {
    if (!next) return;
    const timer = setTimeout(() => {
      tick();
      void refetch({ cancelRefetch: false });
    }, Math.min(2_147_483_647, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [next, refetch]);

  return { rows, total, loading: enabled && query.isLoading, error: enabled && query.error };
}
