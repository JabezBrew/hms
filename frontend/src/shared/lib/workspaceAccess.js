import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { requiredFeaturesForRoute } from '@/app/routes/routeTypes'
import { hasRosterFeature, rosterPaths } from '@/features/admin/roster/access'
import { canManageAppointments, canReadAppointments } from '@/features/appointments/access'
import { canReadNoteTemplateCatalog } from '@/features/clinical-notes/templateAccess'
import { canReadInboxTasks } from '@/features/inbox/access'
import { canReadStock } from '@/features/inventory/stockAccess'
import { canReadTransferList } from '@/features/inventory/transfers/access'
import { canReadCatalog } from '@/features/inventory/catalog/access'
import { canReadCategories } from '@/features/inventory/categories/access'
import { canReadLocations } from '@/features/inventory/locations/access'
import { canReadProcurement } from '@/features/inventory/procurement/access'
import { canReadSuppliers } from '@/features/inventory/suppliers/access'
import { canReadCatalogAdministration } from '@/features/laboratory/administration/access'
import { isOpsDashboardHost } from '@/features/ops/host'
import { ADMIN_CAPABILITIES, ROLE_GROUPS, ROLES } from '@/shared/constants/roles'
import { userHasAnyCapability, userHasCapability } from './access'
import { areFeaturesEnabled, canManageAccessGrants, canManageFacilityServices, canManageWardBeds, canOpenCareArea, canViewWards } from './features'
import { optionalReadAccess } from './optionalReadAccess'

const roster = new Set(Object.values(rosterPaths))
// A clinical workspace can belong to an administrator. Roster assignments
// alone do not confer facility administration access.
const administrationGrants = [
  ADMIN_CAPABILITIES.AUTHORITY_MANAGE,
  ADMIN_CAPABILITIES.STAFF_MANAGE,
  ADMIN_CAPABILITIES.FEATURE_ENTITLEMENTS_MANAGE,
  ADMIN_CAPABILITIES.SYSTEM_OPS_VIEW,
]
const account = new Set(['/', '/settings', '/settings/profile', '/settings/security', '/settings/preferences'])
const inventoryDirectories = {
  catalog: canReadCatalog, categories: canReadCategories, locations: canReadLocations,
  procurement: canReadProcurement, suppliers: canReadSuppliers, transfers: canReadTransferList,
}
const stockDocuments = new Set(['requisitions', 'purchase-orders', 'grns', 'internal-requisitions', 'standing-orders'])

