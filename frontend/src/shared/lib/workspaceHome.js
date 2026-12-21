import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { ROLES } from '@/shared/constants/roles'
import { canAccessPath, canOpenWorkspace } from './workspaceAccess'

const clinical = ['/my-work']
const nursing = ['/ward-board', '/triage', '/my-work']
const dispensing = ['/pharmacy/dispensing']
const labAdministration = '/laboratory/catalog-administration'
const lab = ['/laboratory/dashboard']
const staff = [labAdministration, '/patients']

const homes = new Map([
  [ROLES.DOCTOR, clinical],
  [ROLES.INPATIENT_DOCTOR, clinical],
  [ROLES.PRACTITIONER, clinical],
  [ROLES.PHYSICIAN, clinical],
  [ROLES.NURSE, nursing],
  [ROLES.HEAD_NURSE, nursing],
  [ROLES.NURSE_PRACTITIONER, nursing],
  [ROLES.RECEPTIONIST, ['/dashboards/reception']],
  [ROLES.LAB_TECHNICIAN, [...lab, labAdministration]],
  [ROLES.PHARMACIST, dispensing],
  [ROLES.PHARMACY_TECH, dispensing],
  [ROLES.STORE_KEEPER, ['/inventory', '/inventory/transfers']],
  [ROLES.BILLING, ['/billing', '/billing/claims']],
  [ROLES.ADMIN, ['/dashboards/admin']],
])

function destinations(user) {
  const role = user?.role || user?.user_type
  if (role === 'staff' && isRustV2ApiMode()) return staff
  if (role === ROLES.LAB_TECHNICIAN && !isRustV2ApiMode()) return lab
  return homes.get(role) || []
}

// Do not delay session-only homes or query deployment metadata for an
// inaccessible department. Nursing must resolve all eligible lanes first.
export function workspaceHomeNeedsFeatures(user) {
  const first = destinations(user).find(path => canAccessPath(user, path))
  return Boolean(first && !canOpenWorkspace(user, first))
}

export function workspaceHome(user, enabledFeatures) {
  return destinations(user).find(path => canOpenWorkspace(user, path, enabledFeatures)) ?? null
}
