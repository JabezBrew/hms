import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  adaptPollingInterval, getNetworkProfile, recordNetworkLatency, subscribeNetworkProfile,
} from '@/shared/lib/networkProfile';
import { useFallbackPollInterval, useNetworkProfile } from '../useNetworkProfile';

let link;
let online;

beforeEach(() => {
  link = new EventTarget();
  Object.defineProperty(navigator, 'connection', { configurable: true, value: link });
  online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const stop = subscribeNetworkProfile(() => {});
  window.dispatchEvent(new Event('online'));
  stop();
});

afterEach(() => {
  delete navigator.connection;
  vi.restoreAllMocks();
});

it.each([
  [{}, 'fast'],
  [{ effectiveType: '4g', rtt: 100, downlink: 10 }, 'fast'],
  [{ effectiveType: '4g', saveData: true }, 'constrained'],
  [{ effectiveType: '3g' }, 'constrained'],
  [{ rtt: 250 }, 'constrained'],
  [{ downlink: 1.5 }, 'constrained'],
  [{ effectiveType: '2g' }, 'poor'],
  [{ effectiveType: 'slow-2g' }, 'poor'],
  [{ rtt: 600 }, 'poor'],
  [{ effectiveType: '3g', saveData: true, downlink: 0.5 }, 'poor'],
])('combines available browser hints %o', (hints, expected) => {
  Object.assign(link, hints);
  expect(getNetworkProfile()).toBe(expected);
});

it('subscribes once, observes connection changes and forgets stale timings after reconnect', () => {
  const add = vi.spyOn(link, 'addEventListener');
  const remove = vi.spyOn(link, 'removeEventListener');
  const first = renderHook(useNetworkProfile);
  const second = renderHook(useNetworkProfile);
  expect(add).toHaveBeenCalledTimes(1);
  expect(first.result.current).toBe('fast');
  act(() => {
    link.saveData = true;
    link.dispatchEvent(new Event('change'));
  });
  expect(first.result.current).toBe('constrained');
  first.unmount();
  expect(remove).not.toHaveBeenCalled();
  act(() => recordNetworkLatency(800));
  expect(second.result.current).toBe('poor');
  act(() => {
    online.mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
  });
  expect(second.result.current).toBe('offline');
  act(() => {
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
  });
  expect(second.result.current).toBe('constrained');
  second.unmount();
  expect(remove).toHaveBeenCalledExactlyOnceWith('change', add.mock.calls[0][1]);
});

it('smooths measured latency without a connection API, publishing only tier changes', () => {
  delete navigator.connection;
  const notify = vi.fn();
  const stop = subscribeNetworkProfile(notify);
  try {
    for (const invalid of [NaN, Infinity, -1, null, '900']) recordNetworkLatency(invalid);
    recordNetworkLatency(100);
    recordNetworkLatency(500); // 200
    expect(getNetworkProfile()).toBe('fast');
    expect(notify).not.toHaveBeenCalled();
    recordNetworkLatency(400); // 250
    recordNetworkLatency(300);
    expect(getNetworkProfile()).toBe('constrained');
    expect(notify).toHaveBeenCalledExactlyOnceWith();
    recordNetworkLatency(60_000); // capped at 3 s
    expect(getNetworkProfile()).toBe('poor');
    for (let i = 0; i < 7; i++) recordNetworkLatency(50);
    expect(getNetworkProfile()).toBe('fast');
  } finally {
    stop();
  }
});

it('slows only enabled fallback polling and pauses it while offline', () => {
  for (const [profile, expected] of Object.entries({ fast: 10_000, constrained: 20_000, poor: 40_000, offline: false })) {
    expect(adaptPollingInterval(10_000, profile)).toBe(expected);
    expect(adaptPollingInterval(false, profile)).toBe(false);
    expect(adaptPollingInterval(0, profile)).toBe(0);
  }
  const poll = renderHook(() => useFallbackPollInterval(10_000));
  expect(poll.result.current).toBe(10_000);
  act(() => {
    link.downlink = 0.4;
    link.dispatchEvent(new Event('change'));
  });
  expect(poll.result.current).toBe(40_000);
  expect(adaptPollingInterval(10_000)).toBe(40_000);
  poll.unmount();
});