// The same policy admits registered route patterns and their concrete destinations.
// This is a workspace check only. Patient, unit, network and write checks stay local.
export function canAccessPath(user, path) {
  if (!user || !path) return false
  if (!isRustV2ApiMode()) return true
  if (account.has(path)) return true
  const context = user.accessContext
  if (!context?.facility_id || !Array.isArray(context.features)) return false
  const has = permission => userHasCapability(user, permission)
  const service = name => context.features.includes(name)
  const visible = kind => Array.isArray(context.patient_visibility) && context.patient_visibility.includes(kind)
  const demographics = visible('demographics') && has('patient.demographics.view')
  const registry = service('patients') && demographics
  const role = user.role || user.user_type
  const clinician = ROLE_GROUPS.CLINICAL.includes(role) || role === 'staff'
  const clinicalAdmin = role === ROLES.ADMIN &&
    (has('clinical_documentation.manage') || has('encounter.manage') || has('nursing.task.manage'))
  const chart = (clinician || clinicalAdmin) && registry && service('encounters')
    && visible('full_clinical') && has('clinical_documentation.view')
  const reception = role === ROLES.RECEPTIONIST || role === 'front_desk'
  const bedside = clinician || chart
  const intake = reception || bedside
  const pharmacy = role === ROLES.PHARMACIST || role === ROLES.PHARMACY_TECH || bedside
  const laboratory = (role === ROLES.LAB_TECHNICIAN || bedside)
    && service('laboratory') && demographics && (visible('laboratory') || visible('full_clinical'))
    && (has('laboratory.order.manage') || has('laboratory.result.verify'))
  const admission = service('admissions') && demographics && has('admission.manage')
  const ward = () => bedside && service('admissions') && service('nursing') && service('patients') && canOpenCareArea(user, 'inpatient')
  const [, area, section, detail] = path.split('/')
  // An outdated session may still hold patient grants alongside stock permissions.
  if (role === ROLES.STORE_KEEPER && area !== 'inventory') return false
  if (roster.has(path)) return hasRosterFeature(user)
  switch (area) {
    case 'my-work':
      return chart || (clinician && demographics && (has('encounter.manage') || has('nursing.task.manage')))
    case 'dashboards':
      if (section === 'admin') return userHasAnyCapability(user, administrationGrants) && optionalReadAccess(user).dashboardSnapshot
      if (section === 'reception') return intake && registry && (canReadAppointments(user) || has('patient.create'))
      return section === 'inpatient' && ward()
    case 'care-areas':
      return section === 'inpatient' ? ward() : (section === 'outpatient' ? intake : bedside) && canOpenCareArea(user, section)
    case 'clinics': return intake && canOpenCareArea(user, 'outpatient')
    case 'triage': return bedside && canOpenCareArea(user, 'emergency')
    case 'ward-board': return ward()
    case 'wards':
      if (detail === 'board') return ward()
      if (section === 'new') return canManageWardBeds(user)
      if (detail === 'edit') return userHasAnyCapability(user, administrationGrants) && canManageWardBeds(user) && canViewWards(user)
      return canViewWards(user)
    case 'admissions':
      return intake && admission
    case 'patients':
      if (section === 'my-patients' || detail === 'chronicle') return chart
      if (!registry) return false
      if (role === ROLES.BILLING) {
        return service('billing') && visible('billing') && has('billing.view')
          && (!detail || detail === 'profile') && !['create', 'find-or-register'].includes(section)
      }
      if (!intake) return false
      if (section === 'create') return has('patient.create')
      return detail !== 'edit' || has('patient.update')
    case 'appointments':
      // A cross-trained scheduler may have an independent appointment grant
      // without a patient registry or clinical workspace.
      if (role === ROLES.ADMIN && !chart && section !== 'services') return false
      return section === 'create' || section === 'new' || detail === 'edit' ? canManageAppointments(user) : canReadAppointments(user)
    case 'practitioner-availability':
    case 'schedules': return canReadAppointments(user)
    case 'encounters':
      if (!chart) return false
      if (section === 'new' || detail === 'edit') return has('encounter.manage')
      return has('encounter.view')
    case 'clinical-notes': return section === 'templates' && canReadNoteTemplateCatalog(user)
    case 'referrals': return bedside && canOpenCareArea(user, 'referrals')
    case 'inbox': return (bedside && (canReadInboxTasks(user) || canOpenCareArea(user, 'referrals'))) || laboratory
    case 'laboratory': return section === 'catalog-administration' ? canReadCatalogAdministration(user) : laboratory
    case 'pharmacy':
      return pharmacy && service('pharmacy') && demographics && has('pharmacy.dispense')
        && (visible('prescription') || visible('full_clinical'))
    case 'inventory':
      if (Object.hasOwn(inventoryDirectories, section)) return inventoryDirectories[section](user)
      if (!service('inventory')) return false
      if (section === 'controlled') return pharmacy && has('controlled_substance.manage') && demographics
      if (!section || section === 'items' || section === 'analytics') return canReadStock(user)
      return stockDocuments.has(section) && (has('inventory.view') || has('inventory.manage'))
    case 'billing':
      if (!service('billing') || !demographics) return false
      if (section !== 'catalog' && (!visible('billing') || (role !== ROLES.BILLING && !bedside))) return false
      if (section === 'claims' || section === 'nhis') return service('nhis') && has('nhis.claim.manage')
      if (section === 'invoices' && detail === 'new') return has('billing.manage')
      if (section === 'admissions' && !admission) return false
      return has('billing.view')
    case 'admin': return canManageAccessGrants(user)
    case 'staff': return service('admin') && has('admin.staff.manage')
    case 'settings': return section === 'feature-entitlements' ? canManageFacilityServices(user) : canManageAccessGrants(user)
    case 'system': return section === 'ops' && isOpsDashboardHost() && has('system.ops.view')
    default: return false
  }
}

// The Rust service authorizes the transfer list with either service. A user
// without deployment metadata access still has the server's session features.
export function transferServiceEnabled(user, enabledFeatures) {
  const services = user?.accessContext?.features
  return Array.isArray(services) && ['pharmacy', 'inventory'].some(name => services.includes(name)
    && (enabledFeatures ? enabledFeatures[name] === true : !userHasCapability(user, 'system.deployment_capabilities.view')))
}

export function canOpenWorkspace(user, path, enabledFeatures) {
  if (!canAccessPath(user, path)) return false
  if (isRustV2ApiMode()) {
    if ((path === '/appointments' || path.startsWith('/appointments/')) && enabledFeatures?.appointments === false) return false
    if (path === '/inventory/transfers') {
      return transferServiceEnabled(user, enabledFeatures)
    }
    if (path === '/laboratory/catalog-administration') return true
    if (path === '/admin/access-grants' && !enabledFeatures?.admin) return false
  }
  return areFeaturesEnabled(requiredFeaturesForRoute(path), enabledFeatures)
}
