import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import NursingRelease from './NursingRelease'

const { auth, access, getRelease, postRelease, clockCurrent, leaseCurrent } = vi.hoisted(() => ({
  auth: vi.fn(), access: vi.fn(), getRelease: vi.fn(), postRelease: vi.fn(),
  clockCurrent: vi.fn(), leaseCurrent: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ useAuth: auth }))
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: access }))
vi.mock('@/lib/api/v2/networkAccessGuard', () => ({ networkClockCurrent: clockCurrent }))
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: leaseCurrent }) }))
vi.mock('@/features/admissions/hooks/useAdmissionCaseQueries', () => ({ admissionCaseKeys: { detail: (...x) => ['admission', ...x] } }))
vi.mock('@/features/ward-board/hooks', () => ({ wardBoardKeys: { lists: () => ['ward-board', 'lists'] } }))
vi.mock('../hooks/useDischargeCaseQueries', () => ({ dischargeKeys: { detail: (...x) => ['discharge', ...x], lists: () => ['discharge', 'lists'] } }))
vi.mock('@/lib/api/v2/client', () => ({
  getV2ClientScopeKey: () => 'transport',
  subscribeV2ClientScope: () => () => {},
  v2ApiWithResponseValidation: (validate) => ({
    getAdmissionNursingRelease: async (...args) => {
      const response = await getRelease(...args)
      validate(response)
      return response
    },
    postDischargeNursingRelease: async (...args) => {
      const response = await postRelease(...args)
      validate(response)
      return response
    },
  }),
}))

const patient = '12000000-0000-4000-8000-000000000001'
const admission = '12000000-0000-4000-8000-000000000002'
const discharge = '12000000-0000-4000-8000-000000000003'
const ward = '12000000-0000-4000-8000-000000000004'
const otherWard = '12000000-0000-4000-8000-000000000005'
const pendingAdmission = { admission_id: admission, ward_id: ward, patient_id: patient, status: 'discharge_pending' }
const eligibleUser = {
  id: 'actor', adminAccess: { capabilities: ['nursing.task.manage'] },
  accessContext: { facility_id: 'facility', active_profile: 'profile', features: ['nursing'], patient_visibility: ['full_clinical'] },
}
const open = {
  discharge_case_id: discharge, admission_case_id: admission, patient_id: patient, ward_id: ward,
  discharge_status: 'requested', release_status: 'not_recorded', can_record: true,
  recorded_at: null, recorded_by_current_user: false, education: null, instructions: null,
}
const narratives = { education: 'Discussed home support.', instructions: 'Reviewed the care plan.' }
const recorded = {
  ...open, ...narratives, release_status: 'recorded', can_record: false,
  recorded_at: '2026-01-01T12:00:00Z', recorded_by_current_user: true,
}

function show({ initial = '/patients/synthetic/chronicle', admission: exactAdmission = pendingAdmission } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[initial]}>
    <NursingRelease admission={exactAdmission} patientId={patient} />
  </MemoryRouter></QueryClientProvider>)
  return { ...view, user: userEvent.setup() }
}

async function review(user) {
  await user.click(screen.getByRole('button', { name: 'Open nursing release' }))
  await user.type(await screen.findByLabelText('Patient and caregiver education'), ` ${narratives.education} `)
  await user.type(screen.getByLabelText('Discharge instructions'), narratives.instructions)
  await user.click(screen.getByRole('button', { name: 'Review release' }))
}

