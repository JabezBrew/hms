import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { omniSearchApi } from '@/shared/api/omniSearch';
import { setActiveTokenClock } from '@/shared/lib/serverClock';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import {
  __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, preloadV2Client, v2Api,
} from '../v2/client';

const rounds = 20;
const searches = 32;
const sessions = 10;
const origin = 'http://localhost/api/v2';

function bindReader() {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2', v2ApiBaseUrl: origin });
  const token = 'synthetic';
  const expires = performance.now() + 600_000;
  configureV2ApiClient({ getAccessToken: () => token, getFacilityCode: () => 'QA' });
  setActiveTokenClock(token, { sessionRemaining: () => expires - performance.now() });
  bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic', readOwnerValue: 'reader',
    principal: { id: 'reader', facility_id: 'facility', active_profile: 'hospital', session_version: 1, permission_version: 1 },
  }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
}

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function busy(url, options) {
  const id = new Headers(options.headers).get('x-request-id') ?? webcrypto.randomUUID();
  const response = Response.json({
    error: { code: 'admission_rejected', message: 'The service is busy. Try again shortly.', details: {} },
    request_id: id,
  }, {
    status: 503,
    headers: { 'cache-control': 'private, no-store', 'retry-after': '1', 'x-request-id': id },
  });
  return Object.defineProperty(response, 'url', { value: url });
}

// One tab, 32 still-active API callers. Model Phase 4B service times with
// four operational slots and one permit for auth. Each retry competes afresh.
function burst(stats, { heldMs = 0, serviceMs = 240 } = {}) {
  let active = heldMs ? 4 : 0;
  let authFree = 0;
  const waiting = new Set();
  const refused = new Map();
  const retried = new Set();
  function release() {
    active--;
    const next = waiting.values().next().value;
    if (next) { waiting.delete(next); next(); }
  }
  for (let i = 0; i < active; i++) setTimeout(release, heldMs);
  return async (url, options) => {
    if (url === origin + '/auth/me' && options.method === 'GET') {
      stats.authDispatches++;
      authFree = Math.max(authFree, performance.now()) + 1;
      await new Promise(resolve => setTimeout(resolve, authFree - performance.now()));
      return Response.json({ data: { id: 'reader' } });
    }
    if (url !== origin + '/search/omni' || options.method !== 'POST') throw new Error('Unexpected dispatch');
    stats.searchDispatches++;
    const { signal } = options;
    if (!signal || signal.aborted) throw new Error('Missing active search signal');
    if (refused.has(signal)) {
      if (retried.has(signal)) throw new Error('More than one retry for a single search');
      retried.add(signal);
      stats.retries++;
      stats.maxConcurrentRetries = Math.max(stats.maxConcurrentRetries, active + 1);
      const elapsed = performance.now() - refused.get(signal);
      if (elapsed < 1000 || elapsed >= 2000) throw new Error('Retry outside the recovery window');
    }

    if (active === 4) {
      const full = waiting.size === 4;
      const admitted = !full && await new Promise(resolve => {
        const admit = () => { clearTimeout(timer); resolve(true); };
        const timer = setTimeout(() => { waiting.delete(admit); resolve(false); }, 175);
        waiting.add(admit);
      });
      if (!admitted) {
        stats[full ? 'immediate503' : 'queued503']++;
        refused.set(signal, performance.now());
        return busy(url, options);
      }
    }
    active++;
    await new Promise(resolve => setTimeout(resolve, serviceMs));
    release();
    const { q } = JSON.parse(options.body);
    return Response.json({ data: { query: q, groups: { wards: [{ id: q }] } } });
  };
}

function tails(times) {
  times.sort((a, b) => a - b);
  const rank = p => times[Math.ceil(times.length * p) - 1];
  return { successes: times.length, p95Ms: rank(0.95), p99Ms: rank(0.99) };
}

async function prepare() {
  await preloadV2Client();
  vi.useFakeTimers();
  bindReader();
  // Reuse the same deterministic stream of independent jitter draws on both arms.
  let seed = 42;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  });
  return { searchDispatches: 0, retries: 0, maxConcurrentRetries: 0, immediate503: 0, queued503: 0, terminal503: 0, authDispatches: 0 };
}

