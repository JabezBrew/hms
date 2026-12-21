import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { Sidebar, SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { SIDEBARS } from '@/app/routes/routeTypes'
import { ROLES } from '@/shared/constants/roles'
import { resolveSidebarSections, SidebarRenderer } from '../sidebar'

const opsHostMock = vi.hoisted(() => ({ allowed: true }))

vi.mock('@/features/ops/host', () => ({
  isOpsDashboardHost: vi.fn(() => opsHostMock.allowed),
}))

beforeEach(() => {
  opsHostMock.allowed = true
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
})

function renderSidebar({
  sidebar = SIDEBARS.GLOBAL,
  user = { role: ROLES.ADMIN },
  route = '/',
  params = {},
  enabledFeatures,
  inboxCount = 0,
  mobileProbe = false,
} = {}) {
  const sections = resolveSidebarSections({
    sidebar,
    user,
    enabledFeatures,
    inboxCount,
    location: { pathname: route },
    params,
  })

  return render(
    <MemoryRouter initialEntries={[route]}>
      <SidebarProvider>
        <SidebarRenderer sections={sections} badges={{ inbox: inboxCount }} />
        {mobileProbe ? <MobileSidebarProbe /> : null}
      </SidebarProvider>
    </MemoryRouter>,
  )
}

function sidebarHasHref(sections, href) {
  const stack = sections.flatMap((section) => section.items)
  while (stack.length > 0) {
    const item = stack.shift()
    if (item?.href === href) return true
    if (Array.isArray(item?.children)) {
      stack.push(...item.children)
    }
  }
  return false
}

function MobileSidebarProbe() {
  const { openMobile, setOpenMobile } = useSidebar()

  useEffect(() => {
    setOpenMobile(true)
  }, [setOpenMobile])

  return <div data-testid="mobile-sidebar-state">{openMobile ? 'open' : 'closed'}</div>
}

describe('dynamic sidebar', () => {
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

  it('filters contextual items by role', () => {
    renderSidebar({
      sidebar: SIDEBARS.LABORATORY,
      user: { role: ROLES.NURSE },
      route: '/laboratory/orders',
      enabledFeatures: { laboratory: true },
    })

    expect(screen.getByRole('link', { name: /Orders/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Worklist/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Catalog/i })).not.toBeInTheDocument()
  })

  it('filters contextual items by feature flag', () => {
    renderSidebar({
      sidebar: SIDEBARS.ADMIN,
      user: { role: ROLES.ADMIN },
      route: '/admin/organization',
      enabledFeatures: { department_rosters: false },
    })

    expect(screen.getByRole('link', { name: /Organization/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Duty Roster/i })).not.toBeInTheDocument()
  })

  it.each([
    ['duty-roster', 'duty-roster'],
    ['roster-builder', 'duty-roster'],
    ['roster-setup/', 'duty-roster'],
    ['unit-types', 'organization'],
    ['leadership-roles', 'organization'],
  ])('marks only the correct admin link for %s', (path, expected) => {
    const sections = resolveSidebarSections({
      sidebar: SIDEBARS.ADMIN,
      user: {
        role: ROLES.ADMIN,
        id: 'admin',
        adminAccess: { capabilities: ['admin.authority.manage'] },
        accessContext: { facility_id: 'facility', active_profile: 'hospital', features: ['admin', 'department_rosters'] },
      },
      enabledFeatures: { admin: true, department_rosters: true },
      location: { pathname: `/admin/organization/${path}` },
    })
    const active = sections.flatMap(section => section.items).filter(entry => entry.active)
    expect(active.map(entry => entry.key)).toEqual([expected])
  })

  it('marks the active leaf item', () => {
    renderSidebar({
      sidebar: SIDEBARS.BILLING,
      user: { role: ROLES.BILLING },
      route: '/billing/invoices',
      enabledFeatures: { billing: true },
    })

    expect(screen.getByRole('link', { name: /Invoices/i })).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: /Invoices/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: /^Dashboard$/i })).not.toHaveAttribute('aria-current')
  })

  it('opens and marks a global parent group when a child route is active', () => {
    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.LAB_TECHNICIAN },
      route: '/laboratory/orders',
      enabledFeatures: { laboratory: true },
    })

    expect(screen.getByRole('button', { name: /Laboratory/i })).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: /Orders/i })).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: /Orders/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: /Laboratory/i })).not.toHaveAttribute('aria-current')
  })

  it('lets users collapse and reopen the group containing their current page', async () => {
    const user = userEvent.setup()
    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.LAB_TECHNICIAN },
      route: '/laboratory/orders',
      enabledFeatures: { laboratory: true },
    })

    const groupToggle = screen.getByRole('button', { name: /Laboratory/i })
    expect(groupToggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(groupToggle)
    expect(groupToggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(groupToggle)
    expect(groupToggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: /Orders/i })).toHaveAttribute('aria-current', 'page')
  })

  it('renders role-aware shortcuts for contextual sidebars', () => {
    renderSidebar({
      sidebar: SIDEBARS.PATIENT_WORKSPACE,
      user: { role: ROLES.DOCTOR },
      route: '/patients/pat-123',
      params: { id: 'pat-123' },
      enabledFeatures: { inpatient_admissions: true, patient_chronicle: true },
      inboxCount: 4,
    })

    expect(screen.getByText('Shortcuts')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /My Work/i })).toHaveAttribute('href', '/my-work')
    expect(screen.getByRole('link', { name: /Inbox/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Patient Directory/i })).toHaveAttribute('href', '/patients')
    expect(screen.queryByRole('link', { name: /Dashboard/i })).not.toBeInTheDocument()
  })

  it('only offers the Rust facility policy links with the authority grant', () => {
    const runtime = window.__HMS_RUNTIME_CONFIG__
    try {
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
      const user = { role: ROLES.ADMIN }
      const sections = () => resolveSidebarSections({
        sidebar: SIDEBARS.SETTINGS, user, location: { pathname: '/settings' },
      })
      const links = ['/settings/network-access', '/settings/fluid-monitoring', '/settings/scheduled-booking']
      const visible = () => links.filter(href => sidebarHasHref(sections(), href))
      expect(visible()).toEqual([])
      user.adminAccess = { capabilities: ['admin.authority.manage'] }
      expect(visible()).toEqual(links)
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' }
      expect(visible()).toEqual([])
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = runtime
    }
  })

  it('requires a facility grant for the service settings link in Rust mode', () => {
    const previous = window.__HMS_RUNTIME_CONFIG__
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    try {
      const user = { role: ROLES.ADMIN, accessContext: { facility_id: 'facility', features: ['admin'] } }
      const sections = () => resolveSidebarSections({
        sidebar: SIDEBARS.SETTINGS, user, location: { pathname: '/settings' },
      })
      expect(sidebarHasHref(sections(), '/settings/feature-entitlements')).toBe(false)
      user.adminAccess = { capabilities: ['admin.feature_entitlements.manage'] }
      expect(sidebarHasHref(sections(), '/settings/feature-entitlements')).toBe(true)
      user.accessContext.features = []
      expect(sidebarHasHref(sections(), '/settings/feature-entitlements')).toBe(false)
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
  })

  it('resolves ward links from the facility service and active staff grant', () => {
    const previous = window.__HMS_RUNTIME_CONFIG__
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    try {
      const user = {
        role: ROLES.ADMIN,
        accessContext: { facility_id: 'facility', features: ['wards'] },
        adminAccess: { capabilities: [] },
      }
      const sections = (wards = true) => resolveSidebarSections({
        sidebar: SIDEBARS.GLOBAL, user, location: { pathname: '/' }, enabledFeatures: { wards },
      })
      expect(sidebarHasHref(sections(), '/wards')).toBe(false)
      user.adminAccess.capabilities.push('ward.manage_beds')
      expect(sidebarHasHref(sections(), '/wards/new')).toBe(true)
      expect(sidebarHasHref(sections(false), '/wards/new')).toBe(false)
      user.adminAccess.capabilities.push('ward.view')
      expect(sidebarHasHref(sections(), '/wards')).toBe(true)
      expect(sidebarHasHref(sections(), '/wards/new')).toBe(false)
      user.accessContext.features = []
      expect(sidebarHasHref(sections(), '/wards')).toBe(false)
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
  })

  it('opens a single available care area directly and excludes unavailable hospital workflows', () => {
    const previous = window.__HMS_RUNTIME_CONFIG__
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    try {
      renderSidebar({
        user: {
          role: ROLES.DOCTOR,
          adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] },
          accessContext: { features: ['appointments'], patient_visibility: ['demographics'] },
        },
        route: '/care-areas/outpatient',
        enabledFeatures: { outpatient_encounters: true, emergency_encounters: true },
      })
      expect(screen.getByRole('link', { name: 'Outpatient' })).toHaveAttribute('aria-current', 'page')
      expect(screen.queryByRole('button', { name: 'Care Areas' })).not.toBeInTheDocument()
      expect(screen.queryByText(/Inpatient|Ward Board|Emergency/)).not.toBeInTheDocument()
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
  })

  it('renders care-area navigation from enabled workflow modules', () => {
    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.DOCTOR },
      route: '/care-areas/outpatient',
      enabledFeatures: {
        outpatient_encounters: true,
        emergency_encounters: true,
        ward_task_board: true,
        patient_chronicle: true,
        wards: true,
        inpatient_admissions: true,
        nursing_workflows: true,
      },
    })

    expect(screen.getByRole('link', { name: /My Work/i })).toHaveAttribute('href', '/my-work')
    expect(screen.getByRole('button', { name: /Care Areas/i })).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: /Outpatient/i })).toHaveAttribute('href', '/care-areas/outpatient')
    expect(screen.getByRole('link', { name: /Inpatient/i })).toHaveAttribute('href', '/care-areas/inpatient')
    expect(screen.getByRole('link', { name: /Emergency/i })).toHaveAttribute('href', '/care-areas/emergency')
    expect(screen.getByRole('link', { name: /Patient Directory/i })).toBeInTheDocument()
  })

  it('resolves patient workspace links without clinical-data sidebar entries', () => {
    renderSidebar({
      sidebar: SIDEBARS.PATIENT_WORKSPACE,
      user: { role: ROLES.DOCTOR },
      route: '/patients/pat-123',
      params: { id: 'pat-123' },
      enabledFeatures: { patient_chronicle: true, patient_registration: true, wards: true },
    })

    expect(screen.getByRole('link', { name: /Chronicle/i })).toHaveAttribute('href', '/patients/pat-123')
    expect(screen.getByRole('link', { name: /Edit Demographics/i })).toHaveAttribute('href', '/patients/pat-123/edit')
    expect(screen.queryByRole('link', { name: /Ward Round/i })).not.toBeInTheDocument()

    expect(screen.queryByRole('link', { name: /Vitals/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Medications/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Labs/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Notes/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Allergies/i })).not.toBeInTheDocument()
  })

  it('links directly to the canonical profile in Rust mode', () => {
    const previous = window.__HMS_RUNTIME_CONFIG__
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    try {
      renderSidebar({
        sidebar: SIDEBARS.PATIENT_WORKSPACE,
        user: { role: ROLES.DOCTOR },
        route: '/patients/pat-123/profile',
        params: { id: 'pat-123' },
        enabledFeatures: { patient_chronicle: true, patient_registration: true },
      })
      expect(screen.getByRole('link', { name: 'Patient Profile' })).toHaveAttribute('href', '/patients/pat-123/profile')
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
  })

  it('hides patient workspace actions when patient modules are disabled', () => {
    renderSidebar({
      sidebar: SIDEBARS.PATIENT_WORKSPACE,
      user: { role: ROLES.DOCTOR },
      route: '/patients/pat-123',
      params: { id: 'pat-123' },
      enabledFeatures: { patient_chronicle: true, patient_registration: false, wards: false },
    })

    expect(screen.getByRole('link', { name: /Chronicle/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Edit Demographics/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Ward Round/i })).not.toBeInTheDocument()
  })

  it('hides insurance claim navigation when the subfeature is disabled', () => {
    renderSidebar({
      sidebar: SIDEBARS.BILLING,
      user: { role: ROLES.BILLING },
      route: '/billing',
      enabledFeatures: { billing: true, insurance_claims: false },
    })

    expect(screen.getByRole('link', { name: /Invoices/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Claims/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /NHIS/i })).not.toBeInTheDocument()
  })

  it('hides audit navigation when the audit feature is disabled', () => {
    renderSidebar({
      sidebar: SIDEBARS.ADMIN,
      user: {
        role: ROLES.ADMIN,
        adminAccess: { capabilities: ['admin.audit.view', 'admin.organization.manage'] },
      },
      route: '/admin/organization',
      enabledFeatures: { audit: false },
    })

    expect(screen.getByRole('link', { name: /Organization/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Audit Logs/i })).not.toBeInTheDocument()
  })

  it('shows the ops dashboard only to users with the system ops capability', () => {
    const regularAdminSections = resolveSidebarSections({
      sidebar: SIDEBARS.ADMIN,
      user: { role: ROLES.ADMIN },
      location: { pathname: '/admin/organization' },
    })

    expect(sidebarHasHref(regularAdminSections, '/system/ops')).toBe(false)

    const opsAdminSections = resolveSidebarSections({
      sidebar: SIDEBARS.ADMIN,
      user: {
        role: ROLES.ADMIN,
        adminAccess: { capabilities: ['system.ops.view'] },
      },
      location: { pathname: '/system/ops' },
    })

    expect(sidebarHasHref(opsAdminSections, '/system/ops')).toBe(true)
  })

  it('hides the ops dashboard on non-ops hosts even with the system ops capability', () => {
    opsHostMock.allowed = false

    renderSidebar({
      sidebar: SIDEBARS.ADMIN,
      user: {
        role: ROLES.ADMIN,
        adminAccess: { capabilities: ['system.ops.view'] },
      },
      route: '/system/ops',
    })

    expect(screen.queryByRole('link', { name: /Ops Dashboard/i })).not.toBeInTheDocument()
  })

  it('hides feature-gated entries until feature flags are known', () => {
    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.LAB_TECHNICIAN },
      route: '/laboratory/orders',
    })

    expect(screen.queryByRole('button', { name: /Laboratory/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Orders/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Dashboard/i })).not.toBeInTheDocument()
  })

  it('keeps always-on dashboard navigation visible without feature flags', () => {
    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.ADMIN },
      route: '/dashboards/admin',
    })

    expect(screen.getByRole('link', { name: /Dashboard/i })).toBeInTheDocument()
  })

  it('closes the mobile sidebar after a top-level navigation link is selected', async () => {
    window.innerWidth = 390
    const user = userEvent.setup()

    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.ADMIN },
      enabledFeatures: { patient_chronicle: true },
      mobileProbe: true,
    })

    await waitFor(() => {
      expect(screen.getByTestId('mobile-sidebar-state')).toHaveTextContent('open')
    })

    await user.click(screen.getByRole('link', { name: /Patient Directory/i }))

    expect(screen.getByTestId('mobile-sidebar-state')).toHaveTextContent('closed')
  })

  it('closes the mobile sidebar after a nested navigation link is selected', async () => {
    window.innerWidth = 390
    const user = userEvent.setup()

    renderSidebar({
      sidebar: SIDEBARS.GLOBAL,
      user: { role: ROLES.LAB_TECHNICIAN },
      route: '/laboratory/orders',
      enabledFeatures: { laboratory: true },
      mobileProbe: true,
    })

    await waitFor(() => {
      expect(screen.getByTestId('mobile-sidebar-state')).toHaveTextContent('open')
    })

    await user.click(screen.getByRole('link', { name: /Orders/i }))

    expect(screen.getByTestId('mobile-sidebar-state')).toHaveTextContent('closed')
  })
})
