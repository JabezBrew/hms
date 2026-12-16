import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { preloadOnLoginFocus, startSessionBoot } from '../sessionBoot'
import { preloadCriticalRouteForPath } from '../preloadCriticalRoute'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  ops: vi.fn(),
  preload: vi.fn(),
  shell: vi.fn(),
  profile: vi.fn(),
  ward: vi.fn(),
}))

vi.mock('@/shared/lib/networkProfile', () => ({ getNetworkProfile: mocks.profile }))
vi.mock('@/features/ops/host', () => ({ isStandaloneOpsDashboardHost: mocks.ops }))
vi.mock('@/lib/auth/bootRefresh', () => ({ beginBootRefresh: mocks.refresh }))
vi.mock('@/lib/api/v2/client', () => ({ preloadV2Client: mocks.preload }))
vi.mock('../AuthenticatedApp', () => { mocks.shell(); return { default: () => null } })
vi.mock('@/features/ward-board/pages/WardBoardPage', () => { mocks.ward(); return {} })

beforeEach(() => {
  mocks.refresh.mockReturnValue(true)
  mocks.ops.mockReturnValue(false)
  mocks.preload.mockResolvedValue({})
})

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it.each(['/login', '/Login/', '/reset-password', '/reset-password/confirm'])(
  'leaves public entry %s to the normal provider',
  pathname => {
    startSessionBoot(pathname)
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(mocks.preload).not.toHaveBeenCalled()
  },
)

it('skips speculative work on standalone operations hosts and offline', () => {
  mocks.ops.mockReturnValueOnce(true)
  startSessionBoot('/ward-board')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  startSessionBoot('/ward-board')
  expect(mocks.refresh).not.toHaveBeenCalled()
  expect(mocks.preload).not.toHaveBeenCalled()
})

it('does not preload on an ineligible session', () => {
  mocks.refresh.mockReturnValue(false)
  startSessionBoot('/')
  expect(mocks.preload).not.toHaveBeenCalled()
})

it.each(['poor', 'constrained', 'offline'])('does not speculate on login focus on a %s link', async profile => {
  mocks.profile.mockReturnValue(profile)
  preloadOnLoginFocus()
  await vi.dynamicImportSettled()
  expect(mocks.shell).not.toHaveBeenCalled()
  expect(mocks.refresh).not.toHaveBeenCalled()
})

it('starts generated client, app and route imports alongside the transport', async () => {
  mocks.preload.mockRejectedValueOnce(new Error('synthetic asset failure'))
  startSessionBoot('/ward-board')
  expect(mocks.refresh).toHaveBeenCalledOnce()
  expect(mocks.preload).toHaveBeenCalledOnce()
  await vi.dynamicImportSettled()
  expect(mocks.shell).toHaveBeenCalledOnce()
  expect(mocks.ward).toHaveBeenCalledOnce()
})

it('shares one speculative import across all patient detail links', () => {
  const first = preloadCriticalRouteForPath('/patients/synthetic-a')
  expect(first).toBeInstanceOf(Promise)
  expect(preloadCriticalRouteForPath('/patients/synthetic-b')).toBe(first)
})

it('also recognizes nested Chronicle and assigned ward links without caching their targets', () => {
  const patient = preloadCriticalRouteForPath('/patients/synthetic-a')
  const ward = preloadCriticalRouteForPath('/ward-board')
  expect(preloadCriticalRouteForPath('/patients/synthetic-b/chronicle?tab=timeline')).toBe(patient)
  expect(preloadCriticalRouteForPath('/wards/assigned/board#queue')).toBe(ward)
  expect(preloadCriticalRouteForPath('/patients/synthetic-b/chronicle/print')).toBeNull()
})
