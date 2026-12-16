import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { preloadCriticalRouteForPath } from '@/app/preloadCriticalRoute'
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client'
import { isSpeculativeRead } from '@/lib/api/v2/speculativeRead'
import { AuthContext } from '@/lib/auth/AuthContext'
import { recordNetworkLatency, subscribeNetworkProfile } from '@/shared/lib/networkProfile'
import { authorizationIdentity } from '@/shared/lib/authorizationScope'
import { bindModeledNetworkGuard } from '@/tests/networkClockModel'
import { useIntentPrefetch } from '../useIntentPrefetch'

vi.mock('@/app/preloadCriticalRoute', () => ({ preloadCriticalRouteForPath: vi.fn() }))

const original = window.__HMS_RUNTIME_CONFIG__
const user = { id: 'actor', facilityCode: 'QA', accessContext: { active_profile: 'hospital' } }
const decision = { classification: 'onsite', access_allowed: true, policy_version: 1 }
const routePath = '/patients/synthetic/chronicle'
const queryKey = ['scoped', 'opaque']
let client, token, auth, binding, options, link

function wrapper({ children }) {
  return (
    <AuthContext.Provider value={auth}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </AuthContext.Provider>
  )
}

function intent(overrides) {
  return renderHook(props => useIntentPrefetch(props), {
    wrapper,
    initialProps: { routePath, queryOptions: options, ...overrides },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  __resetV2ApiClientForTests()
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
  link = new EventTarget()
  Object.defineProperty(navigator, 'connection', { configurable: true, value: link })
  client = new QueryClient()
  token = 'synthetic-token'
  auth = { user, isAuthenticated: true, sessionReady: true, getAccessToken: () => token }
  configureV2ApiClient({ getAccessToken: auth.getAccessToken, getFacilityCode: () => user.facilityCode })
  binding = bindModeledNetworkGuard({
    principal: { id: user.id }, transportScope: getV2ClientScopeKey(),
    authorityScope: authorizationIdentity(user), readOwnerValue: 'first',
  })
  binding.update({ confirmed: true, decision })
  options = { queryKey, queryFn: vi.fn(async () => true) }
})

afterEach(() => {
  binding.release()
  client.clear()
  delete navigator.connection
  __resetV2ApiClientForTests()
  window.__HMS_RUNTIME_CONFIG__ = original
  vi.useRealTimers()
})

it('warms one exact query and its route only after 65 ms, then honors 30 second freshness', async () => {
  const factory = vi.fn(() => options)
  const { result } = intent({ queryOptions: factory })
  result.current.onPointerEnter()
  vi.advanceTimersByTime(64)
  expect(factory).not.toHaveBeenCalled()
  expect(preloadCriticalRouteForPath).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(preloadCriticalRouteForPath).toHaveBeenCalledWith(routePath)
  expect(options.queryFn).toHaveBeenCalledOnce()
  const context = options.queryFn.mock.calls[0][0]
  expect(context.queryKey).toEqual(queryKey)
  expect(context.client).toBe(client)
  expect(isSpeculativeRead(context.signal)).toBe(true)
  expect(client.getQueryData(queryKey)).toBe(true)
  result.current.onPointerLeave()
  result.current.onPointerEnter()
  await vi.advanceTimersByTimeAsync(65)
  expect(options.queryFn).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(30_000)
  result.current.onPointerLeave()
  result.current.onPointerEnter()
  await vi.advanceTimersByTimeAsync(65)
  expect(options.queryFn).toHaveBeenCalledTimes(2)
})

it('keeps focus intent across child controls, even if the pointer leaves', () => {
  const { result } = intent({ delayMs: 20 })
  const currentTarget = document.createElement('div')
  const relatedTarget = currentTarget.appendChild(document.createElement('button'))
  result.current.onPointerEnter()
  result.current.onFocus()
  result.current.onPointerLeave()
  vi.advanceTimersByTime(12)
  result.current.onBlur({ currentTarget, relatedTarget })
  result.current.onFocus()
  vi.advanceTimersByTime(8)
  expect(options.queryFn).toHaveBeenCalledOnce()
})

it.each(['leave', 'blur', 'unmount', 'route', 'owner round trip', 'network', 'token', 'hidden', 'link'])(
  'cancels before dispatch on %s', change => {
    const view = intent()
    const handlers = view.result.current
    if (change === 'blur') handlers.onFocus()
    else handlers.onPointerEnter()
    vi.advanceTimersByTime(64)
    if (change === 'leave') handlers.onPointerLeave()
    if (change === 'blur') handlers.onBlur({ relatedTarget: null })
    if (change === 'unmount') view.unmount()
    if (change === 'route') view.rerender({ routePath: '/patients/next', queryOptions: options })
    if (change === 'owner round trip') {
      binding.observeReadOwner('other')
      binding.observeReadOwner('first')
    }
    if (change === 'network') binding.update({ confirmed: false })
    if (change === 'token') token = null
    if (change === 'hidden') vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    if (change === 'link') {
      link.saveData = true
      link.dispatchEvent(new Event('change'))
      link.saveData = false
    }
    vi.advanceTimersByTime(100)
    expect(options.queryFn).not.toHaveBeenCalled()
    expect(preloadCriticalRouteForPath).not.toHaveBeenCalled()
  },
)

it.each(['2g', 'slow-2g', '3g', 'slow-rtt', 'low-bandwidth', 'saveData', 'offline', 'anonymous', 'pending', 'denied', 'expired', 'other actor'])(
  'refuses intent on %s', condition => {
    link.effectiveType = condition
    if (condition === 'slow-rtt') link.rtt = 300
    if (condition === 'low-bandwidth') link.downlink = 1
    if (condition === 'saveData') link.saveData = true
    if (condition === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    if (condition === 'anonymous') auth.isAuthenticated = false
    if (condition === 'pending') auth.sessionReady = false
    if (condition === 'denied') binding.update({ confirmed: true, decision: { ...decision, access_allowed: false } })
    if (condition === 'expired') vi.advanceTimersByTime(600_001)
    if (condition === 'other actor') auth.user = { ...user, id: 'other' }
    intent().result.current.onFocus()
    vi.advanceTimersByTime(66)
    expect(options.queryFn).not.toHaveBeenCalled()
    expect(preloadCriticalRouteForPath).not.toHaveBeenCalled()
  },
)

it('abandons a dwell on measured latency even when the browser still reports a fast link', () => {
  const stop = subscribeNetworkProfile(() => {})
  try {
    const { result } = intent()
    result.current.onPointerEnter()
    vi.advanceTimersByTime(30)
    recordNetworkLatency(650)
    window.dispatchEvent(new Event('online'))
    vi.advanceTimersByTime(35)
    expect(options.queryFn).not.toHaveBeenCalled()
    expect(preloadCriticalRouteForPath).not.toHaveBeenCalled()
  } finally {
    window.dispatchEvent(new Event('online'))
    stop()
  }
})

it('rechecks connection quality after dwell even without a connection event', () => {
  const { result } = intent()
  result.current.onPointerEnter()
  vi.advanceTimersByTime(64)
  link.effectiveType = '3g'
  vi.advanceTimersByTime(1)
  expect(options.queryFn).not.toHaveBeenCalled()
  expect(preloadCriticalRouteForPath).not.toHaveBeenCalled()
  result.current.onPointerLeave()
  link.effectiveType = '4g'
  result.current.onFocus()
  vi.advanceTimersByTime(65)
  expect(options.queryFn).toHaveBeenCalledOnce()
})

it('allows eligible route-only intent without manufacturing a query', () => {
  intent({ queryOptions: null }).result.current.onFocus()
  vi.advanceTimersByTime(65)
  expect(preloadCriticalRouteForPath).toHaveBeenCalledWith(routePath)
  expect(client.getQueryCache().getAll()).toHaveLength(0)
})

it('leaves an in-flight navigation available, then cancels on a committed owner change', async () => {
  const pending = vi.fn(() => new Promise(() => {}))
  const view = intent({ queryOptions: { queryKey, queryFn: pending } })
  view.result.current.onFocus()
  vi.advanceTimersByTime(65)
  const { signal } = pending.mock.calls[0][0]
  view.unmount()
  expect(signal.aborted).toBe(false)
  await act(async () => binding.observeReadOwner('second'))
  expect(signal.aborted).toBe(true)
})

it('never cancels an existing caller or duplicates their in-flight request', () => {
  const pending = vi.fn(() => new Promise(() => {}))
  void client.prefetchQuery({ queryKey, queryFn: pending })
  const { signal } = pending.mock.calls[0][0]
  intent().result.current.onFocus()
  vi.advanceTimersByTime(65)
  binding.release()
  expect(options.queryFn).not.toHaveBeenCalled()
  expect(signal.aborted).toBe(false)
})

it('does not queue a backlog behind slow reads or revive unmounted handlers', async () => {
  const pending = vi.fn(() => new Promise(() => {}))
  const rows = [1, 2, 3].map(index => intent({
    queryOptions: { queryKey: [...queryKey, index], queryFn: pending },
  }))
  for (const row of rows) row.result.current.onPointerEnter()
  vi.advanceTimersByTime(65)
  expect(pending).toHaveBeenCalledTimes(2)
  const stale = rows[0].result.current
  rows[0].unmount()
  await client.cancelQueries()
  stale.onFocus()
  await vi.advanceTimersByTimeAsync(65)
  expect(pending).toHaveBeenCalledTimes(2)
  rows[2].result.current.onPointerLeave()
  rows[2].result.current.onPointerEnter()
  vi.advanceTimersByTime(65)
  expect(pending).toHaveBeenCalledTimes(3)
})

it('revokes the original in-flight intent after an observer joins and authority changes', () => {
  const pending = vi.fn(() => new Promise(() => {}))
  const view = intent({ queryOptions: { queryKey, queryFn: pending } })
  view.result.current.onFocus()
  vi.advanceTimersByTime(65)
  const { signal } = pending.mock.calls[0][0]
  const unsubscribe = new QueryObserver(client, options).subscribe(() => {})
  try {
    view.unmount()
    expect(signal.aborted).toBe(false)
    binding.release()
    expect(signal.aborted).toBe(true)
  } finally {
    unsubscribe()
  }
})

it.each(['pointer', 'focus'])('aborts a pending abandoned %s read after 120 ms', source => {
  options.queryFn.mockImplementation(() => new Promise(() => {}))
  const { result } = intent()
  if (source === 'pointer') result.current.onPointerEnter()
  else result.current.onFocus()
  vi.advanceTimersByTime(120)
  const { signal } = options.queryFn.mock.calls[0][0]
  expect(signal.aborted).toBe(false)
  if (source === 'pointer') result.current.onPointerLeave()
  else result.current.onBlur({ relatedTarget: null })
  expect(signal.aborted).toBe(true)
  expect(client.getQueryState(queryKey).fetchStatus).toBe('idle')
})

it('shares a pending read until the last pointer and focus leave both rows', () => {
  options.queryFn.mockImplementation(() => new Promise(() => {}))
  const first = intent().result.current
  const second = intent().result.current
  first.onPointerEnter()
  second.onPointerEnter()
  second.onFocus()
  vi.advanceTimersByTime(120)
  expect(options.queryFn).toHaveBeenCalledOnce()
  const { signal } = options.queryFn.mock.calls[0][0]
  first.onPointerLeave()
  first.onPointerLeave()
  second.onPointerLeave()
  expect(signal.aborted).toBe(false)
  second.onBlur({ relatedTarget: null })
  expect(signal.aborted).toBe(true)
})

it('leaves an observed read available after abandonment', () => {
  options.queryFn.mockImplementation(() => new Promise(() => {}))
  const { result } = intent()
  result.current.onPointerEnter()
  vi.advanceTimersByTime(120)
  const { signal } = options.queryFn.mock.calls[0][0]
  const unsubscribe = new QueryObserver(client, options).subscribe(() => {})
  try {
    result.current.onPointerLeave()
    expect(signal.aborted).toBe(false)
  } finally {
    unsubscribe()
  }
})

it('cannot abort a replacement fetch for the same key', async () => {
  const { result } = intent()
  result.current.onPointerEnter()
  await vi.advanceTimersByTimeAsync(120)
  const pending = vi.fn(() => new Promise(() => {}))
  void client.prefetchQuery({ queryKey, queryFn: pending, staleTime: 0 })
  result.current.onPointerLeave()
  expect(pending.mock.calls[0][0].signal.aborted).toBe(false)
})
