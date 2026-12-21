import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom'
import StaffListPage from '../StaffListPage'
import { useStaff, useStaffFilterFacets } from '@/features/staff/hooks'

vi.mock('@/features/staff/hooks', () => ({
  useStaff: vi.fn(),
  useStaffFilterFacets: vi.fn(),
}))

const mockUseStaff = vi.mocked(useStaff)
const mockUseStaffFilterFacets = vi.mocked(useStaffFilterFacets)

if (!HTMLElement.prototype.hasPointerCapture) {
  HTMLElement.prototype.hasPointerCapture = () => false
}

if (!HTMLElement.prototype.setPointerCapture) {
  HTMLElement.prototype.setPointerCapture = () => {}
}

if (!HTMLElement.prototype.releasePointerCapture) {
  HTMLElement.prototype.releasePointerCapture = () => {}
}

const staffResults = [
  {
    id: 'staff-1',
    name: 'Alice Carter',
    user_type: 'doctor',
    department: 'Medicine',
    position: 'Physician',
    employee_id: 'EMP-1001',
  },
  {
    id: 'staff-2',
    name: 'Ben Mensah',
    user_type: 'nurse',
    department: 'Ward A',
    position: 'Ward Nurse',
    employee_id: 'EMP-1002',
  },
  {
    id: 'staff-3',
    name: 'Clara Owusu',
    user_type: 'receptionist',
    department: 'Front Desk',
    position: 'Receptionist',
    employee_id: 'EMP-1003',
  },
]

const staffPage = {
  results: staffResults,
  count: 3,
  count_exact: true,
  page: 1,
  page_size: 25,
  next: null,
}

function StaffProfileDestination() {
  const { id } = useParams()
  const { state } = useLocation()
  return (
    <>
      <h1>Profile for {id}</h1>
      <p>Return to {state?.returnTo?.pathname}{state?.returnTo?.search}</p>
    </>
  )
}

function renderStaffListPage() {
  return render(
    <MemoryRouter initialEntries={['/staff?tab=directory']}>
      <Routes>
        <Route path="/staff" element={<StaffListPage />} />
        <Route path="/staff/:id" element={<StaffProfileDestination />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('StaffListPage directory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseStaff.mockReturnValue({
      data: staffPage,
      isLoading: false,
      refetch: vi.fn(),
    })
    mockUseStaffFilterFacets.mockReturnValue({
      data: {
        departments: [
          { value: 'Medicine', label: 'Medicine', count: 1 },
          { value: 'Ward A', label: 'Ward A', count: 1 },
          { value: 'Front Desk', label: 'Front Desk', count: 1 },
        ],
        positions: [
          { value: 'Physician', label: 'Physician', count: 1 },
          { value: 'Ward Nurse', label: 'Ward Nurse', count: 1 },
          { value: 'Receptionist', label: 'Receptionist', count: 1 },
        ],
      },
      isLoading: false,
    })
  })

  it('distinguishes a failed directory refresh from an empty staff list', async () => {
    const user = userEvent.setup()
    const refetch = vi.fn()
    mockUseStaff.mockReturnValue({ data: staffPage, isLoading: false, isError: true, refetch })

    renderStaffListPage()

    expect(screen.getByRole('alert')).toHaveTextContent('Staff directory unavailable')
    expect(screen.queryByText(/active staff accounts/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it('shows position options from server-backed facets', async () => {
    const user = userEvent.setup()

    renderStaffListPage()

    const [roleFilter] = screen.getAllByRole('combobox')
    await user.click(roleFilter)

    expect(screen.getByRole('option', { name: 'All Positions' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Physician (1)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Ward Nurse (1)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Receptionist (1)' })).toBeInTheDocument()
  })

  it('resets correctly when switching back to All Positions', async () => {
    const user = userEvent.setup()

    renderStaffListPage()

    const directory = screen.getByRole('grid', { name: 'Staff directory' })
    expect(within(directory).getAllByRole('rowheader')).toHaveLength(3)

    const [roleFilter] = screen.getAllByRole('combobox')
    await user.click(roleFilter)
    await user.click(screen.getByRole('option', { name: 'Physician (1)' }))

    await waitFor(() => {
      expect(mockUseStaff.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({
        position: 'Physician',
      }))
    })

    await user.click(roleFilter)
    await user.click(screen.getByRole('option', { name: 'All Positions' }))

    await waitFor(() => {
      expect(mockUseStaff.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({
        position: undefined,
      }))
    })
  })

  it('requests inactive staff only when the inactive toggle is enabled', async () => {
    const user = userEvent.setup()

    renderStaffListPage()

    expect(mockUseStaff.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({
      is_active: true,
    }))

    await user.click(screen.getByRole('switch', { name: 'Show inactive staff' }))

    await waitFor(() => {
      expect(mockUseStaff.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({
        is_active: undefined,
      }))
    })
  })

  it('opens the chosen profile and retains the directory return location', async () => {
    const user = userEvent.setup()
    renderStaffListPage()

    const directory = screen.getByRole('grid', { name: 'Staff directory' })
    await user.click(within(directory).getByRole('rowheader', { name: /ben mensah/i }))

    expect(screen.getByRole('heading', { name: 'Profile for staff-2' })).toBeInTheDocument()
    expect(screen.getByText('Return to /staff?tab=directory')).toBeInTheDocument()
  })

  it.each([
    ['Enter on the row', '{Enter}', false],
    ['Space on the row', ' ', false],
    ['Space on a cell', ' ', true],
  ])('opens a profile with %s', async (_description, key, focusCell) => {
    const user = userEvent.setup()
    renderStaffListPage()

    act(() => screen.getByRole('switch', { name: 'Show inactive staff' }).focus())
    await user.tab()
    const directory = screen.getByRole('grid', { name: 'Staff directory' })
    expect(within(directory).getByRole('row', { name: /alice carter/i })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    const row = within(directory).getByRole('row', { name: /ben mensah/i })
    expect(row).toHaveFocus()
    if (focusCell) {
      await user.keyboard('{ArrowRight}')
      expect(within(row).getByRole('rowheader')).toHaveFocus()
    }
    await user.keyboard(key)

    expect(screen.getByRole('heading', { name: 'Profile for staff-2' })).toBeInTheDocument()
  })

  it('requests the next server page when a cursor is available', async () => {
    const user = userEvent.setup()
    mockUseStaff.mockReturnValue({
      data: { ...staffPage, count_exact: false, next: 'staff-next-cursor' },
      isLoading: false,
      refetch: vi.fn(),
    })
    renderStaffListPage()

    await user.click(screen.getByRole('button', { name: 'Go to next page' }))

    expect(mockUseStaff).toHaveBeenLastCalledWith(expect.objectContaining({
      paginated: true,
      page: 2,
      page_size: 25,
    }))
  })
})
