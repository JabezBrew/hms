import { getV2ClientScopeKey } from '@/lib/api/v2/client'
import { authorizationIdentity } from '@/shared/lib/authorizationScope'
import { bindModeledNetworkGuard } from '@/tests/networkClockModel'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { catalogFixture } from '@/tests/staticCatalogFixture'
import { PageMetaProvider } from '@/shared/hooks/usePageMeta'
import FacilityServicesPage from './FacilityServicesPage'

let fixture, binding, capabilities, writes, reads, rejection, failRefresh, policy, chartReads
const asJson = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
function bindUser() {
  const { user } = fixture
  binding = bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user),
    principal: { id: user.id, facility_id: user.accessContext.facility_id, active_profile: user.accessContext.active_profile },
    readOwnerValue: JSON.stringify([user.id, user.accessContext]),
  })
  binding.update(fixture.network)
}

beforeEach(() => {
  fixture = catalogFixture()
  fixture.user.accessContext.features.push('admin')
  fixture.user.adminAccess.capabilities.push('admin.feature_entitlements.manage')
  // A workflow write needs the full authenticated principal, including the active profile.
  fixture.binding.release()
  bindUser()
  capabilities = {
    facility_id: fixture.user.accessContext.facility_id, facility_code: 'QA', deployment_profile: 'hospital',
    profile_label: 'Hospital', features: {
      patients: true, appointments: true, encounters: true, billing: false, nhis: false, wards: false,
      admissions: false, nursing: false, emergency: false, laboratory: true, pharmacy: true, inventory: true,
      referrals: true, dashboards: true, admin: true, department_rosters: false,
    },
  }
  writes = []
  reads = 0
  chartReads = 0
  policy = { require_care_team: false, version: 0 }
  rejection = null
  failRefresh = false
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const path = new URL(url, 'https://example.test').pathname
    if (path === '/api/v2/system/deployment-capabilities') {
      reads += 1
      if (failRefresh && writes.length) return asJson({}, 503)
      return asJson({ data: capabilities })
    }
    if (path === '/api/v2/admin/chronicle-access') {
      if (init.method === 'GET') {
        chartReads++
        if (!policy || (failRefresh && writes.length)) return asJson({}, 404)
        return asJson({ data: policy })
      }
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body)
        writes.push(['chart-access', body])
        if (rejection) return asJson({ error: { code: rejection.code, message: 'Internal failure details' } }, rejection.status)
        policy = { require_care_team: body.require_care_team, version: policy.version + 1 }
        return asJson({ data: policy })
      }
    }
    if (path.startsWith('/api/v2/admin/features/') && init.method === 'PATCH') {
      const id = path.split('/').at(-1)
      const body = JSON.parse(init.body)
      writes.push([id, body])
      if (rejection) return asJson({ error: { code: rejection.code, message: 'Internal failure details' } }, rejection.status)
      const { enabled } = body
      capabilities.features[id] = enabled
      if (id === 'admissions') Object.assign(capabilities.features, { wards: enabled, nursing: enabled })
      if (id === 'nhis' && enabled) capabilities.features.billing = true
      if (id === 'pharmacy' && enabled) capabilities.features.inventory = true
      return asJson({ data: { feature: id, enabled, override_enabled: enabled, profile_default: false } })
    }
    throw new Error('Unexpected service request')
  }))
})

afterEach(() => {
  cleanup()
  binding.release()
  fixture.reset()
  vi.restoreAllMocks()
})

function open() {
  return render(<MemoryRouter><PageMetaProvider><FacilityServicesPage /></PageMetaProvider></MemoryRouter>, { wrapper: fixture.wrapper })
}

async function review(name) {
  fireEvent.click(await screen.findByRole('switch', { name }))
  return within(await screen.findByRole('alertdialog'))
}

