import UserRound from 'lucide-react/dist/esm/icons/user-round.js'
import { CommandItem } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { patientCommands } from './searchScopes'

function normalizeNameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function buildPatientNameCounts(patients) {
  const counts = new Map()
  for (const patient of patients || []) {
    const key = normalizeNameKey(patient?.name)
    if (!key) continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return counts
}

function formatPatientDate(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toISOString().slice(0, 10)
}

function formatPatientGender(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (lower === 'm' || lower === 'male') return 'Male'
  if (lower === 'f' || lower === 'female') return 'Female'
  return raw
}

function formatPatientStatus(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  return raw
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function getPatientCurrentLocationLabel(patient) {
  const ward = patient?.current_ward || null
  const bedNumber = patient?.bed_number || patient?.current_bed || null
  const patientLocation = patient?.patient_location || null

  if (ward && bedNumber) return `${ward} · Bed ${bedNumber}`
  if (ward) return ward
  if (patientLocation) return patientLocation
  return null
}

function buildPatientCareContextParts(patient) {
  const status = formatPatientStatus(patient?.admission_status)
  const location = getPatientCurrentLocationLabel(patient)
  if (location) return [status, location].filter(Boolean)
  if (status) return [status]
  return patient.match_reason === 'rust_v2_omni_search' ? [] : ['Not currently admitted']
}

function getPatientDuplicateCount(patient, nameCounts) {
  const key = normalizeNameKey(patient?.name)
  if (!key) return 0
  return nameCounts.get(key) || 0
}

function buildPatientIdentityWarnings(patient) {
  const warnings = []
  if (!patient?.medical_record_number || !patient?.date_of_birth) {
    warnings.push('Identity needs verification')
  }
  if (patient?.match_reason === 'name_fuzzy') warnings.push('Fuzzy match')
  return warnings
}

function shouldConfirmPatientSelection(patient, { action, duplicateCount }) {
  if (!patient?.id) return false
  if (duplicateCount > 1) return true
  if (!patient?.medical_record_number || !patient?.date_of_birth) return true
  if (patient?.match_reason === 'name_fuzzy') return true
  return Boolean(action && patient?.match_reason && !['id_exact', 'id_prefix'].includes(patient.match_reason))
}

function buildDuplicateNameSummaries(patients, nameCounts) {
  const summaries = []
  const seen = new Set()
  for (const patient of patients || []) {
    const key = normalizeNameKey(patient?.name)
    if (!key || seen.has(key)) continue
    const count = nameCounts.get(key) || 0
    if (count <= 1) continue
    seen.add(key)
    summaries.push({
      key,
      name: patient?.name || 'this name',
      count,
    })
  }
  return summaries
}

function PatientIdentityNotice({ summaries }) {
  if (!Array.isArray(summaries) || summaries.length === 0) return null

  const summaryText = summaries
    .slice(0, 2)
    .map((summary) => `${summary.count} patients named ${summary.name}`)
    .join(' · ')
  const extraCount = summaries.length - 2

  return (
    <div
      role="note"
      className="mx-1 mb-1 rounded-lg border border-border/70 bg-muted/35 px-3 py-2"
    >
      <div className="min-w-0">
        <div className="break-words font-heading text-sm font-semibold text-foreground">
          {summaryText}
          {extraCount > 0 ? ` · ${extraCount} more same-name group${extraCount === 1 ? '' : 's'}` : ''}
        </div>
        <div className="mt-0.5 text-sm text-muted-foreground">
          Use MRN, DOB, sex, and location to choose the correct record.
        </div>
      </div>
    </div>
  )
}

function PatientCommandItem({ patient, destination, action, actionLabel, patientNameCounts, onSelectPatient, onConfirmPatient }) {
  const name = patient?.name || 'Patient'
  const id = patient?.id
  if (!id || !destination) return null

  const duplicateCount = getPatientDuplicateCount(patient, patientNameCounts)
  const identityWarnings = buildPatientIdentityWarnings(patient)
  const identifierParts = [
    patient?.medical_record_number ? `MRN ${patient.medical_record_number}` : null,
    patient?.date_of_birth ? `DOB ${formatPatientDate(patient.date_of_birth)}` : null,
    formatPatientGender(patient?.gender),
  ].filter(Boolean)
  const careContextParts = buildPatientCareContextParts(patient)
  const identityParts = [...identifierParts, ...careContextParts]
  const duplicateAssistiveText =
    duplicateCount > 1 ? `${duplicateCount} patients share this name. Confirm DOB and MRN before opening.` : null
  const patientAriaLabel = [
    actionLabel,
    name,
    duplicateAssistiveText,
    identifierParts.join(', '),
    careContextParts.join(', '),
  ].filter(Boolean).join('. ')

  return (
    <CommandItem
      key={`patient:${id}:${action || 'view'}`}
      value={`patient:${id}:${action || 'view'}`}
      aria-label={patientAriaLabel}
      onSelect={() => {
        if (shouldConfirmPatientSelection(patient, { action, duplicateCount })) {
          onConfirmPatient({
            kind: 'patient_identity',
            href: destination,
            patient,
            actionLabel,
            duplicateCount,
            identityParts,
            identityWarnings,
          })
          return
        }
        onSelectPatient(destination)
      }}
      className="cursor-pointer items-start px-3 py-2"
    >
      <div className="flex w-full min-w-0 items-start gap-3">
        <UserRound aria-hidden="true" className="mt-1 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-words font-display text-base text-foreground">{name}</span>
              {actionLabel && (
                <span className="shrink-0 rounded-full border border-border bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground">
                  {actionLabel}
                </span>
              )}
              {identityWarnings.map((warning) => (
                <span
                  key={`${id}:${warning}`}
                  className={cn(
                    "rounded-md border px-2 py-0.5 text-xs font-medium",
                    warning === 'Identity needs verification'
                      ? "border-destructive/30 bg-destructive/10 text-destructive"
                      : "badge-chronicle-amber"
                  )}
                >
                  {warning}
                </span>
              ))}
            </div>
            <div className="break-words font-mono text-xs text-muted-foreground">
              {identifierParts.length > 0 ? identifierParts.join('  ·  ') : 'No verified identifiers available'}
            </div>
          </div>
          {careContextParts.length > 0 && (
            <div className="min-w-0 break-words text-xs text-muted-foreground sm:text-right">
              <div className="font-medium text-foreground">{careContextParts[0]}</div>
              {careContextParts.slice(1).join('  ·  ')}
            </div>
          )}
        </div>
      </div>
    </CommandItem>
  )
}

export function PatientResults({ rows, action, onSelect, onConfirm }) {
  const actionLabel = patientCommands.find(command => command.id === action)?.label
  const patients = rows.map(row => row.item)
  const counts = buildPatientNameCounts(patients)
  return (
    <>
      <PatientIdentityNotice summaries={buildDuplicateNameSummaries(patients, counts)} />
      {rows.map(({ item, href }) => (
        <PatientCommandItem
          key={item.id}
          patient={item}
          destination={href}
          action={action}
          actionLabel={actionLabel}
          patientNameCounts={counts}
          onSelectPatient={onSelect}
          onConfirmPatient={onConfirm}
        />
      ))}
    </>
  )
}
