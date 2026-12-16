import { useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { isHospitalEdge } from '@/lib/hospital-edge';

const edge = isHospitalEdge();

/**
 * Shared online status store using a singleton pattern.
 * This ensures only one set of event listeners exists across all components.
 */
const ONLINE_SERVER_SNAPSHOT = { isOnline: true, reconnectVersion: 0 };

const onlineStatusStore = {
  listeners: new Set(),
  snapshot: {
    isOnline: edge ? onlineManager.isOnline() : globalThis.navigator?.onLine !== false,
    reconnectVersion: 0,
  },
  wasOffline: false,

  subscribe(callback) {
    if (edge && !this.listeners.size) {
      this.stop = onlineManager.subscribe((online) => this.setOnlineStatus(online));
      this.setOnlineStatus(onlineManager.isOnline());
    }
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
      if (!this.listeners.size) this.stop?.();
    };
  },

  getSnapshot() {
    return this.snapshot;
  },

  getServerSnapshot() {
    return ONLINE_SERVER_SNAPSHOT; // Assume online during SSR
  },

  setOnlineStatus(isOnline) {
    if (this.snapshot.isOnline === isOnline) {
      return;
    }

    const wasOfflineBeforeUpdate = this.wasOffline || !this.snapshot.isOnline;
    this.wasOffline = !isOnline;
    this.snapshot = {
      isOnline,
      reconnectVersion: isOnline && wasOfflineBeforeUpdate
        ? this.snapshot.reconnectVersion + 1
        : this.snapshot.reconnectVersion,
    };
    this.notify();
  },

  notify() {
    this.listeners.forEach((callback) => callback());
  },
};

// Set up global event listeners once
if (!edge && typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    onlineStatusStore.setOnlineStatus(true);
  });

  window.addEventListener('offline', () => {
    onlineStatusStore.setOnlineStatus(false);
  });
}

const subscribe = (callback) => onlineStatusStore.subscribe(callback);

/**
 * useOnlineStatusWithReconnect - Hook that tracks online status and reconnection events
 *
 * Tracks the shared online snapshot and when the connection is restored,
 * which is useful for showing "back online" notifications.
 *
 * @returns {Object} - { isOnline, wasOffline, showReconnected, clearReconnected }
 *
 * @example
 * function OfflineIndicator() {
 *   const { isOnline, showReconnected, clearReconnected } = useOnlineStatusWithReconnect();
 *
 *   useEffect(() => {
 *     if (showReconnected) {
 *       const timer = setTimeout(clearReconnected, 3000);
 *       return () => clearTimeout(timer);
 *     }
 *   }, [showReconnected, clearReconnected]);
 *
 *   if (showReconnected) return <div>Back online!</div>;
 *   if (!isOnline) return <div>You're offline</div>;
 *   return null;
 * }
 */
export function useOnlineStatusWithReconnect() {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => onlineStatusStore.getSnapshot(),
    () => onlineStatusStore.getServerSnapshot()
  );
  const [clearedReconnectVersion, setClearedReconnectVersion] = useState(
    () => snapshot.reconnectVersion
  );

  const hasUnclearedReconnect = snapshot.reconnectVersion > clearedReconnectVersion;
  const wasOffline = !snapshot.isOnline || hasUnclearedReconnect;
  const showReconnected = snapshot.isOnline && hasUnclearedReconnect;

  const clearReconnected = () => {
    setClearedReconnectVersion(snapshot.reconnectVersion);
  };

  return {
    isOnline: snapshot.isOnline,
    wasOffline,
    showReconnected,
    clearReconnected,
  };
}
