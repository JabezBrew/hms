import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AdmissionForm } from '../AdmissionForm'
import { admissionsApi } from '@/features/admissions/api'

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'actor' } }) }))
vi.mock('@/features/admissions/api', () => ({ admissionsApi: {
  searchPatients: vi.fn(async () => [{ id: 'patient', name: 'Synthetic', patient_code: 'TEST', date_of_birth: '1985-02-02' }]),
  createAdmission: vi.fn(async () => ({ id: 'admission' })),
} }))
vi.mock('@/features/wards/api', () => ({ wardsApi: {
  getWards: async () => [{ id: 'west', name: 'West' }, { id: 'east', name: 'East' }],
} }))
vi.mock('@/features/wards/hooks/useWardQueries', () => ({
  wardKeys: { all: ['wards'], beds: () => ['beds'], admissions: () => ['admissions'] },
  useAvailableBeds: ({ ward }) => ({ data: ward ? [{ id: 'bed', ward_id: ward, bed_number: 'Bed 1', status: 'available' }] : [] }),
}))
vi.mock('@/components/ui/search-bar', () => ({
  SearchBar: ({ id, options, onInputChange, onChange }) => <div>
    <input id={id} onChange={event => onInputChange(event.target.value)} />
    {options.map(option => <button type="button" key={option.value} onClick={() => onChange(option.value)}>
      {option.label} {option.detail}
    </button>)}
  </div>,
}))

let client
const original = window.__HMS_RUNTIME_CONFIG__
beforeEach(() => {
  vi.clearAllMocks()
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(() => {
  client.clear()
  window.__HMS_RUNTIME_CONFIG__ = original
})

it('shows supported V2 fields, identifies the patient and resets a bed selected in a previous ward', async () => {
  render(<MemoryRouter><QueryClientProvider client={client}><AdmissionForm /></QueryClientProvider></MemoryRouter>)
  expect(screen.queryByText('Admission Type')).not.toBeInTheDocument()
  expect(screen.queryByText('Admission Notes')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Admission Date')).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Patient'), { target: { value: 'private-search' } })
  fireEvent.click(await screen.findByRole('button', { name: /Synthetic MRN TEST · DOB 1985-02-02/ }))
  expect(client.getQueryCache().getAll().some(query => query.queryHash.includes('private-search'))).toBe(false)
  expect(screen.getByRole('button', { name: 'Start Admission' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: /West/ }))
  const bed = screen.getByRole('button', { name: /Bed 1 Rate unavailable/ })
  expect(screen.getByText('Nightly rates unavailable')).toBeVisible()
  fireEvent.click(bed)
  expect(bed).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('status')).toHaveTextContent('Selected bed · Bed 1')
  expect(screen.getByRole('button', { name: 'Admit Patient' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: /East/ }))
  expect(bed).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Start Admission' }))
  await waitFor(() => expect(admissionsApi.createAdmission).toHaveBeenCalledWith({ patient: 'patient', requested_ward: 'east' }))
})
