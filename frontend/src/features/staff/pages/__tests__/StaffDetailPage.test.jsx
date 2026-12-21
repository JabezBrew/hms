import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import StaffDetailPage from '../StaffDetailPage'
import { usePractitioner, usePractitioners, useStaffMember } from '@/features/staff/hooks'

vi.mock('@/features/staff/hooks', () => ({
  useStaffMember: vi.fn(),
  usePractitioner: vi.fn(),
  usePractitioners: vi.fn(),
}))

vi.mock('@/components/staff/StaffDetail', () => ({
  default: ({ staff, practitioner }) => (
    <div>
      <div data-testid="staff-name">{staff?.name}</div>
      <div data-testid="practitioner-license">{practitioner?.license_number || 'none'}</div>
    </div>
  ),
}))

const mockUseStaffMember = vi.mocked(useStaffMember)
const mockUsePractitioner = vi.mocked(usePractitioner)
const mockUsePractitioners = vi.mocked(usePractitioners)

function renderStaffDetailPage() {
  return render(
    <MemoryRouter initialEntries={['/staff/staff-1']}>
      <Routes>
        <Route path="/staff/:id" element={<StaffDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('StaffDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseStaffMember.mockReturnValue({
      data: {
        id: 'staff-1',
        name: 'Ama Mensah',
        user_details: { user_type: 'doctor' },
      },
      isLoading: false,
      isError: false,
      error: null,
    })
    mockUsePractitioner.mockReturnValue({
      data: {
        id: 'practitioner-1',
        staff: 'staff-1',
        license_number: 'MDC-001',
      },
      isLoading: false,
    })
    mockUsePractitioners.mockReturnValue({
      data: [],
      isLoading: false,
    })
  })

  it('hides stale staff details on a failed refresh and offers a safe retry', async () => {
    const refetch = vi.fn()
    mockUseStaffMember.mockReturnValue({
      data: { id: 'staff-1', name: 'Hidden profile', user_type: 'doctor' },
      isError: true,
      error: new Error('private error text'),
      refetch,
    })
    const user = userEvent.setup()
    renderStaffDetailPage()

    expect(mockUsePractitioner).toHaveBeenCalledWith('staff-1', expect.objectContaining({ enabled: false }))
    expect(screen.getByRole('alert')).toHaveTextContent('Staff details unavailable')
    expect(screen.queryByText('Hidden profile')).not.toBeInTheDocument()
    expect(screen.queryByText('private error text')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it('loads the practitioner profile through direct detail fetch instead of a list-and-find query', () => {
    renderStaffDetailPage()

    expect(mockUsePractitioner).toHaveBeenCalledWith(
      'staff-1',
      expect.objectContaining({ enabled: true, retry: false }),
    )
    expect(mockUsePractitioners).not.toHaveBeenCalled()
    expect(screen.getByTestId('staff-name')).toHaveTextContent('Ama Mensah')
    expect(screen.getByTestId('practitioner-license')).toHaveTextContent('MDC-001')
  })
})
