import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { Sidebar, SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { AppSidebar, ChronicleNavigation, resolveSidebarSections } from '../sidebar'

const session = vi.hoisted(() => ({}))
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: session.user }) }))
vi.mock('@/hooks/useSystemQueries', () => ({ useSystemCapabilities: () => ({ data: { features: session.enabledFeatures } }) }))
vi.mock('@/features/inbox/hooks', () => ({ useInboxCount: () => ({ count: session.inboxCount }) }))

beforeEach(() => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' })
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: 1024,
  })
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: query === '(width < 64rem)' && window.innerWidth < 1024,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const outpatient = [
  'patients', 'appointments', 'encounters', 'billing', 'nhis', 'laboratory', 'pharmacy',
  'inventory', 'referrals', 'dashboards', 'admin',
]
const hospital = [...outpatient, 'wards', 'admissions', 'nursing', 'department_rosters', 'emergency']
const permissions = {
  doctor: ['appointment.view', 'encounter.manage', 'clinical_documentation.view', 'clinical_documentation.manage',
    'ward.view', 'admission.manage', 'laboratory.order.manage', 'referral.manage'],
  nurse: ['appointment.view', 'clinical_documentation.view', 'nursing.task.manage', 'ward.view', 'admission.manage', 'referral.manage'],
  receptionist: ['appointment.view', 'appointment.manage', 'patient.create', 'patient.update', 'admission.manage'],
  lab_technician: ['laboratory.order.manage', 'laboratory.result.verify', 'laboratory.catalog.manage'],
  pharmacist: ['pharmacy.dispense', 'inventory.view', 'inventory.manage', 'controlled_substance.manage'],
  store_keeper: ['inventory.view', 'inventory.manage'],
  billing: ['billing.view', 'billing.manage', 'nhis.claim.manage'],
}
// Exercise the owner case: an administrator holding every departmental grant
// must still see only the administration destinations.
permissions.admin = [...new Set(Object.values(permissions).flat()), 'admin.authority.manage',
  'admin.staff.manage', 'admin.feature_entitlements.manage', 'roster.view', 'roster.manage']

const visibility = {
  doctor: ['full_clinical'], nurse: ['full_clinical'], lab_technician: ['laboratory'],
  pharmacist: ['prescription'], billing: ['billing'],
}

function persona(role, profile = 'hospital') {
  const inpatient = profile === 'hospital'
  const stock = role === 'store_keeper'
  const features = inpatient ? hospital : outpatient
  const capabilities = [
    'auth.me.view', 'system.deployment_capabilities.view',
    ...(stock ? [] : ['patient.demographics.view', 'dashboard.view', 'notification.view']), ...permissions[role],
  ].filter(permission => inpatient || !/^(ward|nursing|admission|roster)\./.test(permission))
  return {
    user: {
      role, id: 'staff', adminAccess: { capabilities },
      accessContext: {
        facility_id: 'facility', active_profile: profile, features: stock ? ['inventory'] : features,
        patient_visibility: stock ? [] : ['demographics', ...(visibility[role] || [])],
      },
    },
    enabledFeatures: {
      ...Object.fromEntries(features.map(feature => [feature, true])),
      patient_registration: true, patient_chronicle: true, outpatient_encounters: true, clinical_notes: true,
      audit: true, insurance_claims: true, ward_task_board: inpatient, inpatient_admissions: inpatient,
      nursing_workflows: inpatient, discharge_workflows: inpatient, emergency_encounters: inpatient,
    },
  }
}

