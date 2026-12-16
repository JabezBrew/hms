import { pendingListSearch, useListPageRead } from '@/shared/hooks/useListPageRead';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useReducer, useRef, useState } from 'react';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { wardBoardApi } from '@/features/ward-board/api';
import { useRustRealtime } from '@/hooks/websocket/useRustRealtime';
import { useAuth } from '@/lib/auth';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { WardBoardWebSocket } from '@/lib/websocket';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { authorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import {
  applyWardDelta, reconcileWardDrawers, refreshWard, supportsQueuePatch, wardSnapshotInterval, withAdmissionKeys,
} from './wardRealtime';

const baseKeys = createKeyFactory('ward-board');

function sanitizeBoardFiltersForKey(filters = {}) {
  const patientFilter = filters.patient_id ?? filters.patient;
  return {
    ...filters,
    search: filters.search ? hashQueryValue(String(filters.search).trim()) : '',
    patient: patientFilter ? hashQueryValue(patientFilter) : '',
    patient_id: undefined,
  };
}

export const wardBoardKeys = {
  ...baseKeys,
  context: (scope) => [...baseKeys.all, 'context', ...(scope ? [scope] : [])],
  board: (filters, scope) => [...baseKeys.lists(), { filters: sanitizeBoardFiltersForKey(filters), ...(scope ? { scope } : {}) }],
  patients: () => [...baseKeys.all, 'patients'],
  patientScoped: (patientId, admissionId, scope) => [...baseKeys.all, 'patients', scope, hashQueryValue(JSON.stringify([patientId, admissionId]))],
  patient: (patientId) => [...baseKeys.all, 'patients', hashQueryValue(patientId)],
};

const legacyBoardLists = {
  queryKey: wardBoardKeys.lists(),
  predicate: ({ queryKey }) => !queryKey.at(-1)?.scope,
};

const BOARD_REFRESH_INTERVAL = 30_000;

const WARD_BOARD_ROLES = new Set([
  'admin',
  'doctor',
  'physician',
  'practitioner',
  'inpatient_doctor',
  'nurse',
  'head_nurse',
  'nurse_practitioner',
]);

function normalizeFacilityCode(value) {
  return value ? String(value).trim().toUpperCase() : null;
}

function normalizeWardScope(value) {
  if (!value || value === 'all') {
    return 'all';
  }
  return String(value).trim();
}

const TERMINAL_TASK_STATUSES = new Set(['completed', 'cancelled', 'done', 'closed']);
const TASK_EVENT_TYPES = new Set([
  'ward_board.task_state_changed',
  'ward_board.task_updated',
  'nursing.task_state_changed',
]);
const QUEUE_EVENT_TYPES = new Set([
  'ward_board.queue_status_updated',
  'ward_board.projection_freshness',
]);
const SAFE_TASK_FIELDS = new Set([
  'status',
  'state',
  'updated_at',
  'completed_at',
  'acknowledged_at',
  'cancelled_at',
  'escalated_at',
]);
const SAFE_QUEUE_FIELDS = new Set([
  'total_patients',
  'patients',
  'open_tasks',
  'tasks_open',
  'overdue',
  'overdue_tasks',
  'critical',
  'urgent',
  'critical_safety',
  'safety',
  'due_medications',
  'medications_due',
  'pending_results',
  'results_pending',
  'critical_results',
  'pending_lab_orders',
  'discharge_blockers',
  'discharge_ready',
  'attention',
  'needs_attention',
  'due_work',
  'reviews',
  'my_work',
  'assigned_to_me',
  'last_updated',
  'generated_at',
  'queue_status',
]);

const initialConnectionState = {
  isConnected: false,
  connectionError: null,
};

function connectionReducer(state, action) {
  switch (action.type) {
    case 'opened':
      return { isConnected: true, connectionError: null };
    case 'closed':
      return { ...state, isConnected: false };
    case 'errored':
      return { ...state, connectionError: action.error };
    case 'failed':
      return { ...state, connectionError: new Error('WebSocket reconnection attempts exhausted') };
    default:
      return state;
  }
}

function normalizeId(value) {
  return value == null ? null : String(value);
}

function normalizeRealtimeDelta(event = {}) {
  if (event?.payload?.event_type) {
    return event.payload;
  }
  return event;
}

function getPatchSource(delta = {}) {
  return delta.patch && typeof delta.patch === 'object' ? delta.patch : delta;
}

function pickSafePatch(source, allowedFields) {
  return Object.fromEntries(
    Object.entries(source || {}).filter(([field]) => allowedFields.has(field))
  );
}

function getTaskStatusPatch(delta = {}) {
  const patch = getPatchSource(delta);
  return patch.status ?? patch.state ?? delta.status ?? delta.state ?? null;
}

function isTerminalStatus(status) {
  return TERMINAL_TASK_STATUSES.has(String(status || '').toLowerCase());
}

function getTaskId(task = {}) {
  return normalizeId(task.id ?? task.task_id ?? task.uuid);
}

function getPatientId(patient = {}) {
  return normalizeId(patient.patient_id ?? patient.id ?? patient.patient?.id ?? patient.patient_uuid);
}

function patchTaskArray(tasks, delta) {
  const taskId = normalizeId(delta.entity_id ?? delta.task_id ?? delta.id);
  const status = getTaskStatusPatch(delta);
  if (!taskId || !status || !Array.isArray(tasks)) {
    return { nextTasks: tasks, touched: false, wasOpen: false, isOpen: false };
  }

  let touched = false;
  let wasOpen = false;
  let isOpen = false;
  const patch = pickSafePatch(getPatchSource(delta), SAFE_TASK_FIELDS);
  const nextTasks = tasks.map((task) => {
    if (getTaskId(task) !== taskId) {
      return task;
    }
    touched = true;
    wasOpen = !isTerminalStatus(task.status ?? task.state);
    isOpen = !isTerminalStatus(status);
    return {
      ...task,
      ...patch,
      id: task.id ?? taskId,
      task_id: task.task_id ?? taskId,
      status,
      state: patch.state ?? status,
      updated_at: delta.occurred_at ?? patch.updated_at ?? task.updated_at,
      ...(isTerminalStatus(status) && !task.completed_at
        ? { completed_at: delta.occurred_at ?? patch.completed_at ?? new Date().toISOString() }
        : {}),
    };
  });

  return { nextTasks, touched, wasOpen, isOpen };
}

function adjustOpenTaskCounts(patient, wasOpen, isOpen) {
  if (wasOpen === isOpen) {
    return patient;
  }
  const delta = isOpen ? 1 : -1;
  const next = { ...patient };
  ['open_task_count', 'open_tasks_count', 'nursing_task_count'].forEach((field) => {
    if (typeof next[field] === 'number') {
      next[field] = Math.max(0, next[field] + delta);
    }
  });
  return next;
}

function patchPatientTasks(patient, delta, options = {}) {
  if (!patient || typeof patient !== 'object') {
    return patient;
  }

  const taskFields = ['tasks', 'open_tasks', 'clinical_tasks'];
  for (const field of taskFields) {
    const { nextTasks, touched, wasOpen, isOpen } = patchTaskArray(patient[field], delta);
    if (touched) {
      return adjustOpenTaskCounts({ ...patient, [field]: nextTasks }, wasOpen, isOpen);
    }
  }

  const localPatientId = normalizeId(options.patientId);
  const status = getTaskStatusPatch(delta);
  if (localPatientId && getPatientId(patient) === localPatientId && isTerminalStatus(status)) {
    return adjustOpenTaskCounts(patient, true, false);
  }

  return patient;
}

function patchPatientsCollection(collection, delta, options = {}) {
  if (!Array.isArray(collection)) {
    return { collection, touched: false };
  }
  let touched = false;
  const next = collection.map((patient) => {
    const updated = patchPatientTasks(patient, delta, options);
    if (updated !== patient) {
      touched = true;
    }
    return updated;
  });
  return { collection: touched ? next : collection, touched };
}

function patchWardBoardData(data, delta, options = {}) {
  if (Array.isArray(data)) {
    const { collection, touched } = patchPatientsCollection(data, delta, options);
    return touched ? collection : data;
  }
  if (!data || typeof data !== 'object') {
    return data;
  }

  if (Array.isArray(data.results)) {
    const { collection, touched } = patchPatientsCollection(data.results, delta, options);
    return touched ? { ...data, results: collection } : data;
  }
  if (Array.isArray(data.patients)) {
    const { collection, touched } = patchPatientsCollection(data.patients, delta, options);
    return touched ? { ...data, patients: collection } : data;
  }

  const patched = patchPatientTasks(data, delta, options);
  return patched;
}

function patchWardBoardQueueData(data, delta) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return data;
  }
  const safePatch = pickSafePatch(getPatchSource(delta), SAFE_QUEUE_FIELDS);
  if (Object.keys(safePatch).length === 0 && !delta.occurred_at) {
    return data;
  }

  return {
    ...data,
    summary: {
      ...(data.summary || {}),
      ...safePatch,
      last_updated: safePatch.last_updated ?? safePatch.generated_at ?? delta.occurred_at ?? data.summary?.last_updated,
    },
    last_updated: safePatch.last_updated ?? safePatch.generated_at ?? delta.occurred_at ?? data.last_updated,
  };
}

