import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures'
import { networkApi } from '@/features/settings/network/api'
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client'
import { bindNetworkAccessGuard } from '../networkAccessGuard'
import {
  acknowledgeWriteReview, activateWriteUncertainty, getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty'

const ids = Array.from({ length: 7 }, (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
const [caseId, admissionId, patientId, wardId, actorId, otherId, evidenceId] = ids
const actor = { id: actorId, facility_id: wardId, active_profile: 'hospital' }
const current = {
  discharge_case_id: caseId, admission_case_id: admissionId, patient_id: patientId, ward_id: wardId,
  status: 'cancelled', can_cancel: false, cancellation_revision: 3, placement_revision: 6,
  evidence: {
    id: evidenceId, cancelled_at: '2026-11-10T09:00:00Z', cancelled_by_user_id: actorId,
    cancelled_by_current_user: true, reason: 'Synthetic cancellation reason',
  },
}
const claims = { reason: current.evidence.reason, expected_cancellation_revision: 2, expected_placement_revision: 5 }
const json = (data) => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } })
const oldRuntime = window.__HMS_RUNTIME_CONFIG__
const cancel = () => v2Request({
  method: 'POST', path: '/api/v2/discharges/{id}/cancel', pathParams: { id: caseId }, body: claims,
})
const read = (id = caseId) => v2Request({ path: '/api/v2/discharges/{id}/cancellation', pathParams: { id } })
const entries = () => getWriteUncertaintySnapshot().entries
let reply

beforeEach(async () => {
  __resetV2ApiClientForTests()
  vi.stubGlobal('crypto', webcrypto)
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' }
  const token = clockToken()
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' })
  const transport = getV2ClientScopeKey()
  const authority = 'synthetic-discharge-cancellation-authority'
  const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: actor })
  activateWriteUncertainty(actor, { transport, authority })
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname.endsWith('/auth/network-access')) return json(clockNetwork())
    if (options.method === 'POST') throw new TypeError('Synthetic transport loss')
    return json(reply)
  }))
  binding.update({ confirmed: true, decision: await networkApi.current() })
})

afterEach(() => {
  __resetV2ApiClientForTests()
  vi.unstubAllGlobals()
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime
})

it('uses exact current actor, case, revision, and reason to review an unconfirmed cancellation', async () => {
  await expect(cancel()).rejects.toMatchObject({ status: 0 })
  expect(entries()[0].reviewed).toBe(false)
  await expect(cancel()).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } })
  expect(globalThis.fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1)
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(caseId)
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(claims.reason)

  reply = { id: caseId, status: 'cancelled' }
  await v2Request({ path: '/api/v2/discharges/{id}', pathParams: { id: caseId } })
  expect(entries()[0].reviewed).toBe(false)

  for (const mismatched of [
    { ...current, cancellation_revision: 4 },
    { ...current, evidence: { ...current.evidence, cancelled_by_user_id: otherId } },
    { ...current, evidence: { ...current.evidence, reason: null } },
    { ...current, discharge_case_id: otherId },
  ]) {
    reply = mismatched
    await read()
    expect(entries()[0].reviewed).toBe(false)
  }

  reply = current
  await read(otherId)
  expect(entries()[0].reviewed).toBe(false)
  await read()
  expect(entries()[0].reviewed).toBe(true)
  await acknowledgeWriteReview(entries()[0].id, actor)
  expect(entries()).toHaveLength(0)
})