it('bounds OmniSearch recovery without delaying session reads under the Phase 4B burst', async () => {
  const stats = await prepare();
  const searchTimes = [];
  const authTimes = [];
  for (let round = 0; round < rounds; round++) {
    vi.stubGlobal('fetch', burst(stats));
    const start = performance.now();
    const reads = Array.from({ length: searches }, async (_, index) => {
      const q = 'term-' + index;
      try {
        const result = await omniSearchApi.search({ q, types: ['wards'], signal: new AbortController().signal });
        expect(result.groups.wards[0]?.id === q).toBe(true);
        searchTimes.push(performance.now() - start);
      } catch (error) {
        if (error.status !== 503 || error.data?.error?.code !== 'admission_rejected') throw error;
        stats.terminal503++;
      }
    });
    const auth = Array.from({ length: sessions }, async () => {
      const result = await v2Api.getAuthMe({ signal: new AbortController().signal });
      expect(result.data.id === 'reader').toBe(true);
      authTimes.push(performance.now() - start);
    });
    // Dynamic code loading is outside the simulated service and retry clock.
    const clock = vi.dynamicImportSettled().then(() => vi.advanceTimersByTimeAsync(3000));
    await Promise.all([...reads, ...auth, clock]);
  }
  const report = { ...stats, searches: tails(searchTimes), auth: tails(authTimes) };
  if (process.env.HMS_BURST_REPORT) console.info(JSON.stringify(report));
  expect(report.auth).toEqual({ successes: rounds * sessions, p95Ms: 10, p99Ms: 10 });
  expect(stats.authDispatches).toBe(rounds * sessions);
  expect(searchTimes.length + stats.terminal503).toBe(rounds * searches);
  expect(stats.searchDispatches).toBe(rounds * searches + stats.retries);
  expect(stats.immediate503 + stats.queued503 + searchTimes.length).toBe(stats.searchDispatches);
  if (process.env.HMS_BURST_REPORT === 'baseline') {
    expect(stats).toMatchObject({ retries: 0, immediate503: 480, queued503: 80, terminal503: 560 });
    expect(report.searches).toEqual({ successes: 80, p95Ms: 240, p99Ms: 240 });
  } else {
    expect(stats.maxConcurrentRetries).toBe(4);
    expect(stats.retries).toBeLessThanOrEqual(rounds * 16);
    expect(stats.immediate503).toBe(480);
    expect(stats.queued503).toBe(80);
    expect(searchTimes.length).toBeGreaterThanOrEqual(rounds * 16);
    expect(stats.terminal503).toBeLessThanOrEqual(rounds * 16);
    expect(report.searches.p99Ms).toBeLessThan(2600);
  }
});

it.each([150, 180])('serves one active term when other work holds all slots for %i ms', async heldMs => {
  const stats = await prepare();
  const times = [];
  for (let i = 0; i < 100; i++) {
    vi.stubGlobal('fetch', burst(stats, { heldMs, serviceMs: 20 }));
    const start = performance.now();
    const search = omniSearchApi.search({ q: 'active', types: ['wards'], signal: new AbortController().signal })
      .then(result => {
        expect(result.groups.wards.length).toBe(1);
        times.push(performance.now() - start);
      }, error => {
        if (error.status !== 503 || error.data?.error?.code !== 'admission_rejected') throw error;
        expect(performance.now() - start).toBe(175);
        stats.terminal503++;
      });
    await vi.advanceTimersByTimeAsync(175);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(2825);
    await search;
  }
  const report = { heldMs, ...stats, searches: times.length ? tails(times) : { successes: 0 } };
  if (process.env.HMS_BURST_REPORT) console.info(JSON.stringify(report));
  const baseline = process.env.HMS_BURST_REPORT === 'baseline';
  const refused = heldMs > 175;
  expect(stats.queued503).toBe(refused ? 100 : 0);
  expect(stats.terminal503).toBe(refused && baseline ? 100 : 0);
  expect(stats.searchDispatches).toBe(refused && !baseline ? 200 : 100);
  expect(times.length + stats.terminal503).toBe(100);
  if (!refused) expect(report.searches).toEqual({ successes: 100, p95Ms: 170, p99Ms: 170 });
  else if (!baseline) expect(report.searches.p99Ms).toBeLessThan(2195);
});