describe('Chronicle nursing release', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    auth.mockReturnValue({ user: eligibleUser })
    access.mockReturnValue({ canRead: true, canWrite: () => true, networkDecision: { policy_version: 1, classification: 'onsite' } })
    clockCurrent.mockReturnValue(true)
    leaseCurrent.mockReturnValue(true)
    getRelease.mockResolvedValue({ data: open })
    postRelease.mockResolvedValue({ data: { id: discharge, admission_case_id: admission, patient_id: patient, ward_id: ward } })
  })

  it('rechecks the exact scope, submits the reviewed education and instructions, and reads back the saved record', async () => {
    getRelease.mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: recorded })
    const { user } = show()
    expect(getRelease).not.toHaveBeenCalled()
    await review(user)
    expect(postRelease).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Record nursing release' }))
    expect(await screen.findByText('Nursing release recorded.')).toBeInTheDocument()
    expect(getRelease).toHaveBeenCalledTimes(3)
    expect(getRelease).toHaveBeenLastCalledWith({ id: admission }, { signal: expect.any(AbortSignal) })
    expect(postRelease).toHaveBeenCalledExactlyOnceWith({ id: discharge }, { ...narratives, expected_ward_id: ward }, { signal: expect.any(AbortSignal) })
  })

  it('conceals an unexpected ward at recheck and never posts the reviewed form', async () => {
    getRelease.mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: { ...open, ward_id: otherWard } })
    const { user } = show()
    await review(user)
    await user.click(screen.getByRole('button', { name: 'Record nursing release' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed')
    expect(postRelease).not.toHaveBeenCalled()
    expect(screen.queryByText(narratives.instructions)).not.toBeInTheDocument()
  })

  it('checks an uncertain response without resubmitting and distinguishes another actor’s record', async () => {
    postRelease.mockRejectedValue(new Error('Connection lost'))
    getRelease.mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: open })
      .mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: { ...recorded, recorded_by_current_user: false } })
    const { user } = show()
    await review(user)
    await user.click(screen.getByRole('button', { name: 'Record nursing release' }))
    await user.click(await screen.findByRole('button', { name: 'Check current nursing release' }))
    expect(await screen.findByText('The current record differs from your reviewed release.')).toBeInTheDocument()
    expect(screen.queryByText('Nursing release recorded.')).not.toBeInTheDocument()
    expect(postRelease).toHaveBeenCalledTimes(1)
  })

  it('confirms an uncertain write when the exact actor and both narratives match', async () => {
    postRelease.mockRejectedValue(new Error('Connection lost'))
    getRelease.mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: open }).mockResolvedValueOnce({ data: recorded })
    const { user } = show()
    await review(user)
    await user.click(screen.getByRole('button', { name: 'Record nursing release' }))
    expect(await screen.findByText('Nursing release recorded.')).toBeInTheDocument()
    expect(postRelease).toHaveBeenCalledTimes(1)
  })

  it('conceals a denied read and scopes a ward board link to the selected discharge', async () => {
    const initial = {
      pathname: '/patients/synthetic/chronicle', hash: '#nursing-release',
      state: { nursingRelease: { admissionId: admission, wardId: ward, caseId: discharge } },
    }
    const { user } = show({ initial })
    getRelease.mockRejectedValueOnce({ status: 403 })
    expect(screen.getByRole('heading', { name: 'Nursing release' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Open nursing release' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('check your access')
    getRelease.mockResolvedValueOnce({ data: { ...recorded, discharge_case_id: otherWard } })
    await user.click(screen.getByRole('button', { name: 'Refresh nursing release' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not be confirmed'))
    expect(screen.queryByText(narratives.instructions)).not.toBeInTheDocument()
    expect(postRelease).not.toHaveBeenCalled()
  })

  it('does not read on a summary grant or show form controls for an existing incomplete release', async () => {
    auth.mockReturnValueOnce({ user: { ...eligibleUser, accessContext: { ...eligibleUser.accessContext, patient_visibility: ['clinical_summary'] } } })
    const denied = show()
    expect(screen.queryByRole('heading', { name: 'Nursing release' })).not.toBeInTheDocument()
    expect(getRelease).not.toHaveBeenCalled()
    denied.unmount()
    getRelease.mockResolvedValueOnce({ data: { ...open, can_record: false, release_status: 'incomplete', education: narratives.education } })
    const { user } = show()
    await user.click(screen.getByRole('button', { name: 'Open nursing release' }))
    expect(await screen.findByText('Existing nursing release evidence is incomplete.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /record nursing release/i })).not.toBeInTheDocument()
  })

  it('conceals reviewed text and aborts the current read when the connection goes offline', async () => {
    const { user } = show()
    await review(user)
    expect(screen.getByText(narratives.instructions)).toBeInTheDocument()
    let signal
    getRelease.mockImplementationOnce((_target, options) => {
      signal = options.signal
      return new Promise(() => {})
    })
    await user.click(screen.getByRole('button', { name: 'Record nursing release' }))
    await waitFor(() => expect(signal).toBeDefined())
    try {
      act(() => window.dispatchEvent(new Event('offline')))
      expect(signal.aborted).toBe(true)
      expect(screen.queryByRole('heading', { name: 'Nursing release' })).not.toBeInTheDocument()
      expect(screen.queryByText(narratives.instructions)).not.toBeInTheDocument()
      expect(postRelease).not.toHaveBeenCalled()
    } finally {
      act(() => window.dispatchEvent(new Event('online')))
    }
    expect(screen.getByRole('button', { name: 'Open nursing release' })).toBeInTheDocument()
  })
})
