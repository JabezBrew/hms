import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuthContext } from '@/lib/auth/AuthContext'
import { ModeledReadOnlyModeProvider } from '@/tests/networkClockModel'
import { DischargeCancellation } from './DischargeCancellation'

const sdk = vi.hoisted(() => ({ read: vi.fn(), cancel: vi.fn() }))
vi.mock('@/lib/api/v2/client', () => ({
  getV2ClientScopeKey: () => 'discharge-cancellation-test',
  subscribeV2ClientScope: () => () => {},
  v2ApiWithResponseValidation(validate) {
    async function validated(operation, ...args) {
      const response = await operation(...args)
      validate(response)
      return response
    }
    return {
      getDischargeCancellation: (...args) => validated(sdk.read, ...args),
      postDischargeCancel: (...args) => validated(sdk.cancel, ...args),
    }
  },
}))
vi.mock('@/shared/hooks/useScopedNotifications', () => ({
  useScopedNotifications: () => () => ({ isCurrent: () => true }),
}))

const ids = Array.from({ length: 6 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
const [caseId, admissionId, patientId, wardId, actorId, evidenceId] = ids
const actor = {
  id: actorId, facilityCode: 'HMS',
  adminAccess: { capabilities: ['admission.manage', 'patient.demographics.view'] },
  accessContext: { facility_id: wardId, active_profile: 'hospital', features: ['admissions'], patient_visibility: ['demographics'] },
}
const network = { confirmed: true, decision: { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 } }
const requested = {
  discharge_case_id: caseId, admission_case_id: admissionId, patient_id: patientId, ward_id: wardId,
  status: 'requested', can_cancel: true, cancellation_revision: 2, placement_revision: 6, evidence: null,
}
const cancelled = {
  ...requested, status: 'cancelled', can_cancel: false, cancellation_revision: 3, placement_revision: 7,
  evidence: {
    id: evidenceId, cancelled_at: '2026-11-10T09:00:00Z', cancelled_by_user_id: actorId,
    cancelled_by_current_user: true, reason: 'Synthetic reason',
  },
}
const oldRuntime = window.__HMS_RUNTIME_CONFIG__
let queryClient

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
  queryClient = new QueryClient()
  sdk.read.mockReset().mockResolvedValue({ data: requested })
  sdk.cancel.mockReset().mockResolvedValue({ data: { ...cancelled, id: caseId } })
})

afterEach(() => {
  queryClient.clear()
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime
})

function tree({ user = actor, networkProof = network, currentStatus = 'requested' } = {}) {
  return <AuthContext.Provider value={{ user }}>
    <ModeledReadOnlyModeProvider network={networkProof}>
      <QueryClientProvider client={queryClient}>
        <DischargeCancellation {...{ caseId, admissionId, patientId }} status={currentStatus} />
      </QueryClientProvider>
    </ModeledReadOnlyModeProvider>
  </AuthContext.Provider>
}

async function review() {
  fireEvent.click(screen.getByRole('button', { name: 'Review discharge cancellation' }))
  expect(screen.getByRole('alertdialog', { name: 'Discharge cancellation' })).toBeInTheDocument()
  return screen.findByRole('button', { name: 'Cancel discharge', exact: true })
}

it('reviews the exact discharge and commits the current revision and optional reason once', async () => {
  render(tree())
  expect(sdk.read).not.toHaveBeenCalled()
  const confirm = await review()
  expect(sdk.cancel).not.toHaveBeenCalled()
  expect(sdk.read).toHaveBeenCalledWith({ id: caseId }, { signal: expect.any(AbortSignal) })
  fireEvent.change(screen.getByRole('textbox', { name: 'Reason (optional)' }), { target: { value: ' Synthetic reason ' } })
  fireEvent.click(confirm)
  await screen.findByText('Discharge cancelled.')
  expect(sdk.read).toHaveBeenCalledTimes(2)
  expect(sdk.cancel).toHaveBeenCalledExactlyOnceWith({ id: caseId }, {
    reason: 'Synthetic reason', expected_cancellation_revision: 2, expected_placement_revision: 6,
  }, { signal: expect.any(AbortSignal) })
})

it.each(['cancellation_revision', 'placement_revision'])('refuses to submit when %s changes during review', async (field) => {
  sdk.read.mockResolvedValueOnce({ data: requested })
    .mockResolvedValueOnce({ data: { ...requested, [field]: requested[field] + 1 } })
  render(tree())
  fireEvent.click(await review())
  await screen.findByText('The discharge changed. Review its current status before trying again.')
  expect(sdk.cancel).not.toHaveBeenCalled()
})

it('requires current writable network, explicit authority, and exact requested status', async () => {
  const view = render(tree({ user: { ...actor, adminAccess: { capabilities: [] }, role: 'admin' } }))
  expect(screen.queryByRole('button', { name: 'Review discharge cancellation' })).not.toBeInTheDocument()
  view.rerender(tree({ currentStatus: 'completed' }))
  expect(screen.queryByRole('button', { name: 'Review discharge cancellation' })).not.toBeInTheDocument()
  view.rerender(tree())
  await review()
  view.rerender(tree({ networkProof: { ...network, decision: { ...network.decision, read_only: true } } }))
  expect(screen.queryByRole('button', { name: 'Cancel discharge', exact: true })).not.toBeInTheDocument()
  expect(sdk.cancel).not.toHaveBeenCalled()
})

it.each([true, false])('checks a lost result with exact evidence, same actor %s', async (sameActor) => {
  sdk.cancel.mockRejectedValueOnce(new TypeError('Synthetic lost response'))
  render(tree())
  const confirm = await review()
  fireEvent.change(screen.getByRole('textbox', { name: 'Reason (optional)' }), { target: { value: 'Synthetic reason' } })
  fireEvent.click(confirm)
  await screen.findByText('Cancellation could not be confirmed. Check the current discharge status.')
  sdk.read.mockResolvedValueOnce({ data: sameActor ? cancelled : {
    ...cancelled, evidence: { ...cancelled.evidence, cancelled_by_current_user: false, cancelled_by_user_id: wardId },
  } })
  fireEvent.click(screen.getByRole('button', { name: 'Check current discharge' }))
  await screen.findByText('This discharge is cancelled.')
  expect(Boolean(screen.queryByText('The saved cancellation matches your review.'))).toBe(sameActor)
  expect(sdk.cancel).toHaveBeenCalledTimes(1)
})

it('requires exact patient and admission matches before showing a cancellation form', async () => {
  sdk.read.mockResolvedValueOnce({ data: { ...requested, patient_id: evidenceId } })
  render(tree())
  fireEvent.click(screen.getByRole('button', { name: 'Review discharge cancellation' }))
  await screen.findByText('The current discharge could not be confirmed.')
  expect(screen.queryByRole('button', { name: 'Cancel discharge', exact: true })).not.toBeInTheDocument()
  expect(sdk.cancel).not.toHaveBeenCalled()
})
