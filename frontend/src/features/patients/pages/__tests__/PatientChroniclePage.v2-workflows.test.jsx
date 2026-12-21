import { webcrypto } from 'node:crypto'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PatientChroniclePage from '../PatientChroniclePage'
import { SidebarProvider } from '@/components/ui/sidebar'
import { ModeledReadOnlyModeProvider as ReadOnlyModeProvider } from '@/tests/networkClockModel'
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client'
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { activateWriteUncertainty } from '@/lib/api/v2/writeUncertainty'
import { authorizationIdentity } from '@/shared/lib/authorizationScope'
import { inputDigest, redactedIntent } from '@/features/referrals/consultations/model'
import { actorId, at, context as consultationContext, facilityId, link, linked, patientId, referralId, selected } from '@/features/referrals/consultations/__tests__/fixtures'
import { createClockHarness, json as clockJson } from '@/features/laboratory/ordered-definition/__tests__/clockHarness'
import { buildChronicleWorkspaceProps, canMountChronicleWorkspace } from '../../chronicle/workspaceRegistry'

const authState = vi.hoisted(() => ({ user: null }));
const realHookState = vi.hoisted(() => ({ enabled: false, hero: false }));
let realChronicleHarness;
const patientHookState = vi.hoisted(() => ({
  data: {
    id: 'patient-1',
    name: 'Ama Mensah',
    access: { clinical: true },
    current_admission_id: 'admission-1',
    local_data: {
      id: 'patient-1',
      medical_record_number: 'MRN-001',
      current_admission_id: 'admission-1',
    },
  },
}))

const chronicleHookState = vi.hoisted(() => ({
  calls: [],
  data: {
    active_medications: [],
    allergies: [],
    active_encounter: {
      id: 'encounter-1',
      admission_id: 'admission-1',
    },
  },
}))

const chronicleStartupState = vi.hoisted(() => ({
  calls: [],
  data: {
    patient: {
      id: 'patient-1',
      name: 'Ama Mensah',
      local_data: {
        id: 'patient-1',
        medical_record_number: 'MRN-001',
      },
    },
    active_medications: [],
    allergies: [],
    problems: [],
    lab_results: [],
    active_encounter: {
      id: 'encounter-1',
      admission_id: 'admission-1',
      encounter_type: 'inpatient',
      status: 'in-progress',
    },
    active_admission: {
      admission_id: 'admission-1',
      ward_id: 'ward-1',
      ward_name: 'Ward A',
      bed_code: 'B1',
    },
    timeline: {
      results: [],
      has_next: false,
      next_cursor: null,
      page_size: 20,
      count: 0,
    },
  },
  error: null,
}))

const timelineHookState = vi.hoisted(() => ({
  calls: [],
  entries: [],
  totalCount: 0,
  returnNoDataWhenDisabled: false,
}))

const workspaceHostState = vi.hoisted(() => ({
  lastProps: null,
}))

const summarySidebarState = vi.hoisted(() => ({
  lastProps: null,
}))

vi.mock('@/features/patients/hooks/usePatientQueries', async importOriginal => {
  const actual = await importOriginal()
  const useSyntheticPatient = () => ({ data: patientHookState.data, isLoading: false, error: null, refetch: vi.fn() })
  function useSyntheticStartup(patientId, params, options) {
    const [, refresh] = useState(0)
    chronicleStartupState.force = () => refresh(value => value + 1)
    chronicleStartupState.calls.push({ patientId, params, options })
    if (chronicleStartupState.calls.length > 100) throw new Error('Synthetic bounded render diagnostic')
    return { data: chronicleStartupState.data, isLoading: false, error: chronicleStartupState.error,
      refetch: async () => { const result = await chronicleStartupState.refetch?.(); refresh(value => value + 1); return result } }
  }
  const useSyntheticTimeline = (_patientId, _params, options) => ({
    data: options?.enabled === false && timelineHookState.returnNoDataWhenDisabled ? undefined
      : { pages: [{ results: timelineHookState.entries, count: timelineHookState.totalCount || timelineHookState.entries.length }] },
    fetchNextPage: vi.fn(), hasNextPage: false, isFetchingNextPage: false, isLoading: false, refetch: vi.fn(),
  })
  // The implementation is selected before mounting and remains fixed for that
  // mounted tree. The single seed test uses genuine producers and admission.
  return {
    ...actual,
    patientKeys: { detail: id => ['patients', 'detail', id],
      chronicleTimeline: (id, params = {}) => ['patients', 'detail', id, 'chronicle', 'timeline', params] },
    usePatient: (...args) => {
      const useSelectedPatient = realHookState.enabled ? actual.usePatient : useSyntheticPatient
      return useSelectedPatient(...args)
    },
    usePatientChronicleStartup: (patientId, params, options) => {
      if (realHookState.enabled) chronicleStartupState.calls.push({ patientId, params, options })
      const useSelectedStartup = realHookState.enabled ? actual.usePatientChronicleStartup : useSyntheticStartup
      return useSelectedStartup(patientId, params, options)
    },
    usePatientChronicleTimeline: (patientId, params, options) => {
      timelineHookState.calls.push({ patientId, params, options })
      const useSelectedTimeline = realHookState.enabled ? actual.usePatientChronicleTimeline : useSyntheticTimeline
      const query = useSelectedTimeline(patientId, params, options)
      // Restrict the display seam only after the real hook validates the seed.
      // Its provider, clock, patient/filter ownership and admission stay real.
      return realHookState.enabled && query.initialPageAdmitted && timelineHookState.returnNoDataWhenDisabled
        ? { ...query, data: undefined } : query
    },
  }
})

vi.mock('@/lib/auth', async () => {
  const { useAuth } = await import('@/lib/auth/AuthContext')
  const useSyntheticAuth = () => ({ user: authState.user })
  return { useAuth: () => {
    const useSelectedAuth = realHookState.enabled ? useAuth : useSyntheticAuth
    return useSelectedAuth()
  } }
})