export function patchWardBoardTaskDelta(queryClient, event, options = {}) {
  const delta = normalizeRealtimeDelta(event);
  if (!TASK_EVENT_TYPES.has(delta.event_type)) {
    return false;
  }

  let patched = false;
  queryClient.setQueriesData(legacyBoardLists, (current) => {
    const next = patchWardBoardData(current, delta, options);
    if (next !== current) {
      patched = true;
    }
    return next;
  });

  if (options.patientId) {
    queryClient.setQueryData(wardBoardKeys.patient(options.patientId), (current) => {
      const next = patchWardBoardData(current, delta, options);
      if (next !== current) {
        patched = true;
      }
      return next;
    });
  }

  return patched;
}

export function patchWardBoardQueueStatus(queryClient, event) {
  const delta = normalizeRealtimeDelta(event);
  if (!QUEUE_EVENT_TYPES.has(delta.event_type)) {
    return false;
  }

  let patched = false;
  queryClient.setQueriesData(legacyBoardLists, (current) => {
    const next = patchWardBoardQueueData(current, delta);
    if (next !== current) {
      patched = true;
    }
    return next;
  });
  return patched;
}

function patchWardBoardRealtimeDelta(queryClient, event) {
  return patchWardBoardTaskDelta(queryClient, event) || patchWardBoardQueueStatus(queryClient, event);
}

