import { NOTE_TEMPLATE_CATALOG_PATH } from '@/features/clinical-notes/templateAccess'
import { rosterPaths } from '@/features/admin/roster/access'
import { usesAppointmentSessionFeature } from '@/features/appointments/access'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'

export const ROUTE_LAYOUTS = Object.freeze({
  APP: 'app',
  BARE: 'bare',
})

export const SIDEBARS = Object.freeze({
  GLOBAL: 'global',
  PATIENTS: 'patients',
  PATIENT_WORKSPACE: 'patient-workspace',
  BILLING: 'billing',
  INVENTORY: 'inventory',
  LABORATORY: 'laboratory',
  PHARMACY: 'pharmacy',
  ADMIN: 'admin',
  SETTINGS: 'settings',
})

const TIER_CONTROLLED_ROUTE_REQUIREMENTS = [
  { prefix: '/appointments', features: ['appointments'] },
  { prefix: '/practitioner-availability', features: ['appointments'] },
  { prefix: '/schedules', features: ['appointments'] },
  { path: '/care-areas/outpatient', features: ['outpatient_encounters'] },
  { path: '/care-areas/inpatient', features: ['ward_task_board', 'patient_chronicle', 'wards', 'inpatient_admissions', 'nursing_workflows'] },
  { path: '/care-areas/emergency', features: ['emergency_encounters'] },
  { path: '/patients', features: ['patient_registration'] },
  { path: '/patients/create', features: ['patient_registration'] },
  { path: '/patients/find-or-register', features: ['patient_registration'] },
  { path: '/patients/:id', features: ['patient_registration'] },
  { path: '/patients/:id/profile', features: ['patient_registration'] },
  { path: '/patients/my-patients', features: ['patient_chronicle'] },
  { path: '/patients/:id/chronicle', features: ['patient_chronicle'] },
  { path: '/patients/:id/chronicle/print', features: ['patient_chronicle'] },
  { path: '/patients/:id/edit', features: ['patient_registration'] },
  { prefix: '/encounters', features: ['outpatient_encounters'] },
  { prefix: '/wards', features: ['wards'] },
  { path: '/wards/:wardId/board', features: ['ward_task_board', 'patient_chronicle', 'inpatient_admissions', 'nursing_workflows'] },
  { prefix: '/ward-board', features: ['ward_task_board', 'patient_chronicle', 'wards', 'inpatient_admissions', 'nursing_workflows'] },
  { prefix: '/admissions', features: ['inpatient_admissions'] },
  { path: '/billing/admissions', features: ['billing', 'inpatient_admissions'] },
  { path: '/billing/discharges', features: ['billing', 'discharge_workflows'] },
  { path: '/billing/claims', features: ['billing', 'insurance_claims'] },
  { prefix: '/billing/nhis', features: ['billing', 'insurance_claims'] },
  { prefix: '/billing', features: ['billing'] },
  { prefix: '/inventory', features: ['inventory'] },
  { prefix: '/laboratory', features: ['laboratory'] },
  { prefix: '/pharmacy', features: ['pharmacy'] },
  { path: '/dashboards/inpatient', features: ['inpatient_admissions'] },
  { path: '/workflows/ward-round', features: ['wards'] },
  { path: '/workflows/discharge', features: ['discharge_workflows'] },
  { path: '/patients/:id/ward-round', features: ['wards'] },
  { prefix: '/clinics', features: ['outpatient_encounters'] },
  { prefix: '/clinical-notes', features: ['clinical_notes'] },
  { prefix: '/charts', features: ['clinical_notes'] },
  { path: '/encounters/:id/clinical-notes', features: ['clinical_notes'] },
  { prefix: '/triage', features: ['emergency_encounters'] },
  { prefix: '/referrals', features: ['referrals'] },
  { path: '/admin/audit-logs', features: ['audit'] },
  { path: '/admin/organization/duty-roster', features: ['department_rosters'] },
  { path: '/admin/organization/roster-setup', features: ['department_rosters'] },
  { path: '/admin/organization/roster-builder', features: ['department_rosters'] },
]

function routeMatchesRequirement(routePath, requirement) {
  if (requirement.path) {
    return routePath === requirement.path
  }
  return routePath === requirement.prefix || routePath.startsWith(`${requirement.prefix}/`)
}

export function requiredFeaturesForRoute(routePath) {
  // This exact administration route owns current-user Laboratory validation.
  // It must not require the separately authorized global deployment query.
  if (routePath === '/laboratory/catalog-administration/*') return []
  if (routePath === NOTE_TEMPLATE_CATALOG_PATH && isRustV2ApiMode()) return []
  if (isRustV2ApiMode() && Object.values(rosterPaths).includes(routePath)) return []
  if (usesAppointmentSessionFeature(routePath)) return []
  const features = new Set()
  TIER_CONTROLLED_ROUTE_REQUIREMENTS.forEach((requirement) => {
    if (routeMatchesRequirement(routePath, requirement)) {
      requirement.features.forEach((feature) => features.add(feature))
    }
  })
  return [...features]
}

const STANDALONE_CLINICAL_PATIENT_PREFIXES = [
  '/nursing/',
  '/vitals/',
  '/fluid-balance/',
  '/mar/',
  '/medications/',
  '/clinical-notes/',
  '/lab-results/',
  '/allergies/',
  '/problems/',
]

export function isStandaloneClinicalPatientRoute(routePath) {
  if (typeof routePath !== 'string') return false
  const hasPatientParam = /:(?:patientId|patient_id|id)(?:\/|$)/.test(routePath)
  if (!hasPatientParam) return false
  return STANDALONE_CLINICAL_PATIENT_PREFIXES.some((prefix) => routePath.startsWith(prefix))
}

export function validateRoutes(routes, { source = 'routes' } = {}) {
  if (!Array.isArray(routes)) {
    throw new Error(`[${source}] Expected routes array`)
  }

  routes.forEach((route) => {
    if (!route?.path) {
      throw new Error(`[${source}] Route is missing path`)
    }
    if (isStandaloneClinicalPatientRoute(route.path)) {
      throw new Error(
        `[${source}] Route ${route.path} violates Patient Chronicle placement: patient clinical data must live under /patients/:id/... or inside a Chronicle panel`
      )
    }
    if (!route?.component) {
      throw new Error(`[${source}] Route ${route.path} is missing component`)
    }
    if (!route?.layout || !Object.values(ROUTE_LAYOUTS).includes(route.layout)) {
      throw new Error(`[${source}] Route ${route.path} has invalid layout`)
    }
    if (route.roles === undefined) {
      throw new Error(`[${source}] Route ${route.path} must declare roles (use null for all)`)
    }
    if (route.features !== undefined && !Array.isArray(route.features)) {
      throw new Error(`[${source}] Route ${route.path} features must be an array`)
    }
    if (route.capabilities !== undefined && !Array.isArray(route.capabilities)) {
      throw new Error(`[${source}] Route ${route.path} capabilities must be an array`)
    }
    if (route.sidebar !== undefined && !Object.values(SIDEBARS).includes(route.sidebar)) {
      throw new Error(`[${source}] Route ${route.path} has invalid sidebar`)
    }
    const missingFeatures = requiredFeaturesForRoute(route.path)
      .filter((feature) => !route.features?.includes(feature))
    if (missingFeatures.length > 0) {
      const featureLabel = missingFeatures.length === 1 ? 'feature' : 'features'
      throw new Error(
        `[${source}] Route ${route.path} must declare ${featureLabel} ${missingFeatures.join(', ')}`
      )
    }
  })
}
