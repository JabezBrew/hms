import { internalPath } from '@/shared/lib/internalPath'
import { ROLE_GROUPS } from '@/shared/constants/roles'
import { recordScopes } from './searchScopes'

const fallbackRoots = new Set(['patients', 'wards', 'encounters', 'appointments', 'admissions', 'staff'])
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const targetKeys = new Set(['clinic', 'visit', 'order', 'result', 'test', 'panel', 'service', 'payment', 'claim', 'location', 'referral', 'waitlist'])
const targetTabs = new Set(['sessions', 'waitlist', 'panels', 'tests'])

function isScopedTarget(path, type) {
  const { pathname, searchParams, hash } = new URL(path, 'https://hms.invalid')
  const root = pathname.split('/')[1]
  const expected = { visits: 'clinics', clinics: 'appointments' }[type] || type
  if (hash || (root !== expected && !(type === 'referrals' && root === 'appointments'))) return false
  for (const [key, value] of searchParams) {
    if (key === 'tab' ? !targetTabs.has(value) : !targetKeys.has(key) || !uuid.test(value)) return false
  }
  return true
}

function destination(item, type, openEncounterWorkspace, action, patientSurface) {
  if (patientSurface && type === 'patients') {
    // Rust patient results use the patient UUID. Never retain indexed query
    // strings, fragments or actions across a change of clinical workspace.
    if (!uuid.test(item.id)) return null
    if (action && patientSurface !== 'chronicle') return null
    return '/patients/' + item.id + '/' + patientSurface + (action ? '?action=' + action : '')
  }
  const path = internalPath(item.route_path) || internalPath(item.href) ||
    (fallbackRoots.has(type) && /^[\w-]+$/.test(item.id) ? '/' + type + '/' + item.id : null)
  if (!path) return null
  if (patientSurface && !isScopedTarget(path, type)) return null
  if (type === 'encounters' && openEncounterWorkspace) {
    return path.replace(/^(\/encounters\/[^/?#]+)\/?(?=[?#]|$)/, '$1/workspace')
  }
  if (type !== 'patients' || !action) return path
  const url = new URL(path, 'https://hms.invalid')
  url.searchParams.set('action', action)
  return internalPath(url.pathname + url.search + url.hash)
}

function appointmentTime(value) {
  const date = value && new Date(value)
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString() : null
}

function describe(item, type) {
  switch (type) {
    case 'wards':
      return item.ward_type || item.subtitle
    case 'staff':
      return item.employee_id || item.subtitle
    case 'encounters':
      return item.reason || item.subtitle
    case 'appointments':
      return [item.practitioner_name, appointmentTime(item.start_time)].filter(Boolean).join(' · ') || item.subtitle
    case 'admissions':
      return [item.ward_name, item.bed_number && 'Bed ' + item.bed_number].filter(Boolean).join(' · ') || item.subtitle
    default:
      return item.description || item.subtitle
  }
}

// Preserve the server's ranking within each category, including ties. Only
// compare the leading scores across groups, never fuzzy-match patient data.
export function recordResults(groups, parsed, { role, isAdmin, scopes, canOpenEncounterWorkspace = true, patientSurface }) {
  if (!groups || parsed.unavailable) return []
  const openEncounterWorkspace = canOpenEncounterWorkspace && ROLE_GROUPS.ENCOUNTER_WORKSPACE.includes(role)
  const results = []
  const recent = !parsed.effectiveQuery
  // The picker selects one category or all records.
  const selectedType = parsed.types?.[0]
  for (const { id, label } of recordScopes) {
    if (scopes && !scopes.some(scope => scope.id === id)) continue
    if (id === 'staff' && !scopes && !isAdmin) continue
    if (selectedType && selectedType !== id) continue
    if (recent && id !== 'patients') continue
    const items = recent ? groups.recent_patients : groups[id]
    if (!items?.length) continue
    const seen = new Set()
    const rows = []
    for (const item of items) {
      if (!item?.id || seen.has(item.id)) continue
      const href = destination(item, id, openEncounterWorkspace, parsed.patientAction, patientSurface)
      if (!href) continue
      seen.add(item.id)
      rows.push({
        item, href,
        title: item.name || item.label || item.patient_name || item.title || label,
        description: describe(item, id) || item.status_label,
      })
    }
    if (!rows.length) continue
    const heading = recent ? 'Recent Patients' : parsed.patientAction ? 'Select Patient' : label
    results.push({ id, heading, rows, score: rows[0].item.score || 0 })
  }
  return results.sort((a, b) => b.score - a.score)
}
