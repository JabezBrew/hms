import { getNetworkProfile } from '@/shared/lib/networkProfile';
import { clockNow, subscribeServerClockDenials } from '@/shared/lib/serverClock';
import { subscribeNetworkOwner } from './networkAccessGuard';

// One tab can send at most four recovery reads at once. No queue, shared
// payload, persistent state or reservation on the server during backoff.
const MAX_CONCURRENT = 4;
const MAX_WAIT_MS = 2500;
let inFlight = 0;

function foreground() {
  return document.visibilityState === 'visible' && getNetworkProfile() !== 'offline';
}

function fresh(refusedAt) {
  const elapsed = clockNow() - refusedAt.monotonic;
  const wall = Date.now() - refusedAt.wall;
  return elapsed >= 0 && elapsed <= MAX_WAIT_MS && wall >= 0 && wall <= MAX_WAIT_MS;
}

// Only the exact Retry-After: 1 response gets here. Randomize the second
// wave and discard delayed timers, including after device sleep. Returning
// null preserves the original refusal and the manual retry action.
export async function reserveOmniSearchRetry(signal, current, refusedAt) {
  const valid = () => {
    try { return !signal.aborted && current(); }
    catch { return false; }
  };
  const aborted = () => new DOMException('Search cancelled.', 'AbortError');
  if (!valid()) throw aborted();
  if (!foreground() || !fresh(refusedAt)) return null;

  let timer;
  let cancel;
  let hidden;
  let offOwner;
  let offDenial;
  try {
    const ready = await new Promise((resolve, reject) => {
      cancel = () => reject(aborted());
      hidden = () => { if (!foreground()) resolve(false); };
      signal.addEventListener('abort', cancel, { once: true });
      document.addEventListener('visibilitychange', hidden);
      offOwner = subscribeNetworkOwner(() => { if (!valid()) cancel(); });
      offDenial = subscribeServerClockDenials(cancel);
      timer = setTimeout(() => resolve(true), 1000 + Math.floor(Math.random() * 1000));
    });
    if (!valid()) throw aborted();
    if (!ready || !foreground() || !fresh(refusedAt) || inFlight >= MAX_CONCURRENT) return null;
    inFlight++;
    return () => { inFlight--; };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    document.removeEventListener('visibilitychange', hidden);
    offOwner?.();
    offDenial?.();
  }
}
