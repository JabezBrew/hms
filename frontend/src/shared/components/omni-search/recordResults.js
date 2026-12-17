import { ROLE_GROUPS } from '@/shared/constants/roles'
import { recordScopes } from './searchScopes'

const fallbackRoots = new Set(['patients', 'wards', 'encounters', 'appointments', 'admissions', 'staff'])

export function internalPath(value) {
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\p{Cc}]/u.test(path)) return null
  return path
}

function destination(item, type, role, action) {
  const path = internalPath(item.route_path) || internalPath(item.href) ||
    (fallbackRoots.has(type) && /^[\w-]+$/.test(item.id) ? '/' + type + '/' + item.id : null)
  if (!path) return null
  if (type === 'encounters' && ROLE_GROUPS.ENCOUNTER_WORKSPACE.includes(role)) {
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
export function recordResults(groups, parsed, { role, isAdmin, scopes }) {
  if (!groups || parsed.unavailable) return []
  const results = []
  const recent = !parsed.effectiveQuery
  // The picker selects one category or all records.
  const selectedType = parsed.types?.[0]
  for (const { id, label } of recordScopes) {
    if (scopes && !scopes.some(scope => scope.id === id)) continue
    if (id === 'staff' && !isAdmin) continue
    if (selectedType && selectedType !== id) continue
    if (recent && id !== 'patients') continue
    const items = recent ? groups.recent_patients : groups[id]
    if (!items?.length) continue
    const seen = new Set()
    const rows = []
    for (const item of items) {
      if (!item?.id || seen.has(item.id)) continue
      const href = destination(item, id, role, parsed.patientAction)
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
