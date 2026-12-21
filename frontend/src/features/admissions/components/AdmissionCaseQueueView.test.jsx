import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import { AdmissionCaseQueueView } from './AdmissionCaseQueueView'

vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }))
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }))
vi.mock('@/features/admissions/hooks/useAdmissionCaseQueries', () => ({
  useAdmissionCases: () => ({
    data: [
      {
        id: 'active', admission_id: 'stay', patient_name: 'Test Patient', medical_record_number: 'SYNTH-A',
        requested_at: '2026-01-01T10:00:00Z', requested_bed_label: 'Test Ward · Bed 1',
        admitted_at: '2026-01-02T10:00:00Z', status: 'admitted',
      },
      {
        id: 'closed', patient_name: 'Test Patient', medical_record_number: 'SYNTH-B',
        requested_at: '2026-01-01T10:00:00Z', admitted_at: '2026-01-02T10:00:00Z',
        discharged_at: '2026-01-03T10:00:00Z', status: 'discharged',
      },
    ],
  }),
}))

function Destination() {
  const { pathname } = useLocation()
  return <div>{pathname}</div>
}

function mount(scope) {
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<AdmissionCaseQueueView scope={scope} />} />
        <Route path="/admissions/*" element={<Destination />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('Admission requests', () => {
  it('keeps similar names distinguishable by MRN and opens the correct closed case', async () => {
    mount('general')
    const [active, closed] = within(screen.getByRole('list', { name: 'Admission cases' })).getAllByRole('listitem')
    expect(within(active).getByRole('button', { name: /Active Stay for Test Patient SYNTH-A/ })).toBeEnabled()
    expect(within(active).getByText('Test Ward · Bed 1')).toBeVisible()
    expect(within(active).queryByText('Discharged')).not.toBeInTheDocument()
    expect(within(closed).queryByRole('button', { name: /Active Stay/ })).not.toBeInTheDocument()
    expect(within(closed).getByText('Discharged', { selector: 'dt' })).toBeVisible()
    expect(screen.queryByText('Not set')).not.toBeInTheDocument()
    expect(screen.queryByText('Pending Blockers')).not.toBeInTheDocument()
    await userEvent.click(within(closed).getByRole('button', { name: /Open Case for Test Patient SYNTH-B/ }))
    expect(screen.getByText('/admissions/cases/closed')).toBeVisible()
  })

  it('does not treat missing financial clearance data as an empty queue', () => {
    mount('billing')
    expect(screen.getByText('Admission clearance status unavailable')).toBeVisible()
    expect(screen.queryByText('No admission cases')).not.toBeInTheDocument()
  })
})
