import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { ADMIN_CAPABILITIES } from '@/shared/constants/roles'
import { userHasCapability } from './access'
import { optionalReadAccess } from './optionalReadAccess'

function hasServicePermission(user, service, permission) {
  const context = user?.accessContext
  return Boolean(context?.facility_id) && Array.isArray(context.features) && context.features.includes(service)
    && userHasCapability(user, permission)
}
export const canManageFacilityServices = user => hasServicePermission(user, 'admin', ADMIN_CAPABILITIES.FEATURE_ENTITLEMENTS_MANAGE)
export const canManageAccessGrants = user => hasServicePermission(user, 'admin', 'admin.authority.manage')
export const canManageWardBeds = user => hasServicePermission(user, 'wards', 'ward.manage_beds')
export const canViewWards = user => hasServicePermission(user, 'wards', 'ward.view')

export const CARE_AREA_FEATURES = Object.freeze({
  outpatient: ['outpatient_encounters'],
  inpatient: ['ward_task_board', 'patient_chronicle', 'wards', 'inpatient_admissions', 'nursing_workflows'],
  emergency: ['emergency_encounters'],
})

export function intakeCareArea(path, search) {
  if (!/^\/patients\/find-or-register\/*$/i.test(path)) return null
  const intent = new URLSearchParams(search).get('intent')
  return Object.hasOwn(CARE_AREA_FEATURES, intent) ? intent : null
}

function hasWorkflowAccess(user, service, permission) {
  const { features, patient_visibility: visibility } = user?.accessContext || {}
  const permissions = user?.adminAccess?.capabilities
  return Array.isArray(features) && features.includes(service)
    && Array.isArray(visibility) && visibility.includes('demographics')
    && Array.isArray(permissions) && permissions.includes('patient.demographics.view')
    && permissions.includes(permission)
}

// A facility service and permission to read its work queue are separate.
// Match the actor checks used by the Rust My Work service.
export function canOpenCareArea(user, area) {
  if (!isRustV2ApiMode()) return true
  if (area === 'outpatient') return optionalReadAccess(user).appointmentPreview
  if (area === 'inpatient') return optionalReadAccess(user).wardWork
  if (area === 'emergency') return hasWorkflowAccess(user, area, 'nursing.task.manage')
  if (area === 'referrals') return hasWorkflowAccess(user, area, 'referral.manage')
  return false
}

export function canStartIntake(user, area) {
  if (!isRustV2ApiMode()) return true
  if (!canOpenCareArea(user, area)) return false
  if (area === 'outpatient') return userHasCapability(user, 'appointment.manage')
  if (area === 'inpatient') return hasWorkflowAccess(user, 'admissions', 'admission.manage')
  return area === 'emergency'
}

// Emergency encounter work is separate from managing the triage queue.
export function canUseEmergencyEncounters(user, permission) {
  return !isRustV2ApiMode() || (
    hasWorkflowAccess(user, 'encounters', permission) && user.accessContext.features.includes('emergency')
  )
}

const carePaths = new Map([
  ['/care-areas/outpatient', 'outpatient'],
  ['/care-areas/inpatient', 'inpatient'],
  ['/care-areas/emergency', 'emergency'],
  ['/triage', 'emergency'],
  ['/ward-board', 'inpatient'],
  ['/referrals/inbox', 'referrals'],
  ['/referrals/sent', 'referrals'],
])

export function canOpenCarePath(user, path) {
  if (!path) return true
  const normalized = path.replace(/\/+$/, '').toLowerCase()
  if (/^\/clinics\/[^/]+\/waiting-room$/.test(normalized)) return canOpenCareArea(user, 'outpatient')
  if (/^\/wards\/[^/]+\/board$/.test(normalized)) return canOpenCareArea(user, 'inpatient')
  const area = carePaths.get(normalized)
  return !area || canOpenCareArea(user, area)
}

export function featureList(features) {
  if (!features) return []
  return Array.isArray(features) ? features : [features]
}

export function areFeaturesEnabled(requiredFeatures, enabledFeatures = {}) {
  const required = featureList(requiredFeatures)
  if (required.length === 0) return true

  return required.every((feature) => enabledFeatures?.[feature] === true)
}

export function withFeature(routes, features) {
  return routes.map((route) => ({
    ...route,
    features: Array.from(new Set([
      ...featureList(route.features),
      ...featureList(typeof features === 'function' ? features(route) : features),
    ])),
  }))
}
