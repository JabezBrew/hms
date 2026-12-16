import WifiOff from 'lucide-react/dist/esm/icons/wifi-off.js';
import Wifi from 'lucide-react/dist/esm/icons/wifi.js';
import { useEffect } from 'react';

import { useOnlineStatusWithReconnect } from '@/hooks/useOnlineStatus';
import { useNetworkProfile } from '@/shared/hooks/useNetworkProfile';

const labels = {
  constrained: 'Limited connection',
  poor: 'Slow connection',
  offline: 'Offline',
};

// This describes link quality only. The network access notice owns read/write restrictions.
export function OfflineIndicator() {
  const profile = useNetworkProfile();
  const { showReconnected, clearReconnected } = useOnlineStatusWithReconnect();
  useEffect(() => {
    if (!showReconnected) return;
    const timer = setTimeout(clearReconnected, 3000);
    return () => clearTimeout(timer);
  }, [showReconnected, clearReconnected]);

  const recovered = profile === 'fast' && showReconnected;
  const message = recovered ? 'Back online' : labels[profile];
  const Icon = profile === 'offline' ? WifiOff : Wifi;

  return (
    <span role="status" aria-atomic="true" title={message} className={message ? 'inline-flex shrink-0' : 'sr-only'}>
      {message && (
        <>
          <Icon
            aria-hidden="true"
            className={`size-5 rounded-full p-0.5 @min-[4rem]:size-6 @xs:hidden ${recovered
              ? 'bg-[var(--chronicle-emerald-bg)] text-[color:var(--chronicle-emerald-foreground)]'
              : 'bg-[var(--chronicle-amber-bg)] text-[color:var(--chronicle-amber-foreground)]'}`}
          />
          <span className="sr-only @xs:not-sr-only">
            <span className={recovered ? 'badge-chronicle-emerald' : 'badge-chronicle-amber'}>{message}</span>
          </span>
        </>
      )}
    </span>
  );
}
