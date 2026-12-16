import { useSyncExternalStore } from 'react';
import { adaptPollingInterval, getNetworkProfile, subscribeNetworkProfile } from '@/shared/lib/networkProfile';

const serverProfile = () => 'fast';

export function useNetworkProfile() {
  return useSyncExternalStore(subscribeNetworkProfile, getNetworkProfile, serverProfile);
}

export function useFallbackPollInterval(ms) {
  return adaptPollingInterval(ms, useNetworkProfile());
}
