import { useLocation } from 'react-router-dom'

import { rosterPaths } from '@/features/admin/roster/access'
import { useSystemCapabilities } from '@/hooks/useSystemQueries'
import { useAuth } from '@/lib/auth'
import { WorkspaceNav } from '@/shared/components/page/WorkspaceNav'
import { ROLES } from '@/shared/constants/roles'
import { canOpenWorkspace } from '@/shared/lib/workspaceAccess'

const tab = (label, href, aliases = []) => ({ label, href, aliases })

const departmentViews = [
  {
    label: 'Laboratory',
    tabs: [
      tab('Worklist', '/laboratory/dashboard'),
      tab('Orders', '/laboratory/orders'),
      tab('Results', '/laboratory/results'),
    ],
  },
  {
    label: 'Laboratory catalog',
    tabs: [
      tab('Test Catalog', '/laboratory/catalog'),
      tab('Catalog Administration', '/laboratory/catalog-administration'),
    ],
  },
  {
    label: 'Stock',
    tabs: [
      tab('Overview', '/inventory'),
      tab('Stock Levels', '/inventory/items'),
      tab('Controlled', '/inventory/controlled'),
      {
        label: 'Transfers & Requests',
        views: [
          tab('Transfers', '/inventory/transfers'),
          tab('Stock Requests', '/inventory/requisitions'),
          tab('Internal Requests', '/inventory/internal-requisitions'),
          tab('Standing Orders', '/inventory/standing-orders'),
        ],
      },
      tab('Locations', '/inventory/locations'),
      tab('Analytics', '/inventory/analytics'),
    ],
  },
  {
    label: 'Procurement',
    tabs: [
      tab('Requisitions', '/inventory/procurement'),
      tab('Purchase Orders', '/inventory/purchase-orders'),
      tab('GRNs', '/inventory/grns'),
      tab('Suppliers', '/inventory/suppliers'),
      {
        label: 'Catalog & Categories',
        views: [tab('Catalog', '/inventory/catalog'), tab('Categories', '/inventory/categories')],
      },
    ],
  },
  {
    label: 'Overview & Cash',
    tabs: [
      tab('Overview', '/billing'),
      tab('Cash Sessions', '/billing/cash-sessions'),
      tab('Reconciliation', '/billing/psp'),
    ],
  },
  {
    label: 'Invoices & Payments',
    tabs: [
      tab('Invoices', '/billing/invoices'),
      tab('Payments', '/billing/payments'),
      tab('Discharge Clearance', '/billing/discharges'),
    ],
  },
  {
    label: 'Insurance & Claims',
    tabs: [
      tab('Claims', '/billing/claims'),
      tab('NHIS', '/billing/nhis'),
      tab('Coverage & Payers', '/billing/insurance'),
      tab('Service Mappings', '/billing/nhis/mappings'),
    ],
  },
]

const administrationViews = [
  {
    label: 'Staff & Access',
    tabs: [
      tab('Staff Directory', '/staff'),
      tab('Access Grants', '/admin/access-grants'),
      tab('Duty Roster', rosterPaths.duty, [rosterPaths.setup, rosterPaths.builder]),
    ],
  },
  {
    label: 'Organization',
    tabs: [
      tab('Units & Clinics', '/admin/organization'),
      tab('Wards & Beds', '/wards'),
      tab('Unit Types', '/admin/organization/unit-types'),
      tab('Bookable Services', '/appointments/services'),
    ],
  },
  {
    label: 'Clinical & Catalog Setup',
    tabs: [
      tab('Note Templates', '/clinical-notes/templates'),
      tab('Lab Catalog Admin', '/laboratory/catalog-administration'),
      tab('Billing Catalog', '/billing/catalog'),
      tab('Inventory Catalog', '/inventory/catalog'),
      tab('Categories', '/inventory/categories'),
    ],
  },
  {
    label: 'Audit & Operations',
    tabs: [
      tab('Audit Logs', '/admin/audit-logs'),
      tab('Ops Dashboard', '/system/ops'),
    ],
  },
]

function indexViews(groups) {
  const byPath = new Map()
  for (const group of groups) {
    for (const item of group.tabs) {
      for (const view of item.views ?? [item]) {
        for (const path of [view.href, ...view.aliases]) {
          byPath.set(path, { group, item, view })
        }
      }
    }
  }
  return byPath
}

const administration = indexViews(administrationViews)
const departments = indexViews(departmentViews)

// Resolve the most specific path before filtering. A denied detail link must
// never select its broader parent (for example, /billing or /inventory).
function currentView(index, pathname) {
  let path = pathname
  while (path) {
    // The cash overview owns only its exact URL, not sibling billing pages.
    if (path === '/billing' && path !== pathname) return null
    if (index.has(path)) return index.get(path)
    path = path.slice(0, path.lastIndexOf('/'))
  }
  return null
}

function AuthorizedTabs({ admin, department }) {
  const { user } = useAuth()
  const { data } = useSystemCapabilities()
  const current = (user?.role ?? user?.user_type) === ROLES.ADMIN && admin ? admin : department
  if (!current || !user) return null
  const permitted = ({ href }) => canOpenWorkspace(user, href, data?.features)
  if (!permitted(current.view)) return null

  const items = current.group.tabs.flatMap(item => {
    if (!item.views) return permitted(item) ? [item] : []
    const views = item.views.filter(permitted)
    if (views.length < 2) return views
    const href = current.item === item ? current.view.href : views[0].href
    return [{ label: item.label, href }]
  })

  return (
    <>
      <WorkspaceNav label={current.group.label} items={items} activeHref={current.view.href} />
      {current.item.views && (
        <WorkspaceNav
          label={current.item.label}
          items={current.item.views.filter(permitted)}
          activeHref={current.view.href}
          className="bg-muted/40 pt-0"
        />
      )}
    </>
  )
}

export function WorkspaceTabs() {
  const { pathname } = useLocation()
  if (/^\/wards\/[^/]+\/board\/?$/i.test(pathname)) return null
  const path = pathname.toLowerCase().replace(/\/+$/, '')
  const admin = currentView(administration, path)
  const department = currentView(departments, path)
  return admin || department ? <AuthorizedTabs admin={admin} department={department} /> : null
}
