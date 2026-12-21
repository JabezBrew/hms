import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuthContext } from '@/lib/auth/AuthContext'
import { ModeledReadOnlyModeProvider } from '@/tests/networkClockModel'
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client'
import { DischargeFinalization } from './DischargeFinalization'
import { DischargeCasePanel } from './DischargeCasePanel'

const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const [caseId, admissionId, patientId, wardId] = ids
const start = '2026-11-10T08:00:00Z'
const end = '2026-11-10T09:00:00Z'
const admission = { id: admissionId, patient_id: patientId, ward_id: wardId, status: 'discharge_pending', placement_revision: 2 }
const caseRecord = {
  id: caseId, admission_case_id: admissionId, patient_id: patientId, ward_id: wardId,
  status: 'requested', requested_at: start, discharged_at: null, encounter_id: null, visit_id: null,
  blockers: ['discharge_summary', 'nursing_release', 'billing_clearance'].map((blocker_type) => ({ blocker_type, blocking: true, status: 'completed', completed_at: start })),
}
const discharge = { ...caseRecord, cancellation_revision: 0 }
const completed = { ...caseRecord, status: 'completed', discharged_at: end }
const actor = {
  id: 'synthetic-actor', facilityCode: 'HMS',
  adminAccess: { capabilities: ['admission.manage', 'patient.demographics.view'] },
  accessContext: { facility_id: 'synthetic-facility', active_profile: 'hospital', features: ['admissions'], patient_visibility: ['demographics'] },
}
const network = { confirmed: true, decision: { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 } }
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const savedFetch = globalThis.fetch
const savedRuntime = window.__HMS_RUNTIME_CONFIG__
let client, current, currentAdmission, finish

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }
  __resetV2ApiClientForTests()
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS', canRefreshSession: () => false })
  current = discharge
  currentAdmission = admission
  finish = () => json({ data: completed })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  globalThis.fetch = vi.fn(async (url, options) => {
    const path = new URL(url).pathname
    if (path.endsWith(`/discharges/${caseId}/complete`) && options.method === 'POST') return finish()
    if (path.endsWith(`/discharges/${caseId}`) && options.method === 'GET') return json({ data: current })
    if (path.endsWith('/discharges') && options.method === 'GET') return json({ data: [current] })
    if (path.endsWith(`/admissions/cases/${admissionId}`) && options.method === 'GET') return json({ data: currentAdmission })
    throw new Error('Unexpected finalization test request')
  })
})

afterEach(() => {
  client.clear()
  window.__HMS_RUNTIME_CONFIG__ = savedRuntime
  globalThis.fetch = savedFetch
  __resetV2ApiClientForTests()
})

function tree({ user = actor, networkProof = network, panel = false, onFinalized } = {}) {
  return <AuthContext.Provider value={{ user }}><ModeledReadOnlyModeProvider network={networkProof}><QueryClientProvider client={client}><MemoryRouter>
    {panel ? <DischargeCasePanel admissionId={admissionId} /> : <DischargeFinalization requested caseId={caseId} admissionId={admissionId} patientId={patientId} onFinalized={onFinalized} />}
  </MemoryRouter></QueryClientProvider></ModeledReadOnlyModeProvider></AuthContext.Provider>
}
async function review() {
  fireEvent.click(screen.getByRole('button', { name: 'Review final discharge' }))
  return screen.findByRole('button', { name: 'Finalize discharge', exact: true })
}
const writes = () => globalThis.fetch.mock.calls.filter(([, options]) => options.method === 'POST')

it('reviews exact clearances and submits the current cancellation revision through the bodyless generated operation', async () => {
  render(tree())
  const button = await review()
  expect(screen.getByRole('list', { name: 'Current discharge blockers' })).toHaveTextContent('Nursing release')
  expect(writes()).toHaveLength(0)
  fireEvent.click(button)
  await screen.findByText('Discharge finalized.')
  expect(writes()).toHaveLength(1)
  expect(new URL(writes()[0][0]).searchParams.get('expected_cancellation_revision')).toBe('0')
  expect(new URL(writes()[0][0]).searchParams.get('expected_placement_revision')).toBe('2')
  expect(writes()[0][1].body).toBeUndefined()
  expect(globalThis.fetch.mock.calls.filter(([, options]) => options.method === 'GET')).toHaveLength(4)
})

it('rechecks the cancellation revision before sending a finalization command', async () => {
  render(tree())
  const button = await review()
  current = { ...discharge, cancellation_revision: 1 }
  fireEvent.click(button)
  await screen.findByText('The current discharge changed. Review it again before finalizing.')
  expect(writes()).toHaveLength(0)
})

it('rechecks placement before sending a finalization command even when the ward is unchanged', async () => {
  render(tree())
  const button = await review()
  currentAdmission = { ...admission, placement_revision: 3 }
  fireEvent.click(button)
  await screen.findByText('The current discharge changed. Review it again before finalizing.')
  expect(writes()).toHaveLength(0)
})

it.each(['discharge_cancellation_context_changed', 'discharge_placement_context_changed'])('treats %s as a definitive stale review', async (code) => {
  current = { ...discharge, cancellation_revision: 7 }
  finish = () => json({ error: { code } }, 409)
  render(tree())
  fireEvent.click(await review())
  await screen.findByText('The current discharge changed. Review it again before finalizing.')
  expect(writes()).toHaveLength(1)
  expect(new URL(writes()[0][0]).searchParams.get('expected_cancellation_revision')).toBe('7')
  expect(screen.queryByRole('button', { name: 'Check current discharge' })).not.toBeInTheDocument()
})

