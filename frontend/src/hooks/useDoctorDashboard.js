import { useQuery } from '@tanstack/react-query';
import { dashboardsApi } from '@/features/dashboards/api';
import { useAuth } from '@/lib/auth';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { dashboardSnapshotInterval } from '@/features/dashboards/hooks/realtimePatchesLiveUpdates';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import { useDoctorDashboardLiveUpdates } from '@/features/dashboards/hooks/useDoctorDashboardLiveUpdates';
import { keyWith } from '@/shared/lib/queryKeys';

export const doctorDashboardKeys = {
  dashboard: (scope) => scope ? keyWith('doctor-dashboard', scope) : keyWith('doctor-dashboard'),
  clinicSchedule: (date, practitionerId) => keyWith('clinic-schedule', date, practitionerId),
};

/**
 * Hook for fetching doctor dashboard data
 * Returns today's clinic schedule with current/upcoming/completed appointments
 */
export function useDoctorDashboard(options = {}) {
  const { facilityCode, user } = useAuth();
  const scope = useAuthScope(user);
  const { refetchInterval = 30000, ...queryOptions } = options;
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: doctorDashboardKeys.dashboard(isRustV2ApiMode() ? scope : null),
    queryFn: ({ signal }) => dashboardsApi.getMyWorkDashboard({ signal }),
    refetchInterval: dashboardSnapshotInterval(refetchInterval),
    enabled: Boolean(facilityCode) && (queryOptions.enabled ?? true),
    ...queryOptions,
  });

  return {
    data: data || {
      current_patient: null,
      upcoming: [],
      completed: [],
    },
    loading: isLoading,
    error,
    refetch,
    isFetching,
  };
}

/**
 * Hook for fetching detailed clinic schedule
 */
export function useClinicSchedule(date, practitionerId, options = {}) {
  const { facilityCode } = useAuth();
  const { isConnected: isLiveConnected } = useDoctorDashboardLiveUpdates({
    enabled: (options.enabled ?? true) && Boolean(facilityCode),
    stream: 'clinic',
    practitionerId: practitionerId || null,
    targetDate: date || null,
  });
  const hasCustomRefetchInterval = Object.prototype.hasOwnProperty.call(options, 'refetchInterval');
  const { refetchInterval = 30_000, ...queryOptions } = options;
  const fallbackInterval = useFallbackPollInterval(isLiveConnected ? false : refetchInterval);
  return useQuery({
    queryKey: doctorDashboardKeys.clinicSchedule(date, practitionerId),
    queryFn: ({ signal }) => {
      return dashboardsApi.getClinicSchedule({
        ...(date ? { date } : {}),
        ...(practitionerId ? { practitioner_id: practitionerId } : {}),
        signal,
      });
    },
    refetchInterval: hasCustomRefetchInterval ? refetchInterval : fallbackInterval,
    enabled: Boolean(facilityCode) && (!!date || !!practitionerId) && (queryOptions.enabled ?? true),
    ...queryOptions,
  });
}
