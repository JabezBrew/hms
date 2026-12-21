import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { TakeHomeDischargeSupply } from './TakeHomeDischargeSupply'

const controls = vi.hoisted(() => ({
  load: vi.fn(),
  safety: vi.fn(),
  issue: vi.fn(),
  acknowledged: vi.fn(),
  scope: 'synthetic-transport',
  authority: 'synthetic-authority',
  canRead: true,
  features: ['pharmacy', 'patients', 'admissions'],
}))

vi.mock('./TakeHomeIssueRecovery', () => ({ TakeHomeIssueRecovery: () => null }))

vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }))
vi.mock('@/lib/api/v2/networkAccessGuard', () => ({ currentNetworkAuthorityScope: () => controls.authority }))
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: {
      id: '10000000-0000-4000-8000-000000000001',
      adminAccess: { capabilities: ['pharmacy.dispense', 'patient.demographics.view'] },
      accessContext: { features: controls.features, patient_visibility: ['prescription', 'demographics'] },
    },
  }),
}))
vi.mock('@/contexts/ReadOnlyModeContext', () => ({
  useReadOnlyMode: () => ({ canRead: controls.canRead, canWrite: () => true, networkDecision: { policy_version: 1 } }),
}))
vi.mock('@/lib/api/v2/client', () => ({
  getV2ClientScopeKey: () => controls.scope,
  subscribeV2ClientScope: () => () => {},
  v2Api: {
    getPharmacyDischargeSupplyQueue: (...args) => controls.load(...args),
    getPatientPharmacyClinicalContext: (...args) => controls.safety(...args),
    postIssuePharmacyDischargeSupply: (...args) => controls.issue(...args),
  },
}))
vi.mock('@/lib/api/v2/writeUncertainty', () => ({
  acknowledgeWriteResponse: (...args) => controls.acknowledged(...args),
  markWriteResponseUncertain: vi.fn(),
}))
vi.mock('@/features/pharmacy/prescribing/courseApi', () => ({ courseApi: { detail: vi.fn() } }))
vi.mock('@/features/discharge/hooks/useDischargeCaseQueries', () => ({ dischargeKeys: { all: ['synthetic-discharge'] } }))
vi.mock('@/features/pharmacy/components/DispensingLocationPicker', () => ({
  DispensingLocationPicker: ({ disabled, onSelect }) => <button type="button" disabled={disabled} onClick={() => onSelect({ id: ids.location, name: 'Main dispensary' })}>Choose Main dispensary</button>,
}))

const ids = {
  patient: '10000000-0000-4000-8000-000000000002',
  discharge: '10000000-0000-4000-8000-000000000003',
  prescription: '10000000-0000-4000-8000-000000000004',
  order: '10000000-0000-4000-8000-000000000005',
  issue: '10000000-0000-4000-8000-000000000006',
  location: '10000000-0000-4000-8000-000000000007',
}

const row = {
  prescription_id: ids.prescription,
  discharge_case_id: ids.discharge,
  patient_id: ids.patient,
  patient_display_name: 'Synthetic patient',
  medication_name: 'Synthetic take-home medication',
  dose: 'One tablet',
  route: 'oral',
  frequency: 'daily',
  quantity: 5,
  reviewed_stock_unit: 'tablet',
  order_id: ids.order,
  current_order: true,
  issue_available: true,
  prescription_status: 'active',
}

const context = {
  patient_id: ids.patient, prescription_id: ids.prescription, patient_code: 'Demo chart',
  date_of_birth: '2000-03-02', sex: 'male', ward_name: 'Supply ward', bed_label: 'B9',
  weight_kg: 63, active_allergies: [{ id: 'allergen', substance: 'Sample allergen' }],
  order_relevant_medications: [{ id: 'treatment', status: 'active', medication_name: 'Sample medication' }],
  allergies_truncated: false, medications_truncated: false,
  prescriber_name: 'Demo prescriber', instructions: 'Sample instructions', doctor_note: 'Excluded narrative',
}

