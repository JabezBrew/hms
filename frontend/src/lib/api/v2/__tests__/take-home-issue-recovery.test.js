import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures'
import { networkApi } from '@/features/settings/network/api'
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Api } from '../client'
import { bindNetworkAccessGuard } from '../networkAccessGuard'
import {
  acknowledgeWriteReview,
  activateWriteUncertainty,
  assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot,
  resetWriteUncertaintyForTests,
  takeHomeIssueRecoveryCandidate,
  WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty'

const ids = Array.from({ length: 9 }, (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
const actor = { id: ids[0], facility_id: ids[1], active_profile: 'hospital' }
const authority = 'synthetic-take-home-test-authority'
const target = { discharge_case_id: ids[2], prescription_id: ids[3] }
const input = { client_request_id: ids[4], order_id: ids[5], location_id: ids[6], quantity: 5, expected_stock_unit: 'SYNTHETIC PILL UNIT' }
const original = {
  id: ids[7], ...target, issued_by_user_id: actor.id, client_request_id: input.client_request_id,
  order_id: input.order_id, location_id: input.location_id, quantity: input.quantity,
  stock_unit: input.expected_stock_unit, issued_at: '2026-02-03T12:00:00Z', replayed: true,
}
const oldRuntime = window.__HMS_RUNTIME_CONFIG__
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
let reply, status, guard

function rebind() {
  activateWriteUncertainty(actor, { authority, transport: getV2ClientScopeKey() })
}

beforeEach(async () => {
  __resetV2ApiClientForTests()
  vi.stubGlobal('crypto', webcrypto)
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' }
  const token = clockToken()
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' })
  guard = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authority, principal: actor })
  rebind()
  status = 200
  reply = null
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname === '/api/v2/auth/network-access') return json({ data: clockNetwork() })
    if (options.method === 'POST') throw new TypeError('Synthetic response loss')
    return json(status === 200 ? { data: reply } : { error: { code: 'denied', message: 'Synthetic denial' } }, status)
  }))
  guard.update({ confirmed: true, decision: await networkApi.current() })
})

afterEach(() => {
  guard?.release()
  __resetV2ApiClientForTests()
  vi.unstubAllGlobals()
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime
})

it('recovers a reload with the actor-bound original and exact command fingerprint only', async () => {
  await expect(v2Api.postIssuePharmacyDischargeSupply(target, input)).rejects.toMatchObject({ status: 0 })
  const cached = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)
  expect(cached).toContain(input.client_request_id)
  for (const value of [actor.id, ...Object.values(target), input.order_id, input.location_id, input.expected_stock_unit]) {
    expect(cached).not.toContain(value)
  }
  resetWriteUncertaintyForTests({ preserveStorage: true })
  rebind()
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1))
  expect(await takeHomeIssueRecoveryCandidate(ids[8])).toBeNull()
  const candidate = await takeHomeIssueRecoveryCandidate(target.discharge_case_id)
  expect(candidate.requestId).toBe(input.client_request_id)
  const receipt = () => v2Api.getPharmacyDischargeSupplyIssueReceipt({ request_id: candidate.requestId })

  reply = [original]
  await v2Api.getPharmacyDischargeSupplyQueue()
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false)

  reply = { ...original, issued_by_user_id: ids[8] }
  const wrongActor = await receipt()
  expect(() => assertExactWriteRecoveryReviewCurrent(wrongActor, candidate.reviewId)).toThrow()
  reply = { ...original, location_id: ids[8] }
  const wrongLocation = await receipt()
  expect(() => assertExactWriteRecoveryReviewCurrent(wrongLocation, candidate.reviewId)).toThrow()
  await expect(acknowledgeWriteReview(candidate.reviewId, actor)).rejects.toBeDefined()

  reply = original
  const first = await receipt()
  expect(() => assertExactWriteRecoveryReviewCurrent(first, candidate.reviewId)).not.toThrow()
  status = 403
  await expect(receipt()).rejects.toMatchObject({ status: 403 })
  expect(() => assertExactWriteRecoveryReviewCurrent(first, candidate.reviewId)).toThrow()
  await expect(acknowledgeWriteReview(candidate.reviewId, actor)).rejects.toBeDefined()

  status = 200
  guard.update({ confirmed: true, decision: await networkApi.current() })
  const saved = await receipt()
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.reviewId)).not.toThrow()
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true)
  await acknowledgeWriteReview(candidate.reviewId, actor)
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0)
})
