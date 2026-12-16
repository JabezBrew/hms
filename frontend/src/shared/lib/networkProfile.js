import { onlineManager } from '@tanstack/react-query';
import { isHospitalEdge } from '@/lib/hospital-edge';

// Performance advice only. The network access guard remains authoritative.
// The sole measurement retained in RAM is one moving average across all routes.
const subscribers = new Set();
let averageMs;
let published;
let connection;
let unsubscribeEdge;

export function getNetworkProfile() {
  const browser = globalThis.navigator;
  if (isHospitalEdge() ? !onlineManager.isOnline() : browser?.onLine === false) return 'offline';
  const link = browser?.connection;
  const type = link?.effectiveType;
  const rtt = Math.max(averageMs ?? 0, link?.rtt || 0);
  const mbps = link?.downlink ?? Infinity;
  if (type === 'slow-2g' || type === '2g' || rtt >= 600 || mbps <= 0.5) return 'poor';
  if (link?.saveData || type === '3g' || rtt >= 250 || mbps <= 1.5) return 'constrained';
  return 'fast';
}

function publish() {
  const next = getNetworkProfile();
  if (published === next) return;
  published = next;
  for (const notify of subscribers) {
    try { notify(); } catch { /* A display observer cannot interrupt a response. */ }
  }
}

export function recordNetworkLatency(elapsedMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return;
  // Bound the influence of a stalled request or suspended tab. Each new
  // time-to-headers sample has 25% weight after the initial observation.
  const sample = Math.min(elapsedMs, 3000);
  averageMs = averageMs == null ? sample : averageMs + (sample - averageMs) / 4;
  if (subscribers.size) publish();
}

function resetLink() {
  averageMs = undefined;
  publish();
}

export function subscribeNetworkProfile(notify) {
  if (!subscribers.size) {
    published = getNetworkProfile();
    connection = globalThis.navigator?.connection;
    connection?.addEventListener?.('change', publish);
    if (isHospitalEdge()) {
      unsubscribeEdge = onlineManager.subscribe(resetLink);
    } else {
      globalThis.window?.addEventListener('offline', resetLink);
      globalThis.window?.addEventListener('online', resetLink);
    }
  }
  subscribers.add(notify);
  return () => {
    if (!subscribers.delete(notify) || subscribers.size) return;
    connection?.removeEventListener?.('change', publish);
    connection = undefined;
    unsubscribeEdge?.();
    unsubscribeEdge = undefined;
    globalThis.window?.removeEventListener('offline', resetLink);
    globalThis.window?.removeEventListener('online', resetLink);
  };
}

export function adaptPollingInterval(ms, profile = getNetworkProfile()) {
  if (!Number.isFinite(ms) || ms <= 0) return ms;
  if (profile === 'offline') return false;
  return ms * (profile === 'poor' ? 4 : profile === 'constrained' ? 2 : 1);
}