vi.mock('@/hooks/useTimelineQueries', () => ({
  usePatientTimeline: () => ({
    data: { pages: [{ results: [] }] },
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
  flattenTimelinePages: (data) => data?.pages?.flatMap((page) => page.results || []) || [],
  getTimelineTotalCount: (data) => data?.pages?.[0]?.count || 0,
  useInvalidateTimeline: () => vi.fn(),
  invalidatePatientTimelineQueries: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({
  usePatientEncounters: () => ({
    data: [{
      id: 'encounter-1',
      admission_id: 'admission-1',
      encounter_type: 'inpatient',
      status: 'in-progress',
    }],
    isLoading: false,
    refetch: vi.fn(),
  }),
}))

vi.mock('@/hooks/useChronicleContext', () => ({
  useChronicleContext: (patientId, options) => {
    chronicleHookState.calls.push({ patientId, options })
    return {
      data: chronicleHookState.data,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }
  },
}))

vi.mock('@/features/billing/hooks', () => ({
  usePatientInsurance: () => ({ data: { results: [] } }),
}))

vi.mock('@/hooks/useSystemQueries', () => ({
  useSystemCapabilities: () => ({
    data: {
      features: {
        patient_chronicle: true,
        wards: true,
        inpatient_admissions: true,
        nursing_workflows: true,
        ward_task_board: true,
        discharge_workflows: true,
      },
    },
  }),
}))

const wardContext = vi.hoisted(() => vi.fn())
vi.mock('@/features/ward-board/hooks', () => ({
  useWardBoardContext: wardContext,
  useWardBoard: () => ({ isFetchedAfterMount: true, data: { results: [] } }),
}))

vi.mock('@/components/chronicle/PatientIdentityHero', async (importOriginal) => {
  const { default: Hero } = await importOriginal()
  return {
    default: (props) => {
      if (realHookState.hero) return <Hero {...props} />
      const { accessControls, onAskChronicle, onStartWardRound, onStartDischarge, onAddNote, onPreviewNoteTemplate, onRecordVitals, onPrescribe, onShareRecord, onReceiveRecord, onOrderLabs } = props
      return (
        <div>
          {accessControls}
          <span data-testid="ask-chronicle-action">{String(Boolean(onAskChronicle))}</span>
          <span data-testid="ward-round-action">{String(Boolean(onStartWardRound))}</span>
          <span data-testid="preview-template-action">{String(Boolean(onPreviewNoteTemplate))}</span>
          {onAddNote && <button type="button" onClick={onAddNote}>Add Note</button>}
          <span data-testid="note-action">{String(Boolean(onAddNote))}</span>
          <span data-testid="vitals-action">{String(Boolean(onRecordVitals))}</span>
          <span data-testid="prescribe-action">{String(Boolean(onPrescribe))}</span>
          {onOrderLabs && <button type="button" onClick={onOrderLabs}>Order labs</button>}
          <span data-testid="discharge-action">{String(Boolean(onStartDischarge))}</span>
          <span data-testid="share-record-action">{String(Boolean(onShareRecord))}</span>
          <span data-testid="receive-record-action">{String(Boolean(onReceiveRecord))}</span>
        </div>
      )
    },
  }
})

vi.mock('@/features/patients/components/ChronicleWorkspaceHost', () => ({
  default: (props) => {
    workspaceHostState.lastProps = props
    return <div data-testid="active-workspace">{props.activeWorkspace || 'none'}</div>
  },
}))

vi.mock('@/components/chronicle/ClinicalSummarySidebar', () => ({
  default: (props) => {
    summarySidebarState.lastProps = props
    return (
      <div
        data-testid="clinical-summary"
        className={props.className}
        style={props.style}
      >
        Clinical summary
      </div>
    )
  },
}))

vi.mock('@/components/chronicle/TimelineEntry', () => ({
  default: ({ entry }) => <div>Timeline entry<span>{entry.title}</span></div>,
}))

vi.mock('@/components/chronicle/BreakGlassDialog', () => ({
  default: () => null,
}))

vi.mock('@/features/discharge/components/DischargeCasePanel', () => ({
  DischargeCasePanel: () => <div>Discharge case panel</div>,
}))

vi.mock('@/features/problems', () => ({
  ProblemListSidebar: () => <div>Problem list</div>,
}))

vi.mock('@/features/patients/chronicle/workspaceRegistry', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    prefetchChronicleWorkspaceResources: vi.fn(),
  }
})

vi.mock('@/features/onboarding', () => ({
  emitOnboardingEvent: vi.fn(),
}))

vi.mock('@/shared/hooks/usePageMeta', () => ({
  usePageMeta: () => null,
}))

vi.mock('@/hooks/use-debounce', () => ({
  useDebounce: (value) => value,
}))

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => false,
}))

function RouteCommandProbe() { const { search } = useLocation(); return <div data-testid="route-action-consumed">{['action', 'wardRound', 'mode'].some(key => new URLSearchParams(search).has(key)) ? 'pending' : 'consumed'}</div>; }

function renderPage(initialEntry = '/patients/patient-1/chronicle', harness) {
  const page = <SidebarProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <RouteCommandProbe />
          <Routes>
            <Route path="/patients/:id" element={<PatientChroniclePage />} />
            <Route path="/patients/:id/chronicle" element={<PatientChroniclePage />} />
          </Routes>
        </MemoryRouter>
      </SidebarProvider>
  if (harness) return render(page, { wrapper: harness.Wrapper })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ReadOnlyModeProvider network={{ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } }}>
        {page}
      </ReadOnlyModeProvider>
    </QueryClientProvider>
  )
}