const destinations = {
  'My Work': '/my-work', 'Ward Board': '/ward-board', Triage: '/triage', Inbox: '/inbox',
  Patients: '/patients', Schedule: '/appointments', Reception: '/dashboards/reception',
  Appointments: '/appointments', Admissions: '/admissions/requests',
  Laboratory: '/laboratory/dashboard', 'Test Catalog': '/laboratory/catalog',
  Dispensing: '/pharmacy/dispensing', Stock: '/inventory', Procurement: '/inventory/procurement',
  'Overview & Cash': '/billing', 'Invoices & Payments': '/billing/invoices',
  'Insurance & Claims': '/billing/claims', 'Price Catalog': '/billing/catalog',
  Overview: '/dashboards/admin', Organization: '/admin/organization', 'Staff & Access': '/staff',
  'Clinical & Catalog Setup': '/clinical-notes/templates', 'Audit & Operations': '/admin/audit-logs',
  Settings: '/settings',
}
const hospitalMenus = {
  doctor: ['My Work', 'Ward Board', 'Inbox', 'Patients', 'Schedule'],
  nurse: ['Ward Board', 'Triage', 'Inbox', 'Patients', 'Schedule'],
  receptionist: ['Reception', 'Appointments', 'Patients', 'Admissions'],
  lab_technician: ['Laboratory', 'Test Catalog'],
  pharmacist: ['Dispensing', 'Stock', 'Procurement'],
  store_keeper: ['Stock', 'Procurement'],
  billing: ['Overview & Cash', 'Invoices & Payments', 'Insurance & Claims', 'Price Catalog'],
  admin: ['Overview', 'Organization', 'Staff & Access', 'Clinical & Catalog Setup', 'Audit & Operations'],
}
const clinicMenus = {
  ...hospitalMenus,
  doctor: ['My Work', 'Inbox', 'Patients', 'Schedule'],
  nurse: ['My Work', 'Inbox', 'Patients', 'Schedule'],
  receptionist: ['Reception', 'Appointments', 'Patients'],
}

function renderSidebar(actor, route = '/', { mobileProbe = false, inboxCount = 0, clinical = false } = {}) {
  Object.assign(session, actor, { inboxCount })
  return render(
    <MemoryRouter initialEntries={[route]}>
      <SidebarProvider>
        {clinical ? <ChronicleNavigation /> : <AppSidebar />}
        {mobileProbe && <MobileSidebarProbe />}
      </SidebarProvider>
    </MemoryRouter>,
  )
}

function MobileSidebarProbe() {
  const { openMobile, setOpenMobile } = useSidebar()

  useEffect(() => {
    setOpenMobile(true)
  }, [setOpenMobile])

  return <div data-testid="mobile-sidebar-state">{openMobile ? 'open' : 'closed'}</div>
}

