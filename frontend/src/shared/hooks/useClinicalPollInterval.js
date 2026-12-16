import { focusManager, onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { getNetworkProfile, subscribeNetworkProfile } from '@/shared/lib/networkProfile';

const MAX_CLINICAL_INTERVAL = 30_000;

function canPoll() {
  return focusManager.isFocused() && onlineManager.isOnline() && getNetworkProfile() !== 'offline';
}

function subscribe(notify) {
  const stopFocus = focusManager.subscribe(notify);
  const stopOnline = onlineManager.subscribe(notify);
  const stopNetwork = subscribeNetworkProfile(notify);
  return () => {
    stopFocus();
    stopOnline();
    stopNetwork();
  };
}

function denied(error) {
  return error?.status === 401 || error?.status === 403;
}

// Preserve the app's one retry for a transient preview GET.
export function retryPreviewRead(failureCount, error) {
  return failureCount < 1 && !denied(error) && error?.name !== 'AbortError';
}

export function canResumeClinicalRead(query) {
  return canPoll() && !denied(query.state.error);
}

// TanStack rechecks staleness and joins in-flight reads on these events.
// Reconnecting in a hidden tab must not initiate another background read.
export const clinicalResumeOptions = {
  refetchOnWindowFocus: canResumeClinicalRead,
  refetchOnReconnect: canResumeClinicalRead,
  refetchIntervalInBackground: false,
};

// A routine page can become urgent without a corresponding realtime event.
// Patches retain dataUpdatedAt, so neither a patch nor a link change can
// restart the full HTTP budget. Let a pending read finish before scheduling
// another one, and give errors a full interval instead of a tight retry.
export function useClinicalPollInterval(ms = MAX_CLINICAL_INTERVAL) {
  const active = useSyncExternalStore(subscribe, canPoll, () => false);
  if (!active || !Number.isFinite(ms) || ms <= 0) return false;
  const interval = Math.min(ms, MAX_CLINICAL_INTERVAL);
  return ({ state }) => {
    if (state.fetchStatus !== 'idle' || denied(state.error)) return false;
    if (state.status !== 'success') return interval;
    const age = Math.max(0, Date.now() - state.dataUpdatedAt);
    return Math.max(1, interval - age);
  };
}
