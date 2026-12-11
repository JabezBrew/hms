import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures'
import { networkApi } from '@/features/settings/network/api'
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client'
import { bindNetworkAccessGuard } from '../networkAccessGuard'
import {
  acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty'

const ids = Array.from({ length: 8 }, (_, index) => `12000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
const [actorId, facility, patient, admission, discharge, ward, otherDischarge, otherWard] = ids
const actor = { id: actorId, facility_id: facility, active_profile: 'hospital' }
const authority = 'synthetic-nursing-release-test-authority'
const body = { expected_ward_id: ward, education: 'Synthetic teaching evidence', instructions: 'Synthetic release instructions' }
const recorded = {
  discharge_case_id: discharge, admission_case_id: admission, patient_id: patient, ward_id: ward,
  discharge_status: 'requested', release_status: 'recorded', can_record: false,
  recorded_at: '2026-01-01T12:00:00Z', recorded_by_current_user: true, education: body.education, instructions: body.instructions,
}
const json = (data) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
const oldRuntime = window.__HMS_RUNTIME_CONFIG__
let guard, reply

function activate() {
  activateWriteUncertainty(actor, { authority, transport: getV2ClientScopeKey() })
}

beforeEach(async () => {
  __resetV2ApiClientForTests()
  vi.stubGlobal('crypto', webcrypto)
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' }
  const token = clockToken()
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' })
  guard = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authority, principal: actor })
  activate()
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const path = new URL(url).pathname
    if (path === '/api/v2/auth/network-access') return json(clockNetwork())
    if (options.method === 'POST') throw new TypeError('Synthetic response loss')
    return json(reply)
  }))
  guard.update({ confirmed: true, decision: await networkApi.current() })
})

afterEach(() => {
  guard?.release()
  __resetV2ApiClientForTests()
  vi.unstubAllGlobals()
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime
})

it('requires a fresh nursing receipt after reload and rejects different actor, scope, status or narratives', async () => {
  await expect(v2Request({ method: 'POST', path: '/api/v2/discharges/{id}/nursing-release', pathParams: { id: discharge }, body }))
    .rejects.toMatchObject({ status: 0 })
  const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)
  for (const value of [...ids, body.education, body.instructions]) expect(stored).not.toContain(value)

  resetWriteUncertaintyForTests({ preserveStorage: true })
  activate()
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1))
  const { id } = getWriteUncertaintySnapshot().entries[0]
  const receipt = () => v2Request({ method: 'GET', path: '/api/v2/admissions/cases/{id}/nursing-release', pathParams: { id: admission } })

  for (const rejection of [
    { ...recorded, recorded_by_current_user: false },
    { ...recorded, discharge_case_id: otherDischarge },
    { ...recorded, admission_case_id: otherDischarge },
    { ...recorded, ward_id: otherWard },
    { ...recorded, instructions: 'Different instructions' },
    { ...recorded, release_status: 'not_recorded', recorded_by_current_user: false, can_record: true, recorded_at: null, education: null, instructions: null },
  ]) {
    reply = rejection
    const response = await receipt()
    expect(() => assertExactWriteRecoveryReviewCurrent(response, id)).toThrow()
  }
  await expect(acknowledgeWriteReview(id, actor)).rejects.toBeDefined()

  reply = recorded
  const response = await receipt()
  expect(() => assertExactWriteRecoveryReviewCurrent(response, id)).not.toThrow()
  await acknowledgeWriteReview(id, actor)
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0)
})
