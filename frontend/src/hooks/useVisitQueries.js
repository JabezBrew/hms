/**
 * React Query hooks for outpatient visit lifecycle and triage queue management.
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useListPageRead } from '@/shared/hooks/useListPageRead';
import { visitsApi, triageApi } from '@/features/triage/api';
import { appointmentKeys } from '@/features/appointments/hooks/useAppointmentQueries';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { invalidateEncounterMutationQueries } from '@/features/encounters/hooks/useEncounterQueries';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { toast } from 'sonner';
import { createKeyFactory, keyWith } from '@/shared/lib/queryKeys';
import {
  dashboardKeys,
  invalidateOperationalDoctorDashboardQueries,
} from '@/hooks/useDashboardQueries';
import {
  invalidateQueryKeys,
  invalidateQueriesMatching,
} from '@/shared/lib/queryInvalidation';

// =============================================================================
// Query Keys
// =============================================================================

const visitKeyFactory = createKeyFactory('visits');
const triageKeyFactory = createKeyFactory('triage');

export const visitKeys = {
  all: visitKeyFactory.all,
  waitingRoom: (clinicId) => keyWith('visits', 'waiting-room', clinicId),
  detail: (encounterId) => visitKeyFactory.detail(encounterId),
};

export const triageKeys = {
  all: triageKeyFactory.all,
  list: (filters, scope) => [...triageKeyFactory.list(filters), scope],
  detail: (id, scope) => [...triageKeyFactory.detail(id), scope],
};

function getVisitMutationEncounterId(variables) {
  if (!variables) return null;

  if (typeof variables === 'string' || typeof variables === 'number') {
    return variables;
  }

  return variables.encounterId ?? variables.id ?? null;
}

export function invalidateVisitMutationQueries(queryClient, encounterId) {
  const tasks = [
    invalidateOperationalDoctorDashboardQueries(queryClient),
    invalidateEncounterMutationQueries(queryClient, { encounterId }),
    invalidateQueriesMatching(
      queryClient,
      ({ queryKey }) => Array.isArray(queryKey)
        && queryKey[0] === 'visits'
        && queryKey[1] === 'waiting-room',
    ),
  ];

  if (encounterId) {
    tasks.push(invalidateQueryKeys(queryClient, [visitKeys.detail(encounterId)]));
  }

  return Promise.all(tasks);
}

// =============================================================================
// Waiting Room Queries
// =============================================================================

/**
 * Get waiting room queue for a clinic with real-time polling
 * @param {string} clinicId - The clinic UUID
 * @param {Object} options - Query options
 */
export function useWaitingRoom(clinicId, options = {}) {
  const { facilityCode, user } = useAuth();
  const scope = useAuthScope(user);

  return useQuery({
    queryKey: [...visitKeys.waitingRoom(clinicId), scope],
    queryFn: ({ signal }) => visitsApi.waitingRoom(clinicId, { signal }),
    refetchInterval: 10000, // Poll every 10 seconds
    refetchIntervalInBackground: false,
    staleTime: 5000,
    ...options,
    enabled: (options.enabled ?? true) && Boolean(facilityCode) && Boolean(clinicId),
  });
}

/**
 * Get visit details for an encounter
 */
export function useVisit(encounterId, options = {}) {
  const { facilityCode } = useAuth();

  return useQuery({
    queryKey: visitKeys.detail(encounterId),
    queryFn: ({ signal }) => visitsApi.get(encounterId, { signal }),
    staleTime: 30000,
    ...options,
    enabled: (options.enabled ?? true) && Boolean(facilityCode) && Boolean(encounterId),
  });
}

// =============================================================================
// Visit Action Mutations
// =============================================================================

/**
 * Hook providing all visit state transition mutations
 */