function buildTaskDeltaFromAction(data, variables, fallbackStatus = null) {
  const status = data?.status ?? data?.state ?? fallbackStatus;
  return {
    event_type: 'ward_board.task_state_changed',
    entity_type: 'ward_board_task',
    entity_id: variables?.taskId,
    version: Date.now(),
    changed_fields: ['status'],
    occurred_at: data?.updated_at ?? data?.completed_at ?? new Date().toISOString(),
    patch: {
      ...(data && typeof data === 'object' ? data : {}),
      ...(status ? { status } : {}),
    },
  };
}

function useWardSelection(filters) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const detailScope = authorizationScope(user, getV2ClientScopeKey());
  return {
    user,
    boardKey: wardBoardKeys.board(filters, isRustV2ApiMode() ? scope : null),
    detailKey: (row) => wardBoardKeys.patientScoped(row.patient_id, row.admission_id, detailScope),
    facility: user?.accessContext?.facility_id,
    ward: filters.scope === 'all' ? undefined : filters.ward_id ?? filters.ward,
    filters,
  };
}

export function useWardBoard(filters = {}, { searchPending, ...options } = {}) {
  const queryClient = useQueryClient();
  const rust = isRustV2ApiMode();
  const { user, boardKey: queryKey, detailKey } = useWardSelection(filters);
  const readOptions = useListPageRead({
    user,
    enabled: rust && options.enabled !== false && !Object.hasOwn(options, 'placeholderData'),
    selection: [filters.ward, filters.ward_id, filters.scope, filters.patient, filters.patient_id, filters.search],
    read: async ({ signal }) => {
      const board = await wardBoardApi.getBoard(filters, { signal });
      if (!rust) return board;
      const page = supportsQueuePatch(filters) ? await withAdmissionKeys(board) : board;
      signal?.throwIfAborted?.();
      reconcileWardDrawers(queryClient, queryKey, detailKey, page);
      return page;
    },
  });
  // Keep active monitoring views (attention, results, due work) on their
  // existing cadence. Only routine board polling can slow down.
  const routine = !filters.monitoring_filter && (!filters.sort || filters.sort === 'admitted')
    && (!filters.view || filters.view === 'by-patient');
  const routineInterval = useFallbackPollInterval(BOARD_REFRESH_INTERVAL);
  return useQuery({
    queryKey,
    ...readOptions,
    staleTime: 15 * 1000,
    // Realtime covers placement and task summaries. The rest of the board
    // still needs a periodic authorized read.
    refetchInterval: rust ? wardSnapshotInterval(routine ? routineInterval : BOARD_REFRESH_INTERVAL) : false,
    ...(rust ? { retry: false } : { placeholderData: keepPreviousData }),
    ...options,
    ...pendingListSearch(queryKey, searchPending),
  });
}