it('only issues the current reviewed prescription at the selected location and retries the exact command', async () => {
  controls.canRead = true
  controls.safety.mockResolvedValue({ data: context })
  controls.load.mockResolvedValue({ data: [row], page: { has_next: false } })
  controls.issue
    .mockRejectedValueOnce(Object.assign(new Error('Response lost'), { status: 503 }))
    .mockImplementationOnce(async (_path, input) => ({
      data: { id: ids.issue, order_id: ids.order, location_id: ids.location, quantity: 5,
        stock_unit: 'tablet', client_request_id: input.client_request_id, replayed: true },
    }))
  render(<QueryClientProvider client={new QueryClient()}>
    <TakeHomeDischargeSupply pharmacy discharge={ids.discharge} />
  </QueryClientProvider>)
  expect(await screen.findByText(row.medication_name)).toBeInTheDocument()
  expect(controls.load).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ discharge_case_id: ids.discharge }) }))
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Review stock issue' }))
  await screen.findByText('Sample allergen')
  expect(controls.safety).toHaveBeenCalledWith({ patient_id: ids.patient }, {
    query: { prescription_id: ids.prescription }, signal: expect.any(AbortSignal),
  })
  const panel = screen.getByRole('dialog')
  for (const value of ['Demo chart', row.patient_display_name, 'Sample medication', '2000-03-02', '63 kg', 'Demo prescriber', 'Sample instructions']) {
    expect(panel).toHaveTextContent(value)
  }
  expect(panel).not.toHaveTextContent('Excluded narrative')
  expect(panel.querySelector('a[href*="chronicle"]')).toBeNull()
  expect(screen.getByRole('button', { name: 'Confirm stock issue' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Choose Main dispensary' }))
  await user.click(screen.getByRole('button', { name: 'Confirm stock issue' }))
  const retry = await screen.findByRole('button', { name: 'Retry exact request' })
  expect(screen.getByRole('button', { name: 'Choose Main dispensary' })).toBeDisabled()
  await user.click(retry)
  const [first, second] = controls.issue.mock.calls
  expect(first[0]).toEqual({ discharge_case_id: ids.discharge, prescription_id: ids.prescription })
  expect(first[1]).toMatchObject({ order_id: ids.order, location_id: ids.location, quantity: 5, expected_stock_unit: 'tablet' })
  expect(second).toEqual(first)
  expect(controls.acknowledged).toHaveBeenCalledOnce()
})

it('conceals discharge patient and order immediately if admissions access is removed', async () => {
  controls.canRead = true
  controls.safety.mockResolvedValue({ data: context })
  controls.load.mockResolvedValue({ data: [row], page: { has_next: false } })
  const client = new QueryClient()
  const view = () => <QueryClientProvider client={client}><TakeHomeDischargeSupply pharmacy discharge={ids.discharge} /></QueryClientProvider>
  const { rerender } = render(view())
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Review stock issue' }))
  await screen.findByText('Sample allergen')
  const features = controls.features
  try {
    controls.features = ['pharmacy', 'patients']
    rerender(view())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('Sample allergen')
    expect(document.body).not.toHaveTextContent(row.patient_display_name)
  } finally {
    controls.features = features
  }
})

it('conceals the open issue form and retained prescription if a fresh queue check is denied', async () => {
  controls.canRead = true
  controls.safety.mockResolvedValue({ data: context })
  controls.load.mockResolvedValueOnce({ data: [row], page: { has_next: false } })
  const client = new QueryClient()
  render(<QueryClientProvider client={client}>
    <TakeHomeDischargeSupply pharmacy discharge={ids.discharge} />
  </QueryClientProvider>)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Review stock issue' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  await screen.findByText('Sample allergen')

  controls.load.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }))
  await act(async () => { await client.invalidateQueries({ queryKey: ['discharge-prescription-supply'] }) })
  expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByText('Sample allergen')).not.toBeInTheDocument()
  expect(screen.queryByText(row.medication_name)).not.toBeInTheDocument()
})
