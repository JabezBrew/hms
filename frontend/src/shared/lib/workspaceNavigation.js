import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { rosterPaths } from '@/features/admin/roster/access'
import { canOpenWorkspace } from './workspaceAccess'
import { workspaceHome } from './workspaceHome'

const link = (key, label, href, ...activePrefixes) => ({ key, label, href, activePrefixes })
const work = link('my-work', 'My Work', '/my-work', '/care-areas', '/clinics', '/encounters')
const board = link('ward-board', 'Ward Board', '/ward-board', '/wards/:wardId/board')
const triage = link('triage', 'Triage', '/triage')
const inbox = link('inbox', 'Inbox', '/inbox', '/referrals', '/laboratory/results')
const patients = link('patients', 'Patients', '/patients')
const schedule = link('schedule', 'Schedule', '/appointments', '/practitioner-availability', '/schedules')
const stock = link('stock', 'Stock', '/inventory')
const procurement = link('procurement', 'Procurement', '/inventory/procurement', '/inventory/purchase-orders',
  '/inventory/grns', '/inventory/suppliers', '/inventory/catalog', '/inventory/categories')
const dispensing = link('dispensing', 'Dispensing', '/pharmacy/dispensing')
const labAdmin = '/laboratory/catalog-administration'
const catalog = link('lab-catalog', 'Test Catalog', '/laboratory/catalog', labAdmin)
const setup = ['/clinical-notes/templates', labAdmin, '/billing/catalog', '/inventory/catalog', '/inventory/categories']
const staff = ['/staff', '/admin/access-grants', ...Object.values(rosterPaths)]
const organization = ['/admin/organization', '/wards', '/appointments/services']
const audit = ['/admin/audit-logs', '/system/ops']

function menu(role, home, allowed) {
  const first = (key, label, paths) => link(key, label, paths.find(allowed), ...paths)
  switch (role) {
    case 'doctor':
    case 'inpatient_doctor':
    case 'practitioner':
    case 'physician': return [work, board, inbox, patients, schedule]
    case 'nurse':
    case 'head_nurse':
    case 'nurse_practitioner':
      return [home === work.href ? work : board, triage, inbox, patients, schedule]
    case 'front_desk':
    case 'receptionist': return [
      link('reception', 'Reception', '/dashboards/reception', '/clinics'),
      { ...schedule, label: 'Appointments' }, patients, link('admissions', 'Admissions', '/admissions/requests', '/admissions'),
    ]
    case 'lab_technician': return [
      link('laboratory', 'Laboratory', '/laboratory/dashboard', '/laboratory/orders', '/laboratory/results'),
      allowed(catalog.href) ? catalog : link('lab-catalog', 'Catalog administration', labAdmin),
    ]
    case 'pharmacy_tech':
    case 'pharmacist':
    case 'store_keeper':
      return [dispensing, allowed(stock.href) ? stock : link('stock', 'Transfers', '/inventory/transfers'), procurement]
    case 'billing': return [
      link('billing', 'Overview & Cash', '/billing'),
      link('invoices', 'Invoices & Payments', '/billing/invoices', '/billing/payments', '/billing/discharges', '/billing/admissions'),
      allowed('/billing/claims')
        ? link('claims', 'Insurance & Claims', '/billing/claims', '/billing/nhis', '/billing/insurance')
        : link('claims', 'Coverage & Payers', '/billing/insurance'),
      link('prices', 'Price Catalog', '/billing/catalog'),
    ]
    case 'admin': return [
      link('overview', 'Overview', '/dashboards/admin'),
      first('organization', 'Organization', organization),
      first('staff', 'Staff & Access', staff),
      first('setup', 'Clinical & Catalog Setup', setup),
      first('audit', 'Audit & Operations', audit),
    ]
    case 'staff': return [link('lab-catalog', 'Catalog administration', labAdmin), patients]
    default: return [link('lab-catalog', 'Catalog administration', labAdmin)]
  }
}

// Select the daily workspaces by persona. Service checks are shared with search
// and direct routing, so this projection never confers additional authority.
export function workspaceLinks(user, enabledFeatures) {
  if (!user) return []
  const role = user.role || user.user_type
  const rust = isRustV2ApiMode()
  const allowed = path => {
    if (!path) return false
    if (!rust && (path === labAdmin || (role === 'store_keeper' && path === dispensing.href))) return false
    if (rust && path === labAdmin && !enabledFeatures && user.adminAccess?.capabilities?.includes('system.deployment_capabilities.view')) return false
    return canOpenWorkspace(user, path, enabledFeatures)
  }
  return menu(role, workspaceHome(user, enabledFeatures), allowed).filter(entry => allowed(entry.href))
}