export function useWardBoardContext(options = {}) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  return useQuery({
    queryKey: wardBoardKeys.context(isRustV2ApiMode() ? scope : null),
    queryFn: ({ signal }) => wardBoardApi.getBoardContext({ signal }),
    staleTime: 60 * 1000,
    ...options,
  });
}

export function useWardBoardPatient(patientId, options = {}) {
  const { user } = useAuth();
  const { admissionId, ...queryOptions } = options;
  return useQuery({
    queryKey: isRustV2ApiMode() ? wardBoardKeys.patientScoped(patientId, admissionId, authorizationScope(user, getV2ClientScopeKey())) : wardBoardKeys.patient(patientId),
    queryFn: ({ signal }) => wardBoardApi.getPatient(patientId, { signal, admissionId }),
    enabled: Boolean(patientId),
    staleTime: 15 * 1000,
    ...queryOptions,
  });
}

export function useWardBoardTaskAction() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ taskId, action, payload, patientId, admissionId }) =>
      wardBoardApi.runTaskAction({ taskId, action, payload, patientId, admissionId }),
    onMutate: async (variables) => {
      if (isRustV2ApiMode() || variables?.action !== 'complete') {
        return null;
      }
      await queryClient.cancelQueries(legacyBoardLists);
      const previousBoardQueries = queryClient.getQueriesData(legacyBoardLists);
      const previousPatient = variables.patientId
        ? queryClient.getQueryData(wardBoardKeys.patient(variables.patientId))
        : undefined;
      patchWardBoardTaskDelta(
        queryClient,
        buildTaskDeltaFromAction(null, variables, 'completed'),
        { patientId: variables.patientId },
      );
      return {
        previousBoardQueries,
        previousPatient,
        patientId: variables.patientId,
      };
    },
    onError: (_error, _variables, context) => {
      context?.previousBoardQueries?.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });
      if (context?.patientId) {
        queryClient.setQueryData(wardBoardKeys.patient(context.patientId), context.previousPatient);
      }
    },
    onSettled: () => {
      if (isRustV2ApiMode()) queryClient.invalidateQueries({ queryKey: wardBoardKeys.all });
    },
    onSuccess: (_data, variables) => {
      if (isRustV2ApiMode()) return;
      const patched = patchWardBoardTaskDelta(
        queryClient,
        buildTaskDeltaFromAction(_data, variables, variables?.action === 'complete' ? 'completed' : null),
        { patientId: variables?.patientId },
      );
      if (!patched) {
        queryClient.invalidateQueries(legacyBoardLists);
        if (variables?.patientId) {
          queryClient.invalidateQueries({
            queryKey: wardBoardKeys.patient(variables.patientId),
          });
        }
      }
    },
  });
}

function useRustWardBoardLiveUpdates(filters, enabled) {
  const queryClient = useQueryClient();
  const selection = useWardSelection(filters);
  return useRustRealtime('ward_board', enabled && Boolean(selection.ward),
    () => refreshWard(queryClient, selection), selection.ward,
    (delta) => applyWardDelta(queryClient, selection, delta));
}