it('changes the three inpatient services in one confirmed request and checks the updated facility', async () => {
  open()
  expect(await screen.findByText('QA · Outpatient')).toBeVisible()
  expect(screen.getAllByRole('switch')).toHaveLength(7)
  expect(chartReads).toBe(0)
  expect(screen.queryByText(/Toggle Scope|Global/)).toBeNull()
  const dialog = await review('Inpatient care')
  expect(dialog.getByText(/Emergency care stays as configured/)).toBeVisible()
  expect(writes).toEqual([])
  fireEvent.click(dialog.getByRole('button', { name: 'Turn on' }))
  await screen.findByText('Inpatient care turned on.')
  expect(screen.getByText('QA · Hospital')).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Emergency care' })).not.toBeChecked()
  expect(screen.queryByRole('link', { name: 'Manage staff access' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Add a ward' })).toBeNull()
  expect(writes).toEqual([['admissions', { enabled: true }]])
  expect(reads).toBe(2)
})

it('enables emergency intake without inpatient services and can turn it off again', async () => {
  open()
  const dialog = await review('Emergency care')
  expect(dialog.getByText(/Inpatient care stays as configured/)).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Turn on' }))
  await screen.findByText('Emergency care turned on.')
  expect(screen.getByText('QA · Outpatient')).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Inpatient care' })).not.toBeChecked()
  expect(screen.getByRole('switch', { name: 'Emergency care' })).toBeChecked()
  fireEvent.click((await review('Emergency care')).getByRole('button', { name: 'Turn off' }))
  await screen.findByText('Emergency care turned off.')
  expect(screen.getByRole('switch', { name: 'Emergency care' })).not.toBeChecked()
  expect(writes).toEqual([['emergency', { enabled: true }], ['emergency', { enabled: false }]])
})

it('offers setup links for authorized staff according to the current facility services', async () => {
  fixture.user.adminAccess.capabilities.push('admin.authority.manage', 'ward.manage_beds')
  Object.assign(capabilities.features, { admissions: true, nursing: true, wards: true })
  open()
  expect(await screen.findByRole('link', { name: 'Manage staff access' })).toHaveAttribute('href', '/admin/access-grants')
  expect(screen.getByRole('link', { name: 'Add a ward' })).toHaveAttribute('href', '/wards/new')
})

it('cancels without a write, then enables claims and verifies billing is linked', async () => {
  open()
  const dialog = await review('NHIS claims')
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  expect(writes).toEqual([])
  fireEvent.click((await review('NHIS claims')).getByRole('button', { name: 'Turn on' }))
  await screen.findByText('NHIS claims turned on.')
  expect(screen.getByRole('switch', { name: 'Billing' })).toBeChecked()
  expect(screen.getByRole('switch', { name: 'Billing' })).toBeDisabled()
  expect(writes).toEqual([['nhis', { enabled: true }]])
})

it('keeps inventory on while pharmacy is dispensing', async () => {
  capabilities.features.pharmacy = false
  capabilities.features.inventory = false
  open()
  const dialog = await review('Pharmacy')
  expect(dialog.getByText(/also turns on inventory/)).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Turn on' }))
  await screen.findByText('Pharmacy turned on.')
  expect(screen.getByRole('switch', { name: 'Inventory' })).toBeChecked()
  expect(screen.getByRole('switch', { name: 'Inventory' })).toBeDisabled()
  expect(writes).toEqual([['pharmacy', { enabled: true }]])
})

it('keeps services active on a blocked shutdown and renders only a safe explanation', async () => {
  rejection = { status: 409, code: 'feature_open_work' }
  open()
  const dialog = await review('Laboratory')
  expect(dialog.getByText(/maintenance window/)).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Turn off' }))
  await screen.findByText(/still has open work/)
  expect(screen.getByRole('switch', { name: 'Laboratory' })).toBeChecked()
  expect(screen.queryByText(/Internal failure details/)).toBeNull()
  expect(writes).toHaveLength(1)
})

it.each([
  ['password_confirmation_required', 'Confirm your password before changing facility services.'],
  ['passkey_verification_required', 'Verify your passkey before changing facility services.'],
])('explains a 403 %s without replaying or claiming an uncertain change', async (code, message) => {
  rejection = { status: 403, code }
  open()
  fireEvent.click((await review('Laboratory')).getByRole('button', { name: 'Turn off' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.queryByText(/could not be confirmed|Internal failure details|Laboratory turned off/)).toBeNull()
  expect(screen.getByRole('switch', { name: 'Laboratory' })).toBeChecked()
  expect(writes).toEqual([['laboratory', { enabled: false }]])
})

it('keeps an unconfirmed service change distinct from a password prompt', async () => {
  rejection = { status: 409, code: 'feature_entitlement_update_write_unconfirmed' }
  open()
  fireEvent.click((await review('Laboratory')).getByRole('button', { name: 'Turn off' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The change could not be confirmed.')
  expect(screen.queryByText(/Confirm your password|Verify your passkey|Internal failure details/)).toBeNull()
  expect(writes).toEqual([['laboratory', { enabled: false }]])
})

it('does not infer management rights from an admin role alone', async () => {
  fixture.user.role = 'admin'
  fixture.user.adminAccess.capabilities.pop()
  open()
  expect(await screen.findByText('Facility administration access required')).toBeVisible()
  expect(reads).toBe(0)
})

it('rejects a cross-facility capabilities response', async () => {
  capabilities.facility_id = 'different'
  open()
  await screen.findByText('Facility services unavailable')
  expect(screen.queryByRole('switch')).toBeNull()
})

it('disables all changes on a read-only connection', async () => {
  fixture.network.decision.read_only = true
  open()
  expect(await screen.findByRole('switch', { name: 'Pharmacy' })).toBeDisabled()
  expect(writes).toEqual([])
})

it('withholds success when the verification read fails after an accepted change', async () => {
  failRefresh = true
  open()
  fireEvent.click((await review('Pharmacy')).getByRole('button', { name: 'Turn off' }))
  await screen.findByText('Facility services unavailable')
  expect(screen.queryByText('Pharmacy turned off.')).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(writes).toEqual([['pharmacy', { enabled: false }]])
})

it('requires an explicit choice for a partially enabled inpatient workflow', async () => {
  capabilities.features.wards = true
  open()
  await screen.findByText('QA · Custom inpatient settings')
  expect(screen.queryByRole('switch', { name: 'Inpatient care' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
  const dialog = within(await screen.findByRole('alertdialog'))
  fireEvent.click(dialog.getByRole('button', { name: 'Turn off' }))
  await screen.findByText('QA · Outpatient')
  expect(writes).toEqual([['admissions', { enabled: false }]])
})

it.each(['pharmacy', 'emergency'])('does not assume a missing %s service is off', async key => {
  delete capabilities.features[key]
  open()
  await screen.findByText('Facility services unavailable')
  expect(screen.queryByRole('switch')).toBeNull()
})

function openChartAccess() {
  binding.release()
  fixture.user.adminAccess.capabilities.push('admin.authority.manage')
  fixture.user.email = 'synthetic@example.test'
  fixture.user.accessContext.auth_security = { privileged_actions_allowed: true }
  fixture.auth.reauthenticate = vi.fn().mockResolvedValue(fixture.user)
  bindUser()
  open()
}

const chartSwitch = () => screen.findByRole('switch', { name: 'Require care team' })
const saveChart = () => fireEvent.click(screen.getByRole('button', { name: 'Save change' }))

it('reviews and verifies each direction of the care requirement without changing staff or services', async () => {
  openChartAccess()
  expect(await chartSwitch()).not.toBeChecked()
  fireEvent.click(await chartSwitch())
  expect(within(screen.getByRole('dialog')).getByText(/staff need clinical access and a care relationship/i)).toBeVisible()
  expect(screen.getByRole('dialog')).toHaveTextContent('This applies to QA.')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(writes).toHaveLength(0)
  fireEvent.click(await chartSwitch())
  saveChart()
  await screen.findByText('Chart access updated.')
  expect(await chartSwitch()).toBeChecked()
  fireEvent.click(await chartSwitch())
  expect(within(screen.getByRole('dialog')).getByText(/existing permissions still apply/i)).toBeVisible()
  saveChart()
  await screen.findByText('Chart access updated.')
  expect(await chartSwitch()).not.toBeChecked()
  expect(writes).toEqual([
    ['chart-access', { require_care_team: true, expected_version: 0 }],
    ['chart-access', { require_care_team: false, expected_version: 1 }],
  ])
  expect(chartReads).toBe(3)
  expect(fixture.auth.reauthenticate).not.toHaveBeenCalled()
})

it('leaves services usable without guessing the policy on an older server', async () => {
  policy = null
  openChartAccess()
  await screen.findByText('Chart access settings are unavailable.')
  expect(screen.queryByRole('switch', { name: 'Require care team' })).toBeNull()
  expect(await screen.findByRole('switch', { name: 'Laboratory' })).toBeEnabled()
  policy = { require_care_team: false, version: 2 }
  fireEvent.click(screen.getByRole('button', { name: 'Refresh chart access' }))
  expect(await chartSwitch()).not.toBeChecked()
})

it('does not offer a chart access change from an offsite connection with other write privileges', async () => {
  fixture.network.decision.classification = 'offsite'
  openChartAccess()
  expect(await chartSwitch()).toBeDisabled()
  expect(screen.getByText(/Connect to the facility network/)).toBeVisible()
  expect(writes).toEqual([])
})

it('does not allow a change when the server sends an invalid policy version', async () => {
  policy = { version: -1, require_care_team: true }
  openChartAccess()
  await screen.findByText('Chart access settings are unavailable.')
  expect(screen.queryByRole('switch', { name: 'Require care team' })).toBeNull()
  expect(writes).toEqual([])
})

it('keeps an uncertain change distinct from an expired sign-in and never replays the change', async () => {
  rejection = { status: 409, code: 'chronicle_access_write_unconfirmed' }
  openChartAccess()
  fireEvent.click(await chartSwitch())
  saveChart()
  await screen.findByText(/The change could not be confirmed/)
  expect(screen.queryByText(/Chart access updated|Current password|Internal failure details/)).toBeNull()
  expect(writes).toHaveLength(1)
  expect(chartReads).toBe(2)
})

it('does not replay a refused change until the same administrator explicitly confirms it', async () => {
  rejection = { status: 403, code: 'password_confirmation_required' }
  openChartAccess()
  fireEvent.click(await chartSwitch())
  saveChart()
  const password = await screen.findByLabelText('Current password')
  expect(writes).toHaveLength(1)
  expect(fixture.auth.reauthenticate).not.toHaveBeenCalled()
  rejection = null
  fireEvent.change(password, { target: { value: 'synthetic-confirmation' } })
  saveChart()
  await screen.findByText('Chart access updated.')
  expect(fixture.auth.reauthenticate).toHaveBeenCalledOnce()
  expect(writes).toHaveLength(2)
})

it('rejects a change in authority during credential confirmation', async () => {
  rejection = { status: 403, code: 'password_confirmation_required' }
  openChartAccess()
  fixture.auth.reauthenticate.mockResolvedValue({ ...fixture.user, id: 'different-user' })
  fireEvent.click(await chartSwitch())
  saveChart()
  const password = await screen.findByLabelText('Current password')
  fireEvent.change(password, { target: { value: 'synthetic-confirmation' } })
  saveChart()
  await screen.findByText(/sign-in could not be confirmed/)
  expect(writes).toHaveLength(1)
  expect(password.value).toBe('')
})

it('shows a version conflict without retrying or exposing raw errors', async () => {
  rejection = { status: 409, code: 'chronicle_access_version_conflict' }
  openChartAccess()
  fireEvent.click(await chartSwitch())
  policy = { version: 1, require_care_team: true }
  saveChart()
  await screen.findByText(/Someone else changed/)
  expect(await screen.findByText(/staff need clinical access and a care relationship/i)).toBeVisible()
  expect(screen.queryByText(/Internal failure details|Chart access updated/)).toBeNull()
  expect(writes).toHaveLength(1)
})

it('never reports success if the verification read fails', async () => {
  failRefresh = true
  openChartAccess()
  fireEvent.click(await chartSwitch())
  saveChart()
  await screen.findByText(/current setting could not be verified/)
  expect(screen.queryByText('Chart access updated.')).toBeNull()
  expect(screen.queryByRole('switch', { name: 'Require care team' })).toBeNull()
  expect(writes).toHaveLength(1)
})