export function useVisitActions() {
  const queryClient = useQueryClient();

  const invalidateVisitQueries = (variables) => {
    const encounterId = getVisitMutationEncounterId(variables);
    return invalidateVisitMutationQueries(queryClient, encounterId);
  };

  const addToWaiting = useMutation({
    mutationFn: (encounterId) => visitsApi.addToWaiting(encounterId),
    onSuccess: (data, variables) => {
      toast.success('Patient added to waiting room');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to add patient to waiting room');
    },
  });

  const callPatient = useMutation({
    mutationFn: (encounterId) => visitsApi.call(encounterId),
    onSuccess: (data, variables) => {
      toast.success('Patient called');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to call patient');
    },
  });

  const startConsultation = useMutation({
    mutationFn: (encounterId) => visitsApi.startConsultation(encounterId),
    onSuccess: (data, variables) => {
      toast.success('Consultation started');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to start consultation');
    },
  });

  const putOnHold = useMutation({
    mutationFn: (encounterId) => visitsApi.hold(encounterId),
    onSuccess: (data, variables) => {
      toast.success('Consultation on hold');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to put on hold');
    },
  });

  const endConsultation = useMutation({
    mutationFn: (encounterId) => visitsApi.endConsultation(encounterId),
    onSuccess: (data, variables) => {
      toast.success('Consultation ended');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to end consultation');
    },
  });

  const checkout = useMutation({
    mutationFn: ({ encounterId, force = false }) => visitsApi.checkout(encounterId, force),
    onSuccess: (data, variables) => {
      toast.success('Patient checked out');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to checkout patient');
    },
  });

  const markNoShow = useMutation({
    mutationFn: (encounterId) => visitsApi.noShow(encounterId),
    onSuccess: (data, variables) => {
      toast.success('Patient marked as no-show');
      queryClient.invalidateQueries({ queryKey: visitKeys.all });
      void invalidateVisitQueries(variables);
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to mark no-show');
    },
  });

  return {
    addToWaiting,
    callPatient,
    startConsultation,
    putOnHold,
    endConsultation,
    checkout,
    markNoShow,
  };
}

// =============================================================================
// Triage Queue Queries
// =============================================================================

/**
 * Get triage queue with real-time polling
 * @param {Object} filters - { status, priority }
 * @param {Object} options - Query options
 */
export function useTriageQueue(filters = {}, options = {}) {
  const { facilityCode, user } = useAuth();
  const scope = useAuthScope(user);

  const page = useListPageRead({
    user,
    enabled: Boolean(facilityCode) && (options.enabled ?? true) && Boolean(filters.page),
    selection: [facilityCode, filters.view, filters.status],
    read: ({ signal }) => triageApi.list({ ...filters, signal }),
  });
  return useQuery({
    queryKey: triageKeys.list(filters, scope),
    ...page,
    refetchInterval: 15000, // Poll every 15 seconds
    refetchIntervalInBackground: false,
    staleTime: 10000,
    ...options,
    enabled: (options.enabled ?? true) && Boolean(facilityCode),
  });
}

/**
 * Get single triage entry
 */
export function useTriageEntry(id, options = {}) {
  const { facilityCode, user } = useAuth();
  const scope = useAuthScope(user);

  return useQuery({
    queryKey: triageKeys.detail(id, scope),
    queryFn: ({ signal }) => triageApi.get(id, { signal }),
    staleTime: 30000,
    ...options,
    enabled: (options.enabled ?? true) && Boolean(facilityCode) && Boolean(id),
  });
}

// =============================================================================
// Triage Action Mutations
// =============================================================================

/**
 * Hook providing all triage workflow mutations
 */
export function useTriageActions() {
  const queryClient = useQueryClient();

  const invalidateTriageQueries = () => {
    queryClient.invalidateQueries({ queryKey: triageKeys.all });
    queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  };

  const addToQueue = useMutation({
    mutationFn: (data) => triageApi.create(data),
    onSuccess: () => {
      toast.success('Patient added to triage queue');
      invalidateTriageQueries();
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to add patient to queue');
    },
  });

  const triagePatient = useMutation({
    gcTime: 0,
    mutationFn: ({ id, priority, notes, expected, isCurrent }) => {
      if (isCurrent && !isCurrent()) throw new Error('Triage access changed.');
      return triageApi.triage(id, { priority, notes }, { expected });
    },
    onSuccess: (_, { isCurrent }) => {
      if (isCurrent && !isCurrent()) return;
      toast.success('Triage assessment saved');
      invalidateTriageQueries();
    },
    onError: (error, { isCurrent }) => {
      if (isCurrent && !isCurrent()) return;
      toast.error(error.message || 'Failed to save triage assessment');
    },
  });

  const assignToClinic = useMutation({
    mutationFn: ({ id, ...data }) => triageApi.assign(id, data),
    onSuccess: () => {
      toast.success(isRustV2ApiMode() ? 'Triage assignment saved' : 'Patient assigned to clinic');
      invalidateTriageQueries();
      if (!isRustV2ApiMode()) queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to assign patient');
    },
  });

  const cancelEntry = useMutation({
    mutationFn: (id) => triageApi.cancel(id),
    onSuccess: () => {
      toast.success('Triage entry cancelled');
      invalidateTriageQueries();
    },
    onError: (error) => {
      toast.error(error.message || 'Failed to cancel entry');
    },
  });

  return {
    addToQueue,
    triagePatient,
    assignToClinic,
    cancelEntry,
  };
}
