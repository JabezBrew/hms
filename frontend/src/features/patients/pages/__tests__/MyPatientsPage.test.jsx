import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import MyPatientsPage from '../MyPatientsPage'
import { prefetchPatientChronicleData } from '@/features/patients/prefetch'

vi.mock('@/features/patients/hooks/useMyPatientsQueries', () => ({
  useMyPatients: () => ({
    data: {
      results: [
        {
          id: 'entry-1',
          is_pinned: false,
          notes: '',
          added_at: '2026-01-01T00:00:00Z',
          patient_details: { id: 'patient-42', name: 'Alice Smith', medical_record_number: 'MRN-042' },
        },
      ],
    },
    isLoading: false,
    refetch: vi.fn(),
  }),
  useRemoveFromMyPatients: () => ({ mutate: vi.fn() }),
  useToggleMyPatientPin: () => ({ mutate: vi.fn() }),
}))

vi.mock('@/shared/hooks/usePageMeta', () => ({
  usePageMeta: () => null,
}))

vi.mock('@/features/patients/prefetch', () => ({
  prefetchPatientChronicleData: vi.fn(),
}))

vi.mock('@/components/ui/VirtualizedTable', () => ({
  default: ({ rows, columns }) => (
    <div>
      {(rows || []).map((row, rowIndex) => (
        <div key={row.id || rowIndex}>
          {(columns || []).map((column) => (
            <div key={column.key}>
              {column.render ? column.render(row) : row[column.key]}
            </div>
          ))}
        </div>
      ))}
    </div>
  ),
}))

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <MyPatientsPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const previousRuntime = window.__HMS_RUNTIME_CONFIG__

describe('MyPatientsPage PHI prefetch', () => {
  afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = previousRuntime })
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does NOT prefetch patient chart data on mount even when patients are present', () => {
    renderPage()
    expect(vi.mocked(prefetchPatientChronicleData)).not.toHaveBeenCalled()
  })

  it('hides curated-list actions when Rust V2 mode is active', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const { queryByText, getByText } = renderPage()

    expect(getByText('1 context in this list')).toBeInTheDocument()
    expect(queryByText('Open Registry')).not.toBeInTheDocument()
    expect(queryByText('Add from Registry')).not.toBeInTheDocument()
    expect(queryByText('Remove')).not.toBeInTheDocument()
  })
})
