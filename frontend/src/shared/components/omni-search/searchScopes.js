import { areFeaturesEnabled, canOpenCareArea, CARE_AREA_FEATURES } from '@/shared/lib/features'

export const recordScopes = [
  { id: 'patients', label: 'Patients', prefix: '#', aliases: ['patient', 'mrn'] },
  { id: 'wards', label: 'Wards', prefix: 'ward:' },
  { id: 'encounters', label: 'Encounters', prefix: 'encounter:' },
  { id: 'appointments', label: 'Appointments', prefix: 'appointment:', aliases: ['appt'] },
  { id: 'admissions', label: 'Admissions', prefix: 'admission:' },
  { id: 'visits', label: 'Visits', prefix: 'visit:' },
  { id: 'clinics', label: 'Clinics', prefix: 'clinic:' },
  { id: 'laboratory', label: 'Laboratory', prefix: 'lab:', aliases: ['labs'] },
  { id: 'billing', label: 'Billing', prefix: 'billing:', aliases: ['bill'] },
  { id: 'inventory', label: 'Inventory', prefix: 'stock:' },
  { id: 'referrals', label: 'Referrals', prefix: 'referral:' },
  { id: 'staff', label: 'Staff', prefix: '@' },
]

export const patientCommands = [
  { id: 'add_note', label: 'Note', prefix: 'note' },
  { id: 'add_prescription', label: 'Rx', prefix: 'rx', aliases: ['prescribe'] },
  { id: 'consultation', label: 'Consult', prefix: 'consult' },
  { id: 'vitals', label: 'Vitals', prefix: 'vitals' },
  { id: 'fluid_balance', label: 'Fluid balance', prefix: 'fluids' },
  { id: 'mar', label: 'Medication history', prefix: 'mar' },
]

const shortcuts = { id: 'shortcuts', label: 'Shortcuts', prefix: '?' }
const pages = { id: 'pages', label: 'Pages', prefix: '>' }
const all = { id: 'all', label: 'All results', prefix: '' }
const byPrefix = new Map([['?', shortcuts], ['>', pages], ['page:', pages], ['pages:', pages]])
for (const scope of recordScopes) {
  byPrefix.set(scope.prefix, scope)
  for (const alias of [scope.id, ...(scope.aliases || [])]) byPrefix.set(alias + ':', scope)
}
const byCommand = new Map()
for (const command of patientCommands) {
  for (const word of [command.prefix, ...(command.aliases || [])]) byCommand.set(word, command)
}

export function parseQuery(raw, { isAdmin, isClinical, scopes }) {
  const input = raw.trimStart()
  const prefix = input.match(/^[#@>?]|^[a-z]+:/i)?.[0]
  const action = isClinical && input.match(/^([a-z]+)(?:\s+|:\s*)/i)
  const command = action && byCommand.get(action[1].toLowerCase())
  const record = prefix && byPrefix.get(prefix.toLowerCase())
  const scope = command || record || all
  const length = command ? action[0].length : record ? prefix.length : 0
  const mode = command ? 'patient_action' : scope.id
  return {
    mode, scope,
    effectiveQuery: input.slice(length).trim(),
    types: scope === all || scope === pages || scope === shortcuts ? null : [command ? 'patients' : scope.id],
    patientAction: command?.id,
    staffDisabled: mode === 'staff' && !isAdmin,
    unavailable: Boolean(scopes && scope !== shortcuts && !scopes.includes(scope)),
  }
}

// Match search-document service keys. The server remains authoritative for
// record-level access and Chronicle checks each action for the selected patient.
const scopeServices = {
  clinics: 'appointments',
  visits: 'encounters',
  staff: 'admin',
  add_note: 'encounters',
  add_prescription: 'encounters',
  consultation: 'referrals',
  vitals: 'nursing',
  fluid_balance: 'nursing',
  mar: 'nursing',
}

export function searchScopes({ user, isAdmin, isClinical, sessionFeatures, deploymentFeatures }) {
  const enabled = key => sessionFeatures === undefined || (
    sessionFeatures.includes(key) && (!deploymentFeatures || deploymentFeatures[key] === true)
  )
  const available = scope => {
    if (!enabled(scopeServices[scope.id] || scope.id)) return false
    // Rust visit results open the clinic waiting room, which requires outpatient access.
    if (scope.id !== 'visits' || sessionFeatures === undefined) return true
    return canOpenCareArea(user, 'outpatient') &&
      (!deploymentFeatures || areFeaturesEnabled(CARE_AREA_FEATURES.outpatient, deploymentFeatures))
  }
  return [
    all, pages,
    ...recordScopes.filter(scope => (scope.id !== 'staff' || isAdmin) && available(scope)),
    ...(isClinical && enabled('patients') ? patientCommands.filter(available) : []),
  ]
}

const commonShortcuts = new Set(['pages', 'patients', 'staff', ...patientCommands.map(command => command.id)])

export function suggestedScopes(scopes, parsed, isClinical) {
  const term = parsed.effectiveQuery.toLowerCase()
  if (parsed.mode === 'shortcuts') {
    return scopes.filter(scope => scope.prefix &&
      (scope.label.toLowerCase().includes(term) || scope.prefix.startsWith(term)))
  }
  if (parsed.mode !== 'all') return []
  if (!term) return scopes.filter(scope => commonShortcuts.has(scope.id))
  if (!isClinical || term.length < 2) return []
  return patientCommands.filter(command => scopes.includes(command) &&
    (command.label.toLowerCase().startsWith(term) || command.prefix.startsWith(term)))
}