it('does not fall back to an unreviewed completion when the revision is absent', async () => {
  current = caseRecord
  render(tree())
  fireEvent.click(screen.getByRole('button', { name: 'Review final discharge' }))
  await screen.findByText('The current discharge details could not be confirmed. Refresh and review the discharge again.')
  expect(screen.queryByRole('button', { name: 'Finalize discharge', exact: true })).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})

it('fences a blocker change between review and final confirmation', async () => {
  render(tree())
  const button = await review()
  current = { ...discharge, blockers: discharge.blockers.map((blocker) => blocker.blocker_type === 'nursing_release' ? { ...blocker, status: 'pending', completed_at: null } : blocker) }
  fireEvent.click(button)
  await screen.findByText('The current discharge still has open blockers.')
  expect(screen.queryByRole('button', { name: 'Finalize discharge', exact: true })).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})

it('keeps an unresolved billing follow-up out of clinical finalization', async () => {
  current = { ...discharge, blockers: discharge.blockers.map((blocker) => blocker.blocker_type === 'billing_clearance'
    ? { ...blocker, blocking: false, status: 'pending', completed_at: null } : blocker) }
  render(tree())
  const button = await review()
  fireEvent.click(button)
  await waitFor(() => expect(writes()).toHaveLength(1))
})

it('requires current capability and confirmed writable network for the review and confirmation', async () => {
  const view = render(tree({ user: { ...actor, adminAccess: { capabilities: ['nursing.task.manage'] } } }))
  expect(screen.queryByRole('button', { name: 'Review final discharge' })).not.toBeInTheDocument()
  view.rerender(tree())
  await review()
  view.rerender(tree({ networkProof: { ...network, decision: { ...network.decision, read_only: true } } }))
  expect(screen.queryByRole('button', { name: 'Finalize discharge', exact: true })).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})

it('handles a lost response by reading the exact current result without another write', async () => {
  finish = () => { current = { ...completed, cancellation_revision: 0 }; throw new TypeError('Synthetic lost response') }
  const onFinalized = vi.fn()
  render(tree({ onFinalized }))
  fireEvent.click(await review())
  await screen.findByText('Completion could not be confirmed. Check the current discharge status.')
  expect(screen.queryByRole('button', { name: 'Finalize discharge', exact: true })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Check current discharge' }))
  await screen.findByText('The current discharge is finalized.')
  expect(onFinalized).toHaveBeenCalledExactlyOnceWith(end)
  expect(writes()).toHaveLength(1)
})

it.each([undefined, 1])('keeps completion unconfirmed when status evidence has revision %s', async (cancellation_revision) => {
  finish = () => {
    current = { ...completed, cancellation_revision }
    throw new TypeError('Synthetic lost response')
  }
  const onFinalized = vi.fn()
  render(tree({ onFinalized }))
  fireEvent.click(await review())
  await screen.findByText('Completion could not be confirmed. Check the current discharge status.')
  fireEvent.click(screen.getByRole('button', { name: 'Check current discharge' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check current discharge' })).toBeEnabled())
  expect(screen.getByText('Completion could not be confirmed. Check the current discharge status.')).toBeInTheDocument()
  expect(onFinalized).not.toHaveBeenCalled()
  expect(writes()).toHaveLength(1)
})

it('rejects an otherwise cleared response belonging to another patient', async () => {
  current = { ...discharge, patient_id: '00000000-0000-4000-8000-000000000999' }
  render(tree())
  fireEvent.click(screen.getByRole('button', { name: 'Review final discharge' }))
  await screen.findByText('The current discharge details could not be confirmed. Refresh and review the discharge again.')
  expect(screen.queryByRole('button', { name: 'Finalize discharge', exact: true })).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})


it('makes reviewed finalization reachable from the shared discharge panel', async () => {
  render(tree({ panel: true }))
  const finalizationAction = await screen.findByRole('button', { name: 'Review final discharge' })
  expect(screen.getByRole('button', { name: 'Review discharge cancellation' })).toBeEnabled()
  fireEvent.click(finalizationAction)
  expect(await screen.findByRole('button', { name: 'Finalize discharge', exact: true })).toBeEnabled()
  expect(globalThis.fetch.mock.calls.some(([url]) => new URL(url).searchParams.get('admission_case_id') === admissionId)).toBe(true)
})

it('distinguishes open blocking work from advisory finance work and completed overrides', async () => {
  current = { ...discharge, blockers: [
    { blocker_type: 'discharge_summary', status: 'overridden', blocking: true },
    { blocker_type: 'nursing_release', status: 'pending', blocking: true },
    { blocker_type: 'billing_clearance', status: 'held', blocking: false },
  ] }
  render(tree({ panel: true }))
  expect(await screen.findByText('Blocking tasks open: 1')).toBeInTheDocument()
  expect(screen.getByText('Advisory tasks open: 1')).toBeInTheDocument()
  expect(screen.getByText('Discharge requested')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'nursing release: pending' })).toBeInTheDocument()
  expect(screen.queryByText(/ready for finalization/i)).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})