describe('PatientChroniclePage Rust V2 workflow guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    realHookState.enabled = false
    realHookState.hero = false
    realChronicleHarness = null
    authState.user = { id: 'synthetic-clinician', role: 'admin', user_type: 'doctor', facilityCode: 'HMS', adminAccess: { capabilities: ['clinical_documentation.view', 'clinical_documentation.manage', 'nursing.task.manage'] }, accessContext: { facility_id: 'synthetic-facility', active_profile: 'hospital', session_version: 1, permission_version: 1, features: ['encounters', 'nursing'], patient_visibility: ['demographics', 'clinical_summary', 'full_clinical'] } }
    chronicleHookState.calls = []
    chronicleStartupState.calls = []
    timelineHookState.calls = []
    timelineHookState.entries = []
    timelineHookState.totalCount = 0
    timelineHookState.returnNoDataWhenDisabled = false
    chronicleHookState.data = {
      active_medications: [],
      allergies: [],
      active_encounter: {
        id: 'encounter-1',
        admission_id: 'admission-1',
      },
    }
    chronicleStartupState.data = {
      permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
      patient: {
        id: 'patient-1',
        name: 'Ama Mensah',
        local_data: {
          id: 'patient-1',
          medical_record_number: 'MRN-001',
        },
      },
      active_medications: [],
      allergies: [],
      problems: [],
      lab_results: [],
      active_encounter: {
        id: 'encounter-1',
        admission_id: 'admission-1',
        encounter_type: 'inpatient',
        status: 'in-progress',
      },
      active_admission: {
        admission_id: 'admission-1',
        ward_id: 'ward-1',
        ward_name: 'Ward A',
        bed_code: 'B1',
      },
      timeline: {
        results: [],
        has_next: false,
        next_cursor: null,
        page_size: 20,
        count: 0,
      },
    }
    chronicleStartupState.error = null
    chronicleStartupState.refetch = null
    workspaceHostState.lastProps = null
    summarySidebarState.lastProps = null
    patientHookState.data = {
      id: 'patient-1',
      name: 'Ama Mensah',
      access: { clinical: true },
      current_admission_id: 'admission-1',
      local_data: {
        id: 'patient-1',
        medical_record_number: 'MRN-001',
        current_admission_id: 'admission-1',
      },
    }
  })

  afterEach(() => {
    cleanup()
    realChronicleHarness?.dispose()
    realHookState.enabled = false
    delete window.__HMS_RUNTIME_CONFIG__
  })

  it('switches the authorized ward list to a picker only while the composer is open', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    authState.user.adminAccess.capabilities.push('ward.view', 'patient.demographics.view')
    authState.user.accessContext.features.push('wards')
    wardContext.mockReturnValue({ isFetchedAfterMount: true, data: {
      assigned_wards: [{ ward_id: 'ward-1', ward_name: 'Assigned unit' }],
    } })
    const events = userEvent.setup()
    renderPage()
    expect(await screen.findByRole('navigation', { name: 'Ward patients' })).toBeInTheDocument()
    await events.click(screen.getByRole('button', { name: 'Add Note' }))
    expect(screen.queryByRole('navigation', { name: 'Ward patients' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Assigned unit' })).toBeInTheDocument()
    expect(workspaceHostState.lastProps.activeWorkspace).toBe('note')
    expect(workspaceHostState.lastProps.workspaceContext.noteChart).toBeTruthy()
    expect(screen.getByTestId('clinical-summary')).toBeInTheDocument()
    act(() => workspaceHostState.lastProps.workspaceContext.onClose())
    expect(await screen.findByRole('navigation', { name: 'Ward patients' })).toBeInTheDocument()
  })

  it('keeps the editor mounted and restores the mobile reference position on return', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const events = userEvent.setup()
    renderPage()
    await events.click(await screen.findByRole('button', { name: 'Add Note' }))
    const original = Object.getOwnPropertyDescriptor(document, 'scrollingElement')
    const page = { scrollTop: 480 }
    const media = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true })
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: page })
    try {
      act(() => workspaceHostState.lastProps.workspaceContext.noteChart.onViewChart())
      const back = screen.getByRole('button', { name: 'Return to draft' })
      expect(back.parentElement).toHaveTextContent(patientHookState.data.name)
      await events.click(back)
      expect(workspaceHostState.lastProps.activeWorkspace).toBe('note')
      expect(screen.queryByRole('button', { name: 'Return to draft' })).toBeNull()
      page.scrollTop = 0
      act(() => workspaceHostState.lastProps.workspaceContext.noteChart.onViewChart())
      expect(page.scrollTop).toBe(480)
    } finally {
      media.mockRestore()
      if (original) Object.defineProperty(document, 'scrollingElement', original)
      else delete document.scrollingElement
    }
  })

  it('avoids ward reads on summary-only access even if the clinician can view wards', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    authState.user.adminAccess.capabilities.push('ward.view', 'patient.demographics.view')
    authState.user.accessContext.features.push('wards')
    chronicleStartupState.data.permissions = { can_view_full_clinical: false }
    renderPage()
    await screen.findByTestId('clinical-summary')
    expect(wardContext).not.toHaveBeenCalled()
    expect(workspaceHostState.lastProps.workspaceContext.noteChart).toBeNull()
  })

  it('selects the visit linked to the selected ward admission even with a newer active visit', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const startup = chronicleStartupState.data
    startup.active_admission = { ...startup.active_admission, patient_id: 'patient-1', encounter_id: 'ward-visit' }
    startup.encounters = [{ ...startup.active_encounter, patient_id: 'patient-1', id: 'ward-visit' }]
    startup.active_encounter = { id: 'newer-visit', status: 'in-progress', encounter_type: 'outpatient' }
    renderPage('/patients/patient-1/chronicle?wardAdmission=admission-1')
    await screen.findByTestId('clinical-summary')
    expect(workspaceHostState.lastProps.workspaceContext).toMatchObject({
      selectedEncounterId: 'ward-visit', selectedAdmissionId: 'admission-1',
    })
  })

  it('withholds chart actions on a stale ward selection', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    renderPage('/patients/patient-1/chronicle?wardAdmission=prior-admission')
    expect(await screen.findByText(/ward admission and active visit could not be matched/)).toBeInTheDocument()
    expect(screen.queryByTestId('note-action')).not.toBeInTheDocument()
    expect(workspaceHostState.lastProps).toBeNull()
  })

  it('withholds retired Ward Round and standalone discharge actions in Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

    renderPage()

    expect(screen.getByTestId('ward-round-action')).toHaveTextContent('false')
    expect(screen.getByTestId('discharge-action')).toHaveTextContent('false')
  })

  it('does not expose the intentionally deferred Chronicle copilot action in Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

    renderPage()

    expect(screen.getByTestId('ask-chronicle-action')).toHaveTextContent('false')
  })

  it.each(['rust-v2', 'django'])('offers record exchange actions only on the legacy Chronicle (%s)', async (apiMode) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode };
    chronicleStartupState.data.permissions = { can_view_full_clinical: true };
    renderPage();
    const expected = String(apiMode === 'django');
    expect(await screen.findByTestId('share-record-action')).toHaveTextContent(expected);
    expect(screen.getByTestId('receive-record-action')).toHaveTextContent(expected);
  });

  it('lets the summary use the remaining chart space without making short timelines taller', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

    renderPage()

    const summary = await screen.findByTestId('clinical-summary')
    const summaryBoundary = summary.parentElement
    const summaryColumn = summaryBoundary?.parentElement
    const chronicleRow = summaryColumn?.parentElement
    const chroniclePage = chronicleRow?.parentElement

    expect(summaryBoundary).toHaveClass('lg:sticky', 'chronicle-sticky-pane')
    expect(summaryColumn).toHaveClass('lg:self-stretch', 'lg:[contain:size]', 'bg-sidebar', 'border-r', 'border-border')
    expect(chronicleRow).toHaveClass('lg:grow', 'overflow-x-clip')
    expect(chronicleRow).not.toHaveClass('overflow-x-hidden')
    expect(chroniclePage).toHaveClass('overflow-x-clip')
    expect(chroniclePage).not.toHaveClass('overflow-x-hidden')
    expect(summarySidebarState.lastProps.style?.maxHeight).toBeUndefined()
  })

  it('accounts for the visible patient header before the summary reaches its sticky position', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    renderPage()
    const pane = (await screen.findByTestId('clinical-summary')).parentElement
    const column = pane.parentElement
    const bounds = vi.spyOn(column, 'getBoundingClientRect')
    try {
      bounds.mockReturnValue({ top: 243 })
      window.dispatchEvent(new Event('resize'))
      expect(pane.style.getPropertyValue('--summary-top')).toBe('243px')
      bounds.mockReturnValue({ top: 158 })
      window.dispatchEvent(new Event('scroll'))
      expect(pane.style.getPropertyValue('--summary-top')).toBe('158px')
      bounds.mockReturnValue({ top: -40 })
      window.dispatchEvent(new Event('scroll'))
      expect(pane.style.getPropertyValue('--summary-top')).toBe('0px')
    } finally {
      bounds.mockRestore()
    }
  })

  it('allows Rust V2 clinical reads when the legacy access envelope is absent', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    patientHookState.data = {
      id: 'patient-1',
      name: 'Ama Mensah',
      local_data: {
        id: 'patient-1',
        medical_record_number: 'MRN-001',
      },
    }

    renderPage()

    expect(chronicleStartupState.calls.at(-1)).toEqual(
      expect.objectContaining({
        patientId: 'patient-1',
        options: expect.objectContaining({ enabled: true }),
      }),
    )
    expect(chronicleHookState.calls.at(-1)).toEqual(
      expect.objectContaining({
        patientId: 'patient-1',
        options: expect.objectContaining({ enabled: false }),
      }),
    )
  })

  it('threads the Rust V2 active admission into Chronicle workspace patient context', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    patientHookState.data = {
      id: 'patient-1',
      name: 'Ama Mensah',
      local_data: {
        id: 'patient-1',
        medical_record_number: 'MRN-001',
      },
    }
    chronicleStartupState.data = {
      permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
      ...chronicleStartupState.data,
      active_admission: {
        admission_id: 'admission-v2',
        ward_id: 'ward-v2',
        ward_name: 'V2 Ward',
        bed_code: 'B12',
      },
      active_context: {
        admission: {
          admission_id: 'admission-v2',
          ward_id: 'ward-v2',
          ward_name: 'V2 Ward',
          bed_code: 'B12',
        },
      },
      patient: {
        id: 'patient-1',
        name: 'Ama Mensah',
        local_data: {
          id: 'patient-1',
          medical_record_number: 'MRN-001',
        },
      },
    }

    renderPage('/patients/patient-1/chronicle?action=add_prescription')

    await waitFor(() => {
      expect(screen.getByTestId('active-workspace')).toHaveTextContent('prescription')
    })
    expect(workspaceHostState.lastProps.workspaceContext.patient.local_data).toEqual(
      expect.objectContaining({
        current_admission_id: 'admission-v2',
        current_ward_id: 'ward-v2',
        current_ward: 'V2 Ward',
        current_bed: 'B12',
      }),
    )
  })

  it.each(['action=ward_round', 'mode=ward-round', 'wardRound=true', 'mode=ward-round&action=add_note'])(
    'ignores retired links without starting any workflow (%s)', async query => {
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

      renderPage('/patients/patient-1/chronicle?' + query)

      await waitFor(() => expect(screen.getByTestId('route-action-consumed')).toHaveTextContent('consumed'))
      expect(screen.getByTestId('ward-round-action')).toHaveTextContent('false')
      expect(screen.getByTestId('note-action')).toHaveTextContent('true')
      expect(screen.getByTestId('active-workspace')).toHaveTextContent('none')
    },
  )

  it('passes recent vitals and lab results as separate sidebar sections', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    chronicleStartupState.data = {
      permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
      ...chronicleStartupState.data,
      latest_vitals: {
        id: 'vitals-1',
        recorded_at: '2026-05-12T08:40:00Z',
        temperature: '37.2',
        heart_rate: '88',
      },
      lab_results: [{
        id: 'lab-1',
        test_name: 'WBC',
        value: '6.1',
        unit: '10^9/L',
        entered_at: '2026-05-12T09:10:00Z',
      }],
    }

    renderPage()

    await waitFor(() => {
      expect(summarySidebarState.lastProps?.vitals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Temp', value: '37.2' }),
          expect.objectContaining({ name: 'HR', value: '88' }),
        ]),
      )
    })
    expect(summarySidebarState.lastProps.labResults).toEqual([
      expect.objectContaining({ name: 'WBC', value: '6.1' }),
    ])
    expect(summarySidebarState.lastProps.vitals).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'WBC' })]),
    )
  })

  it('fetches the authoritative Rust timeline when the startup all-history seed is empty', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    chronicleStartupState.data = {
      permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
      ...chronicleStartupState.data,
      timeline: {
        results: [],
        has_next: false,
        next_cursor: null,
        page_size: 20,
        count: 0,
      },
    }

    renderPage()

    expect(timelineHookState.calls.at(-1)).toEqual(
      expect.objectContaining({
        patientId: 'patient-1',
        params: expect.objectContaining({
          type: 'all',
          limit: 20,
          encounterId: 'encounter-1',
        }),
        options: expect.objectContaining({
          enabled: true,
          initialPage: undefined,
        }),
      }),
    )
  })

  it('defaults Rust V2 Chronicle timeline scope to the current visit', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

    renderPage()

    expect(timelineHookState.calls.at(-1)).toEqual(
      expect.objectContaining({
        params: expect.objectContaining({
          encounterId: 'encounter-1',
        }),
      }),
    )
    expect(await screen.findByText(/Focused on Current visit/)).toBeInTheDocument()
  })

  it('renders the admitted Rust startup seed with a further page available and no timeline HTTP read', async () => {
    realHookState.enabled = true
    timelineHookState.returnNoDataWhenDisabled = true
    const entries = Array.from({ length: 20 }, (_, index) => ({
          id: `problem-${index + 1}`,
          type: 'problem',
          entry_type: 'problem',
          title: 'Hypertension',
          content: 'Hypertension',
          timestamp: '2026-05-12T09:00:00Z',
          data: { name: 'Hypertension' },
        }))
    realChronicleHarness = await createClockHarness(url => {
      if (!new URL(url).pathname.endsWith('/chronicle')) throw new Error('Unexpected synthetic route category')
      return clockJson({ patient: { id: 'patient-1', patient_code: 'SYNTHETIC', display_name: 'Synthetic patient' },
        permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
        active_context: {}, active_medications: [], lab_results: [], summaries: { labs: [] },
        timeline: { data: entries, page: { limit: 20, has_next: true, next_cursor: 'cursor-2' } } })
    })

    renderPage('/patients/patient-1/chronicle?visit=all', realChronicleHarness)
    expect((await screen.findAllByText('Timeline entry'))[0]).toBeInTheDocument()

    expect(timelineHookState.calls.at(-1)).toEqual(
      expect.objectContaining({
        patientId: 'patient-1',
        params: expect.objectContaining({
          encounterId: undefined,
        }),
        options: expect.objectContaining({
          enabled: true,
          suppressInitialFetch: true,
          initialPage: expect.objectContaining({
            results: expect.arrayContaining([
              expect.objectContaining({ id: 'problem-1' }),
            ]),
          }),
        }),
      }),
    )
    expect(timelineHookState.calls.at(-1).options.initialPage.results).toHaveLength(20)
    expect(timelineHookState.calls.at(-1).options.initialPage.has_next).toBe(true)
    expect(timelineHookState.calls.at(-1).options.initialPage.next_cursor).toBe('cursor-2')
    const timelineHeading = screen.getByRole('heading', { name: 'Clinical Chronicle' })
    expect(within(timelineHeading.parentElement).getByText('20 shown')).toBeInTheDocument()
    expect(realChronicleHarness.fetchMock.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/chronicle/timeline'))).toHaveLength(0)
  })

  it.each(['encounter-2', 'all'])('keeps new orders and notes on the current admission while reading %s', async (visit) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    chronicleStartupState.data = {
      ...chronicleStartupState.data,
      permissions: { ...chronicleStartupState.data.permissions, can_order_labs: true },
      active_admission: { ...chronicleStartupState.data.active_admission, patient_id: 'patient-1', encounter_id: 'encounter-1' },
      encounters: [
        { ...chronicleStartupState.data.active_encounter, patient_id: 'patient-1' },
        { id: 'encounter-2', encounter_type: 'outpatient', status: 'completed', started_at: '2026-03-21T09:00:00Z' },
      ],
    }
    const user = userEvent.setup()
    renderPage(`/patients/patient-1/chronicle?visit=${visit}`)
    await screen.findByTestId('active-workspace')
    await user.click(screen.getByRole('button', { name: 'Order labs' }))
    await waitFor(() => expect(screen.getByTestId('active-workspace')).toHaveTextContent('labs'))
    const { workspaceContext } = workspaceHostState.lastProps
    expect(workspaceContext.activeEncounter.id).toBe('encounter-1')
    const { encounter } = buildChronicleWorkspaceProps('labs', workspaceContext)
    expect(encounter?.id).toBe('encounter-1')
    const draft = buildChronicleWorkspaceProps('note', workspaceContext)
    expect(draft.encounter.id).toBe('encounter-1')
    expect(draft.admissionId).toBe('admission-1')
    expect(draft.noteChart.visitLabel).toContain('Current visit')
  })

  it.each(['fluids', 'vitals'])('keeps %s on the opened admission as history changes and withdraws it on linkage loss', async workspace => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const earlier = { id: 'prior', patient_id: 'patient-1', admission_id: 'earlier', status: workspace === 'vitals' ? 'in-progress' : 'completed' }
    const expected = workspace === 'fluids' ? { admission: { id: 'earlier' } } : { encounter: earlier, admissionId: 'earlier' }
    const current = { ...chronicleStartupState.data.active_encounter, patient_id: 'patient-1' }
    chronicleStartupState.data.encounters = [current, earlier]
    const user = userEvent.setup()
    renderPage('/patients/patient-1/chronicle?visit=prior&action=' + workspace)
    await waitFor(() => expect(screen.getByTestId('active-workspace')).toHaveTextContent(workspace))
    const context = () => workspaceHostState.lastProps.workspaceContext
    expect(buildChronicleWorkspaceProps(workspace, context())).toMatchObject(expected)
    await user.click(await screen.findByRole('button', { name: 'All history' }))
    expect(screen.getByRole('combobox', { name: 'Visit focus' })).toHaveTextContent('All history')
    expect(buildChronicleWorkspaceProps(workspace, context())).toMatchObject(expected)
    const updated = { ...earlier, placement_revision: 7 }
    chronicleStartupState.data = { ...chronicleStartupState.data, encounters: [current, updated] }
    act(() => chronicleStartupState.force())
    expect(context().selectedPlacementRevision).toBe(7)
    expect(canMountChronicleWorkspace(workspace, context())).toBe(true)
    if (workspace === 'vitals') {
      chronicleStartupState.data = { ...chronicleStartupState.data, encounters: [current, { ...updated, status: 'completed' }] }
      act(() => chronicleStartupState.force())
      expect(canMountChronicleWorkspace(workspace, context())).toBe(false)
    }
    chronicleStartupState.data = { ...chronicleStartupState.data, encounters: [current] }
    act(() => chronicleStartupState.force())
    expect(canMountChronicleWorkspace(workspace, context())).toBe(false)
  })

  it.each(['completed', 'ambiguous'])('prevents direct and beside-draft orders for a rejected %s visit', async reason => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const startup = chronicleStartupState.data
    startup.permissions.can_order_labs = true
    startup.active_encounter = {
      ...startup.active_encounter, patient_id: 'patient-1', admission_id: null,
      status: reason === 'completed' ? 'completed' : 'in-progress',
      admission_link_ambiguous: reason === 'ambiguous',
    }
    startup.active_admission = null
    renderPage()
    const user = userEvent.setup()
    await screen.findByTestId('active-workspace')
    await user.click(screen.getByRole('button', { name: 'Order labs' }))
    expect(workspaceHostState.lastProps.activeWorkspace).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Add Note' }))
    expect(workspaceHostState.lastProps.activeWorkspace).toBe('note')
    act(() => workspaceHostState.lastProps.workspaceContext.noteChart.onOrderLabs())
    expect(workspaceHostState.lastProps.workspaceContext.noteOrder).toBeNull()
    expect(canMountChronicleWorkspace('labs', workspaceHostState.lastProps.workspaceContext)).toBe(false)
    expect(workspaceHostState.lastProps.activeWorkspace).toBe('note')
  })

  it.each(['labs', 'prescription'])(
    'binds %s to the authorized current visit and refuses to follow a changed active admission',
    async workspace => {
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
      const startup = chronicleStartupState.data
      startup.permissions.can_order_labs = true
      const earlier = { id: 'prior', patient_id: 'patient-1', admission_id: 'earlier', status: 'completed' }
      const current = { ...startup.active_encounter, patient_id: 'patient-1' }
      startup.encounters = [current, earlier]
      startup.active_admission = { ...startup.active_admission, patient_id: 'patient-1', encounter_id: current.id }
      const action = workspace === 'prescription' ? '&action=add_prescription' : ''
      renderPage('/patients/patient-1/chronicle?visit=prior' + action)
      if (workspace === 'labs') await userEvent.setup().click(await screen.findByRole('button', { name: 'Order labs' }))
      await waitFor(() => expect(screen.getByTestId('active-workspace')).toHaveTextContent(workspace))
      const context = () => workspaceHostState.lastProps.workspaceContext
      expect(canMountChronicleWorkspace(workspace, context())).toBe(true)
      const props = buildChronicleWorkspaceProps(workspace, context())
      expect(props.encounter.id).toBe(current.id)
      const next = { ...current, id: 'changed', admission_id: 'different' }
      chronicleStartupState.data = {
        ...startup, encounters: [next, earlier], active_encounter: next,
        active_admission: { ...startup.active_admission, admission_id: next.admission_id, encounter_id: next.id },
      }
      act(() => chronicleStartupState.force())
      expect(canMountChronicleWorkspace(workspace, context())).toBe(false)
    },
  )

  it('uses the Rust startup encounter list for documented visit focus options', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    chronicleStartupState.data = {
      permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
      ...chronicleStartupState.data,
      encounters: [
        {
          id: 'encounter-1',
          admission_id: 'admission-1',
          encounter_type: 'inpatient',
          status: 'in-progress',
          started_at: '2026-05-20T08:00:00Z',
        },
        {
          id: 'encounter-2',
          encounter_type: 'outpatient',
          status: 'completed',
          started_at: '2026-03-21T09:00:00Z',
          ended_at: '2026-03-21T10:00:00Z',
        },
      ],
    }

    renderPage('/patients/patient-1/chronicle?visit=encounter-2')

    expect(timelineHookState.calls.at(-1)).toEqual(
      expect.objectContaining({
        params: expect.objectContaining({
          encounterId: 'encounter-2',
        }),
      }),
    )
    expect(await screen.findByText(/Focused on Outpatient visit - Mar 21, 2026/)).toBeInTheDocument()
  })

  it('does not invent a visit start from the first event when no encounter date is recorded', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    timelineHookState.entries = [{
      id: 'note-1',
      type: 'progress_note',
      entry_type: 'note',
      encounter_id: 'encounter-1',
      title: 'Morning review',
      timestamp: '2026-05-12T09:00:00Z',
      data: { assessment: 'Stable overnight' },
    }]
    timelineHookState.totalCount = 1

    renderPage()

    expect(await screen.findByText('Morning review')).toBeInTheDocument()
    expect(screen.getByText('Unknown date')).toBeInTheDocument()
  })

  it('keeps all-history interleaved even when a different visit has the newest entry', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    chronicleStartupState.data = {
      permissions: { can_view_full_clinical: true, can_add_note: true, can_record_vitals: true, can_prescribe: true },
      ...chronicleStartupState.data,
      encounters: [
        {
          id: 'encounter-1',
          admission_id: 'admission-1',
          encounter_type: 'inpatient',
          status: 'in-progress',
          started_at: '2026-05-20T08:00:00Z',
        },
        {
          id: 'encounter-2',
          encounter_type: 'outpatient',
          status: 'completed',
          started_at: '2026-06-01T09:00:00Z',
        },
      ],
    }
    timelineHookState.entries = [
      {
        id: 'old-note',
        type: 'progress_note',
        entry_type: 'note',
        encounter_id: 'encounter-2',
        title: 'Older visit note',
        timestamp: '2026-06-01T09:30:00Z',
        data: { assessment: 'Previous outpatient review' },
      },
      {
        id: 'current-note',
        type: 'progress_note',
        entry_type: 'note',
        encounter_id: 'encounter-1',
        title: 'Current visit note',
        timestamp: '2026-05-20T09:00:00Z',
        data: { assessment: 'Current admission review' },
      },
    ]

    renderPage('/patients/patient-1/chronicle?visit=all')

    await screen.findByText('Older visit note')
    expect(screen.getAllByText('Timeline entry').map(node => node.textContent)).toEqual([
      'Timeline entryOlder visit note',
      'Timeline entryCurrent visit note',
    ])
    expect(screen.queryByRole('heading', { name: 'Other visits' })).not.toBeInTheDocument()
  })

  it('requires the dedicated permission before exposing Rust emergency access', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    chronicleStartupState.data = null
    chronicleStartupState.error = { status: 403, message: 'Forbidden' }

    renderPage()

    expect(screen.queryByRole('button', { name: /request break-glass access/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Emergency access is unavailable for this account/i)).toBeInTheDocument()
    expect(screen.getByText(/if required, your care team assignment/i)).toBeInTheDocument()
    expect(screen.queryByText('Unknown Patient')).not.toBeInTheDocument()
    expect(screen.queryByText(patientHookState.data.name)).not.toBeInTheDocument()
    expect(screen.queryByText(/MRN-001/)).not.toBeInTheDocument()
  })

  it('explains demographics-only visibility without blaming a missing care team', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    authState.user.accessContext.patient_visibility = ['demographics']
    chronicleStartupState.error = { status: 403, message: 'Synthetic private denial detail' }

    renderPage()

    expect(screen.getByRole('heading', { name: 'Chart access restricted' })).toBeVisible()
    expect(screen.getByText(/your account can view patient demographics only/i)).toBeVisible()
    expect(screen.queryByText(/care team|Synthetic private denial detail|MRN-001/i)).not.toBeInTheDocument()
    expect(screen.queryByText(patientHookState.data.name)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Patient Directory' })).toHaveAttribute('href', '/patients')
  })

  it('keeps the old Ward Round link inert in legacy mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }

    renderPage('/patients/patient-1/chronicle?action=ward_round')

    expect(screen.getByTestId('ask-chronicle-action')).toHaveTextContent('true')
    expect(screen.getByTestId('ward-round-action')).toHaveTextContent('false')
    expect(screen.getByTestId('discharge-action')).toHaveTextContent('true')
    await waitFor(() => {
      expect(screen.getByTestId('route-action-consumed')).toHaveTextContent('consumed')
      expect(screen.getByTestId('active-workspace')).toHaveTextContent('none')
    })
  })
  it.each([
    ['doctor', true, ['Add Note', 'Prescribe', 'Order Labs', 'Monitoring charts'], 'doctor_note'],
    ['nurse', false, ['Record Vitals', 'MAR / Treatment Sheet', 'Add Note', 'Fluids'], 'nursing_note'],
    ['nurse', true, ['Record Vitals', 'MAR / Treatment Sheet', 'Add Note', 'Fluids'], 'nursing_note'],
    ['staff', false, ['Record Vitals', 'MAR / Treatment Sheet', 'Add Note', 'Fluids'], 'nursing_note'],
  ])('orders the real %s hero by role and patient proof (prescribing %s)', async (role, prescribing, actions, noteType) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    realHookState.hero = true
    authState.user = { ...authState.user, role, user_type: role }
    Object.assign(chronicleStartupState.data.active_encounter, { patient_id: 'patient-1' })
    Object.assign(chronicleStartupState.data.active_admission, { patient_id: 'patient-1', encounter_id: 'encounter-1' })
    Object.assign(chronicleStartupState.data.permissions, { can_prescribe: prescribing, can_order_labs: prescribing })
    renderPage()
    const hero = within(screen.getByRole('banner'))
    expect(hero.getAllByRole('button').map(button => button.getAttribute('aria-label') || button.textContent))
      .toEqual([...actions, 'More actions'])
    const events = userEvent.setup()
    await events.click(hero.getByRole('button', { name: 'More actions' }))
    expect(await screen.findByRole('menuitem', { name: 'Patient handover' })).toBeVisible()
    if (role === 'doctor') {
      expect(screen.getByRole('menuitem', { name: 'Record Vitals' })).toBeVisible()
      expect(screen.getByRole('menuitem', { name: 'MAR / Treatment Sheet' })).toBeVisible()
    } else {
      expect(screen.getByRole('menuitem', { name: 'Monitoring charts' })).toBeVisible()
      expect(Boolean(screen.queryByRole('menuitem', { name: 'Prescribe' }))).toBe(prescribing)
      expect(Boolean(screen.queryByRole('menuitem', { name: 'Order Labs' }))).toBe(prescribing)
    }
    await events.keyboard('{Escape}')
    await events.click(hero.getByRole('button', { name: 'Add Note' }))
    expect(await screen.findByTestId('active-workspace')).toHaveTextContent('note')
    expect(workspaceHostState.lastProps.workspaceContext.noteChart.defaultNoteType).toBe(noteType)
  })

  it.each([
    ['fluids', false, '', 'none'],
    ['mar', false, '', 'none'],
    ['treatment_sheet', false, '&admission=admission-1', 'none'],
    ['treatment_sheet', true, '&admission=another', 'none'],
    ['treatment_sheet', true, '&admission=admission-1', 'treatmentSheet'],
    ['mar', true, '', 'medicationHistory'],
    ['fluids', true, '', 'fluids'],
  ])('validates direct %s navigation (nursing %s, %s)', async (action, nursing, extra, expected) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    authState.user.role = 'nurse'
    if (!nursing) authState.user.adminAccess.capabilities = ['clinical_documentation.view']
    Object.assign(chronicleStartupState.data.active_encounter, { patient_id: 'patient-1' })
    Object.assign(chronicleStartupState.data.active_admission, { patient_id: 'patient-1', encounter_id: 'encounter-1' })
    renderPage('/patients/patient-1/chronicle?action=' + action + extra)
    await waitFor(() => expect(screen.getByTestId('route-action-consumed')).toHaveTextContent('consumed'))
    expect(await screen.findByTestId('active-workspace')).toHaveTextContent(expected)
    if (expected !== 'none') {
      expect(canMountChronicleWorkspace(expected, workspaceHostState.lastProps.workspaceContext)).toBe(true)
    }
  })

  it('does not offer bedside controls from a nursing role without the patient and service grants', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    realHookState.hero = true
    authState.user = { ...authState.user, role: 'nurse', adminAccess: { capabilities: [] } }
    chronicleStartupState.data.permissions = { can_view_full_clinical: true }
    renderPage()
    const hero = within(screen.getByRole('banner'))
    expect(hero.getAllByRole('button')).toEqual([hero.getByRole('button', { name: 'More actions' })])
    await userEvent.setup().click(hero.getByRole('button', { name: 'More actions' }))
    expect(await screen.findAllByRole('menuitem')).toEqual([screen.getByRole('menuitem', { name: 'Print Summary' })])
  })

  it.each([undefined, { can_view_full_clinical: false, can_add_note: true, can_record_vitals: true, can_prescribe: true }])('fails closed for missing or summary-only authoritative action facts (%j)', async (permissions) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; chronicleStartupState.data = { ...chronicleStartupState.data, permissions }; renderPage(); expect(screen.getByTestId('note-action')).toHaveTextContent('false'); expect(screen.getByTestId('vitals-action')).toHaveTextContent('false'); expect(screen.getByTestId('prescribe-action')).toHaveTextContent('false'); expect(screen.getByRole('button', { name: 'Summary access' })).toBeInTheDocument(); await screen.findByTestId('clinical-summary'); expect(workspaceHostState.lastProps.workspaceContext.clinicalPermissions).toEqual({ can_view_full_clinical: false, can_add_note: false, can_record_vitals: false, can_prescribe: false, can_order_labs: false });
  });
  it('does not infer write authority from full clinical visibility or an admin role', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; chronicleStartupState.data.permissions = { can_view_full_clinical: true, can_add_note: true, can_record_vitals: false, can_prescribe: false }; renderPage(); expect(screen.getByTestId('note-action')).toHaveTextContent('true'); expect(screen.getByTestId('vitals-action')).toHaveTextContent('false'); expect(screen.getByTestId('prescribe-action')).toHaveTextContent('false'); expect(screen.queryByRole('button', { name: 'Summary access' })).not.toBeInTheDocument(); await screen.findByTestId('clinical-summary'); expect(workspaceHostState.lastProps.workspaceContext.clinicalPermissions.can_prescribe).toBe(false);
  });

  it('keeps the summary visible without granting nursing trend/history access from the data class alone', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; authState.user = { ...authState.user, adminAccess: { capabilities: ['clinical_documentation.view'] }, accessContext: { ...authState.user.accessContext, features: ['encounters'], patient_visibility: ['demographics', 'clinical_summary'] } }; chronicleStartupState.data.permissions = { can_view_full_clinical: false, can_add_note: false, can_record_vitals: false, can_prescribe: false }; renderPage(); await screen.findByTestId('clinical-summary'); expect(summarySidebarState.lastProps.onViewVitalsTrends).toBeUndefined(); expect(summarySidebarState.lastProps.onViewFluidTrends).toBeUndefined(); expect(summarySidebarState.lastProps.showFluidBalance).toBe(false);
  });

  it.each(['full-read', 'summary', 'missing-patients'])('exposes template preview only for the current ordinary Full/read feature contract (%s)', async (state) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; authState.user = { ...authState.user, adminAccess: { capabilities: ['clinical_documentation.view'] }, accessContext: { ...authState.user.accessContext, features: state === 'missing-patients' ? ['encounters'] : ['patients', 'encounters'], patient_visibility: state === 'summary' ? ['demographics', 'clinical_summary'] : ['demographics', 'clinical_summary', 'full_clinical'] } }; chronicleStartupState.data.permissions = { can_view_full_clinical: state !== 'summary', can_add_note: false, can_record_vitals: false, can_prescribe: false }; renderPage(); await screen.findByTestId('clinical-summary'); expect(screen.getByTestId('preview-template-action')).toHaveTextContent(String(state === 'full-read')); expect(screen.getByTestId('note-action')).toHaveTextContent('false');
  });

  describe('restricted consultation preparation entry', () => {
    const originalFetch = globalThis.fetch;
    let current, writes, finishStartup, startup200, mode;
    const envelope = (data, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } });
    beforeEach(() => {
      vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
      authState.user = { id: actorId, adminAccess: { capabilities: ['patient.demographics.view', 'encounter.view', 'encounter.manage', 'referral.manage', 'patient.update', 'clinical_documentation.view', 'clinical_documentation.manage'] }, accessContext: { facility_id: facilityId, active_profile: 'hospital', permission_version: 1, features: ['patients', 'referrals', 'encounters'], patient_visibility: ['demographics', 'full_clinical'] } };
      startup200 = { ...chronicleStartupState.data, patient: { id: patientId, name: 'Synthetic freshly authorized chart patient' }, active_encounter: null, active_admission: null };
      chronicleStartupState.data = { ...startup200, patient: { id: patientId, name: 'Synthetic stale chart must stay hidden' } };
      chronicleStartupState.error = { status: 403, message: 'Forbidden' };
      chronicleStartupState.refetch = vi.fn(() => new Promise(resolve => { finishStartup = () => { chronicleStartupState.error = null; chronicleStartupState.data = startup200; resolve({ data: startup200, error: null }); }; }));
      configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-CONSULTATION-TOKEN', getFacilityCode: () => 'QA', canRefreshSession: () => false });
      const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' }, binding = { transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(authState.user), principal };
      bindNetworkAccessGuard(binding).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } }); activateWriteUncertainty(principal, { authority: binding.authorityScope, transport: binding.transportScope });
      current = structuredClone(consultationContext); writes = []; finishStartup = null; mode = 'ready';
      globalThis.fetch = vi.fn(async (url, options = {}) => {
        const request = new URL(url);
        if (mode === 'denied') return new Response(JSON.stringify({ error: { code: 'patient_access_denied', message: 'Forbidden' } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        if (options.method === 'POST') {
          const payload = JSON.parse(options.body); writes.push(payload); current = structuredClone(linked);
          if (mode === 'lost') throw new TypeError('Synthetic consultation reply lost');
          return envelope({ client_request_id: payload.client_request_id, recorded_at: at, replayed: writes.length > 1, input_digest: await inputDigest(payload), reviewed_input: redactedIntent(payload), link });
        }
        if (request.pathname.endsWith('/consultation')) return envelope(request.searchParams.has('mode') && !current.link ? { ...selected, patient: current.patient, context_token: current.context_token } : current);
        throw new Error('Unexpected synthetic consultation request');
      });
    });
    afterEach(() => { globalThis.fetch = originalFetch; __resetV2ApiClientForTests(); vi.unstubAllGlobals(); });
    async function reviewStart() {
      const ev = userEvent.setup(); await ev.click(await screen.findByLabelText('Create a new outpatient encounter')); await ev.click(screen.getByLabelText('Start without a visit. No visit or check-in is created.'));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Review consultation start' })).toBeEnabled()); await ev.click(screen.getByRole('button', { name: 'Review consultation start' })); await ev.click(await screen.findByLabelText('I reviewed this patient, referral and exact consultation source.')); await ev.click(screen.getByRole('button', { name: 'Confirm consultation start' })); return ev;
    }
    it('reaches protected own context from Chronicle403 and requires fresh Chronicle200 after a reviewed saved start', async () => {
      renderPage(`/patients/${patientId}/chronicle?action=consultation&referral_id=${referralId}`);
      await screen.findByLabelText('Consultation source'); expect(screen.getByText('Synthetic consultation patient')).toBeInTheDocument(); expect(screen.getByText(/SYNTHETIC-CONSULTATION-001/)).toBeInTheDocument();
      expect(screen.queryByText('Synthetic stale chart must stay hidden')).not.toBeInTheDocument(); expect(screen.queryByTestId('clinical-summary')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
      await reviewStart(); await screen.findByRole('region', { name: 'Original consultation start result' }); await waitFor(() => expect(finishStartup).toBeTypeOf('function'));
      expect(screen.queryByTestId('clinical-summary')).not.toBeInTheDocument(); expect(screen.queryByLabelText('Note title')).not.toBeInTheDocument(); expect(writes).toHaveLength(1);
      await act(async () => finishStartup()); await screen.findByTestId('clinical-summary'); expect(screen.getByRole('region', { name: 'Original consultation start result' })).toBeInTheDocument(); expect(workspaceHostState.lastProps.activeWorkspace).not.toBe('consultation');
    });
    it('keeps an exact unknown start across an independently authorized Chronicle200 and retries its unchanged UUID/body', async () => {
      renderPage(`/patients/${patientId}/chronicle?action=consultation&referral_id=${referralId}`); mode = 'lost'; const ev = await reviewStart(); await screen.findByRole('button', { name: 'Retry exact reviewed start' }); const original = structuredClone(writes[0]);
      await act(async () => { chronicleStartupState.error = null; chronicleStartupState.data = startup200; chronicleStartupState.force(); }); await screen.findByTestId('clinical-summary');
      mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry exact reviewed start' })); await screen.findByRole('region', { name: 'Original consultation start result' }); expect(writes).toEqual([original, original]);
    });
    it('clears protected own copies when the consultation context itself denies the reader', async () => {
      mode = 'denied'; renderPage(`/patients/${patientId}/chronicle?action=consultation&referral_id=${referralId}`); await screen.findByText('Consultation unavailable'); expect(screen.queryByText('Synthetic consultation patient')).not.toBeInTheDocument(); expect(screen.queryByTestId('clinical-summary')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
    });
    it.each(['action=add_note', 'consultation=true', 'action=consultation&referral_id=invalid'])('does not bypass Chronicle403 for a nonexplicit or invalid preparation action (%s)', async query => {
      renderPage(`/patients/${patientId}/chronicle?${query}${query.includes('referral_id') ? '' : `&referral_id=${referralId}`}`); await screen.findByText('Chart access restricted'); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); expect(globalThis.fetch).not.toHaveBeenCalled(); expect(screen.queryByLabelText('Consultation source')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
    });
  });

  it.each(['response', 'no-action'])('whole-page response entry consumes its command without a render loop (%s)', async mode => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    chronicleStartupState.error = { status: 403, message: 'Forbidden' }; chronicleStartupState.data = null;
    renderPage(`/patients/patient-1/chronicle${mode === 'response' ? '?action=referral_response&referral_id=synthetic-referral' : ''}`);
    await waitFor(() => expect(screen.getByTestId('route-action-consumed')).toHaveTextContent('consumed'));
    expect(chronicleStartupState.calls.length).toBeLessThan(100);
    expect(screen.queryByTestId('clinical-summary')).not.toBeInTheDocument();
  });

})