describe('workspace navigation', () => {
  it('returns the rail space to narrow workspaces without remounting the workflow or changing the desktop preference', async () => {
    const user = userEvent.setup()
    const media = Object.assign(new EventTarget(), { matches: false })
    window.matchMedia.mockImplementation(query => query === '(width < 64rem)'
      ? media
      : Object.assign(new EventTarget(), { matches: false }))
    const resize = (narrow) => act(() => {
      media.matches = narrow
      media.dispatchEvent(new Event('change'))
    })
    const onOpenChange = vi.fn()
    const { container } = render(
      <SidebarProvider open onOpenChange={onOpenChange}>
        <SidebarTrigger />
        <Sidebar><nav aria-label="Workspace links" /></Sidebar>
        <input aria-label="In-progress form" />
      </SidebarProvider>,
    )
    const trigger = screen.getByRole('button', { name: 'Toggle Sidebar' })
    const draft = screen.getByRole('textbox')
    await user.type(draft, 'draft')
    expect(container.querySelector('[data-slot="sidebar-gap"]')).toBeInTheDocument()
    resize(true)
    expect(container.querySelector('[data-slot="sidebar-gap"]')).toBeNull()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    expect(await screen.findByRole('dialog', { name: 'Navigation' })).toBeVisible()
    expect(screen.getByRole('navigation', { name: 'Workspace links' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    resize(false)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(container.querySelector('[data-slot="sidebar-gap"]')).toBeInTheDocument()
    expect(screen.getByRole('textbox')).toBe(draft)
    expect(draft).toHaveValue('draft')
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('excludes collapsed offscreen navigation from keyboard traversal', async () => {
    const user = userEvent.setup()
    render(
      <SidebarProvider defaultOpen={false}>
        <SidebarTrigger />
        <Sidebar><nav aria-label="Workspace links" /></Sidebar>
      </SidebarProvider>,
    )
    const nav = screen.getByRole('navigation').closest('[data-slot="sidebar"]')
    expect(nav).toHaveAttribute('inert')
    await user.click(screen.getByRole('button', { name: 'Toggle Sidebar' }))
    expect(nav).not.toHaveAttribute('inert')
  })

  it('preserves editor shortcuts while keeping global navigation shortcuts available', () => {
    render(
      <SidebarProvider>
        <SidebarTrigger />
        <label htmlFor="workflow-notes">Workflow notes</label>
        <textarea id="workflow-notes" />
        <div contentEditable aria-label="Formatted notes" />
      </SidebarProvider>,
    )

    const trigger = screen.getByRole('button', { name: 'Toggle Sidebar' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    fireEvent.keyDown(screen.getByLabelText('Workflow notes'), { key: 'b', ctrlKey: true })
    fireEvent.keyDown(screen.getByLabelText('Formatted notes'), { key: 'b', metaKey: true })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  for (const [profile, menus] of Object.entries({ hospital: hospitalMenus, clinic: clinicMenus })) {
    it.each(Object.entries(menus))(`renders the exact flat ${profile} menu for %s`, (role, labels) => {
      renderSidebar(persona(role, profile), '/settings/profile')
      const links = screen.getAllByRole('link')
      expect(links.map(link => [link.textContent, link.getAttribute('href')]))
        .toEqual([...labels, 'Settings'].map(label => [label, destinations[label]]))
      expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
      expect(screen.queryByText('Shortcuts')).not.toBeInTheDocument()
    })
  }

  it('keeps the same doctor menu through department and patient deep links', () => {
    const actor = persona('doctor')
    for (const pathname of ['/patients/record/profile', '/patients/record/chronicle', '/laboratory/orders',
      '/settings', '/admin/organization/duty-roster', '/appointments', '/ward-board', '/my-work']) {
      const sections = resolveSidebarSections({ ...actor, location: { pathname } })
      expect(sections).toHaveLength(1)
      expect(sections[0].items.map(item => item.label)).toEqual(hospitalMenus.doctor)
    }
  })

  it('drops prior account links and counts on an in-place session change', () => {
    const navigation = () => <MemoryRouter><SidebarProvider><AppSidebar /></SidebarProvider></MemoryRouter>
    Object.assign(session, persona('doctor'), { inboxCount: 4 })
    const { rerender } = render(navigation())
    expect(screen.getByRole('link', { name: 'Inbox 4' })).toBeInTheDocument()
    Object.assign(session, persona('billing'))
    rerender(navigation())
    expect(screen.getAllByRole('link').map(link => link.textContent))
      .toEqual([...hospitalMenus.billing, 'Settings'])
  })

  it.each([
    ['admin', '/admin/organization/roster-builder', 'Staff & Access'],
    ['admin', '/admin/organization/duty-roster/', 'Staff & Access'],
    ['admin', '/admin/organization/unit-types', 'Organization'],
    ['billing', '/billing/invoices/example', 'Invoices & Payments'],
    ['billing', '/billing/payments', 'Invoices & Payments'],
    ['lab_technician', '/laboratory/orders', 'Laboratory'],
    ['doctor', '/wards/ward/board', 'Ward Board'],
  ])('highlights a single %s workspace for %s', (role, route, label) => {
    renderSidebar(persona(role), route)
    const link = screen.getByRole('link', { current: 'page' })
    expect(link).toHaveAccessibleName(label)
    expect(link).toHaveAttribute('data-active', 'true')
  })

  it('hides ward access independently on session grant, session service or deployment loss', () => {
    for (const remove of [
      actor => { actor.user.adminAccess.capabilities = actor.user.adminAccess.capabilities.filter(value => value !== 'ward.view') },
      actor => { actor.user.accessContext.features = hospital.filter(value => value !== 'wards') },
      actor => { actor.enabledFeatures.wards = false },
    ]) {
      const actor = persona('doctor')
      remove(actor)
      const items = resolveSidebarSections({ ...actor, location: { pathname: '/' } }).flatMap(section => section.items)
      expect(items.map(item => item.href)).not.toContain('/ward-board')
    }
  })

  it('omits the claims workspace when insurance is disabled', () => {
    const actor = persona('billing')
    actor.enabledFeatures.insurance_claims = false
    actor.enabledFeatures.nhis = false
    renderSidebar(actor)
    expect(screen.queryByRole('link', { name: /Claims/ })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Coverage & Payers' })).toHaveAttribute('href', '/billing/insurance')
    expect(screen.getByRole('link', { name: 'Invoices & Payments' })).toBeInTheDocument()
  })

  it('keeps Settings available without exposing operational queues on role alone', () => {
    const actor = persona('admin', 'clinic')
    actor.user.adminAccess.capabilities = []
    renderSidebar(actor)
    expect(screen.getAllByRole('link').map(link => link.textContent)).toEqual(['Settings'])
  })

  it('preserves the scoped duty roster handoff without implying staff directory authority', () => {
    const actor = persona('admin')
    actor.user.adminAccess.capabilities = []
    renderSidebar(actor)
    expect(screen.getByRole('link', { name: 'Staff & Access' })).toHaveAttribute('href', '/admin/organization/duty-roster')
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })

  it('keeps sole catalog managers out of lab work while preserving their session-only setup destination', () => {
    const { user } = persona('lab_technician')
    user.adminAccess.capabilities = ['laboratory.catalog.manage']
    user.accessContext.patient_visibility = []
    renderSidebar({ user, enabledFeatures: undefined })
    expect(screen.getByRole('link', { name: 'Catalog administration' })).toHaveAttribute('href', '/laboratory/catalog-administration')
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })

  it('hides feature-gated links while deployment flags are pending', () => {
    const { user } = persona('lab_technician')
    user.adminAccess.capabilities = ['system.deployment_capabilities.view', 'laboratory.order.manage', 'patient.demographics.view']
    renderSidebar({ user, enabledFeatures: undefined })
    expect(screen.getAllByRole('link').map(link => link.textContent)).toEqual(['Settings'])
  })

  it.each([[0, 'Inbox'], [3, 'Inbox 3'], [100, 'Inbox 99+']])('renders actionable count %d in the Inbox link', (inboxCount, label) => {
    renderSidebar(persona('doctor'), '/inbox', { inboxCount })
    expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName(label)
  })

  it.each([['hospital', 'Ward Board'], ['clinic', 'My Work']])('retains the %s clinical shortcuts', (profile, shortcut) => {
    renderSidebar(persona('doctor', profile), '/patients/record/chronicle', { clinical: true, inboxCount: 2 })
    expect(screen.getByText('Chronicle')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: shortcut })).toHaveAttribute('href', destinations[shortcut])
    expect(screen.getByRole('link', { name: 'Inbox 2' })).toHaveAttribute('href', '/inbox')
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })

  it.each(['Patients', 'Settings'])('closes the mobile sidebar after selecting %s', async label => {
    window.innerWidth = 390
    const user = userEvent.setup()
    renderSidebar(persona('doctor'), '/', { mobileProbe: true })
    await waitFor(() => expect(screen.getByTestId('mobile-sidebar-state')).toHaveTextContent('open'))
    await user.click(screen.getByRole('link', { name: label }))
    expect(screen.getByTestId('mobile-sidebar-state')).toHaveTextContent('closed')
  })
})