function useLegacyWardBoardLiveUpdates(wardScope, enabled) {
  const queryClient = useQueryClient();
  const { isAuthenticated, user, facilityCode, getAccessToken, refreshAccessToken } = useAuth();

  const wsRef = useRef(null);
  const [wsToken, setWsToken] = useState(null);
  const [connectionState, dispatchConnectionState] = useReducer(
    connectionReducer,
    initialConnectionState,
  );

  const normalizedWardScope = normalizeWardScope(wardScope);
  const userRole = String(user?.role || user?.user_type || '').toLowerCase();
  const shouldAttemptConnect = (
    enabled
    && isAuthenticated
    && WARD_BOARD_ROLES.has(userRole)
    && Boolean(facilityCode)
  );
  const currentAccessToken = shouldAttemptConnect ? getAccessToken?.() : null;
  const activeToken = currentAccessToken || (shouldAttemptConnect ? wsToken : null);
  const shouldConnect = Boolean(shouldAttemptConnect && activeToken);

  useEffect(() => {
    let isMounted = true;

    if (!shouldAttemptConnect || currentAccessToken) {
      return () => {
        isMounted = false;
      };
    }

    (async () => {
      try {
        const refreshed = await refreshAccessToken?.();
        if (isMounted) {
          setWsToken(refreshed || null);
        }
      } catch {
        if (isMounted) {
          setWsToken(null);
        }
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [shouldAttemptConnect, currentAccessToken, refreshAccessToken]);

  useEffect(() => {
    if (!shouldConnect || !activeToken) {
      return undefined;
    }

    let isActive = true;
    const ws = new WardBoardWebSocket(activeToken, { wardScope: normalizedWardScope });
    wsRef.current = ws;

    const handleConnectionOpen = () => {
      dispatchConnectionState({ type: 'opened' });
    };

    const handleConnectionClose = ({ code }) => {
      dispatchConnectionState({ type: 'closed' });
      if ((code === 4001 || code === 4003) && refreshAccessToken) {
        refreshAccessToken()
          .then((freshToken) => {
            if (isActive && freshToken) {
              setWsToken(freshToken);
            }
          })
          .catch(() => {});
      }
    };

    const handleConnectionError = ({ error }) => {
      dispatchConnectionState({
        type: 'errored',
        error: error || new Error('WebSocket connection failed'),
      });
    };

    const handleConnectionFailed = () => {
      dispatchConnectionState({ type: 'failed' });
    };

    const handleWardBoardEvent = (event = {}) => {
      const { facility_code, ward_scope } = event;
      const eventFacility = normalizeFacilityCode(facility_code);
      const currentFacility = normalizeFacilityCode(facilityCode);
      if (eventFacility && currentFacility && eventFacility !== currentFacility) {
        return;
      }

      const eventWardScope = normalizeWardScope(ward_scope);
      if (
        normalizedWardScope !== 'all'
        && eventWardScope !== 'all'
        && eventWardScope !== normalizedWardScope
      ) {
        return;
      }

      if (patchWardBoardRealtimeDelta(queryClient, event)) {
        return;
      }
      queryClient.invalidateQueries(legacyBoardLists);
    };

    ws.on('connection.open', handleConnectionOpen);
    ws.on('connection.close', handleConnectionClose);
    ws.on('connection.error', handleConnectionError);
    ws.on('connection.failed', handleConnectionFailed);
    ws.on('ward_board.invalidate', handleWardBoardEvent);
    ws.on('ward_board.task_state_changed', handleWardBoardEvent);
    ws.on('ward_board.task_updated', handleWardBoardEvent);
    ws.on('ward_board.queue_status_updated', handleWardBoardEvent);
    ws.on('ward_board.projection_freshness', handleWardBoardEvent);

    ws.connect();

    return () => {
      isActive = false;
      ws.off('connection.open', handleConnectionOpen);
      ws.off('connection.close', handleConnectionClose);
      ws.off('connection.error', handleConnectionError);
      ws.off('connection.failed', handleConnectionFailed);
      ws.off('ward_board.invalidate', handleWardBoardEvent);
      ws.off('ward_board.task_state_changed', handleWardBoardEvent);
      ws.off('ward_board.task_updated', handleWardBoardEvent);
      ws.off('ward_board.queue_status_updated', handleWardBoardEvent);
      ws.off('ward_board.projection_freshness', handleWardBoardEvent);
      ws.disconnect();
      wsRef.current = null;
    };
  }, [
    shouldConnect,
    activeToken,
    facilityCode,
    normalizedWardScope,
    queryClient,
    refreshAccessToken,
  ]);

  return {
    isConnected: shouldConnect && connectionState.isConnected,
    connectionError: connectionState.connectionError,
  };
}

export function useWardBoardLiveUpdates({ enabled = true, filters = {}, wardScope = 'all' } = {}) {
  const rust = isRustV2ApiMode();
  const rustConnected = useRustWardBoardLiveUpdates(filters, rust && enabled);
  const legacyState = useLegacyWardBoardLiveUpdates(wardScope, !rust && enabled);
  return rust ? { isConnected: rustConnected, connectionError: null } : legacyState;
}
