import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { careAreasApi } from '@/features/care-areas/api';
import { canReadAppointments } from '@/features/appointments/access';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { ROLES } from '@/shared/constants/roles';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { createKeyFactory } from '@/shared/lib/queryKeys';

const baseKeys = createKeyFactory('care-areas');

export const careAreaKeys = {
  ...baseKeys,
  myWork: (scope) => [...baseKeys.all, 'my-work', scope],
  singleClinic: (scope) => [...baseKeys.all, 'single-clinic', scope],
};

function stableStringList(value) {
  return Array.isArray(value)
    ? value.map((item) => String(item)).sort()
    : [];
}

export function buildMyWorkScope(user, facilityCode) {
  const accessContext = user?.accessContext || user?.access_context || {};
  const profile = accessContext.active_profile_code
    || accessContext.deployment_profile
    || (typeof accessContext.active_profile === 'string' ? accessContext.active_profile : null)
    || (typeof accessContext.profile === 'string' ? accessContext.profile : null);

  return {
    facility: facilityCode || 'unknown',
    user: user?.id || 'anonymous',
    role: user?.role || 'unknown',
    staff: user?.staffId || null,
    practitioner: user?.practitionerId || null,
    profile: profile || null,
    sessionVersion: accessContext.session_version ?? user?.sessionVersion ?? null,
    permissionVersion: accessContext.permission_version ?? user?.permissionVersion ?? null,
    features: stableStringList(accessContext.features || user?.features),
    permissions: stableStringList(accessContext.permissions || user?.permissions || user?.adminAccess?.capabilities),
    patientVisibility: stableStringList(accessContext.patient_visibility || user?.patientVisibility),
  };
}

export function useCareAreaMyWork(options = {}) {
  const { user, facilityCode } = useAuth();
  const scope = buildMyWorkScope(user, facilityCode);

  return useQuery({
    queryKey: careAreaKeys.myWork(scope),
    queryFn: ({ signal }) => careAreasApi.getMyWork({ signal }),
    staleTime: 30 * 1000,
    ...options,
    enabled: (options.enabled ?? true) && Boolean(facilityCode) && Boolean(user?.id),
  });
}

export function useSingleClinic(enabled) {
  const { user, facilityCode, isAuthenticated, sessionReady } = useAuth();
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const allowed = enabled && isRustV2ApiMode() && isAuthenticated !== false && sessionReady !== false
    && Boolean(facilityCode && user?.id && user.accessContext?.facility_id && user.accessContext?.active_profile)
    && user.role !== ROLES.INPATIENT_DOCTOR && canReadAppointments(user);
  const query = useQuery({
    queryKey: careAreaKeys.singleClinic(requestAuthorizationScope(user, transport)),
    queryFn: ({ signal }) => careAreasApi.singleActiveClinic({ signal }),
    enabled: allowed,
    staleTime: 30_000,
    retry: false,
    placeholderData: undefined,
  });
  return allowed && query.isSuccess && !query.isFetching && !query.isPlaceholderData ? query.data : null;
}

export function useOutpatientIntake() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload) => careAreasApi.startOutpatientIntake(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: baseKeys.all });
    },
  });
}

export function useInpatientIntake() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload) => careAreasApi.startInpatientIntake(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: baseKeys.all });
    },
  });
}

export function useEmergencyIntake() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload) => careAreasApi.startEmergencyIntake(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: baseKeys.all });
    },
  });
}
