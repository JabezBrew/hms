import { startTransition, useEffect, useState } from 'react';
import { useNetworkProfile } from './useNetworkProfile';

// Reserve the first paint for numbers and actions. A later slowdown must not
// take a chart away or reset an interaction that is already in progress.
export function useDashboardChartState() {
  const profile = useNetworkProfile();
  const [ready, setReady] = useState(profile === 'fast');
  const offline = profile === 'offline';
  const delay = profile === 'fast' ? 0 : 600;

  useEffect(() => {
    if (ready || offline) return undefined;
    const timer = window.setTimeout(() => startTransition(() => setReady(true)), delay);
    return () => window.clearTimeout(timer);
  }, [delay, offline, ready]);

  if (ready) return 'ready';
  return offline ? 'offline' : 'deferred';
}
