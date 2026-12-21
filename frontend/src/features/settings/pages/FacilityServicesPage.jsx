import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { useDeploymentProfile, useUpdateFeatureEntitlement } from '@/hooks/useSystemQueries'
import { useAuth } from '@/lib/auth'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageState } from '@/shared/components/page/PageState'
import { usePageMeta } from '@/shared/hooks/usePageMeta'
import { canManageAccessGrants, canManageFacilityServices, canManageWardBeds } from '@/shared/lib/features'
import { authorizationScope, requestAuthorizationScope, workflowAuthorizationIdentity } from '@/shared/lib/authorizationScope'
import ChronicleAccessSetting from '../components/ChronicleAccessSetting'
import { useV2TransportScope } from '../network/hooks'

const INPATIENT = ['admissions', 'wards', 'nursing']
const SERVICES = [
  { key: 'admissions', label: 'Inpatient care', hint: 'Admit patients, manage wards and provide inpatient nursing.' },
  { key: 'emergency', label: 'Emergency care', hint: 'Receive walk-ins and manage the triage queue.' },
  { key: 'laboratory', label: 'Laboratory', hint: 'Process test orders and verify results.' },
  { key: 'pharmacy', label: 'Pharmacy', hint: 'Dispense medicines at this facility.' },
  { key: 'inventory', label: 'Inventory', hint: 'Track stock, deliveries and transfers.' },
  { key: 'billing', label: 'Billing', hint: 'Issue invoices and collect payments.' },
  { key: 'nhis', label: 'NHIS claims', hint: 'Process claims under the National Health Insurance Scheme.' },
]

function serviceState(service, features) {
  const keys = service.key === 'admissions' ? INPATIENT : [service.key]
  const enabled = keys.every(key => features[key])
  const partial = !enabled && keys.some(key => features[key])
  const locked = enabled && ((service.key === 'billing' && features.nhis)
    || (service.key === 'inventory' && features.pharmacy))
  let hint = service.hint
  if (locked) hint = service.key === 'billing'
    ? 'Turn off NHIS claims before turning off billing.'
    : 'Turn off pharmacy before turning off inventory.'
  if (service.key === 'pharmacy' && !enabled && !features.inventory) hint = 'Turning on pharmacy also turns on inventory.'
  if (service.key === 'nhis' && !enabled && !features.billing) hint = 'Turning on NHIS claims also turns on billing.'
  if (partial) hint = 'Admissions, wards and nursing have different settings. Choose one setting for all three.'
  return { ...service, enabled, hint, locked, partial }
}

function changeDetails({ key, enabled }) {
  const shutdown = 'Only turn off services during a maintenance window. Confirm that staff have finished saving and all outstanding work is resolved.'
  if (key === 'admissions') {
    return 'This changes admissions, wards and inpatient nursing together. Emergency care stays as configured. ' +
      (enabled ? 'Configure wards and beds and assign staff before admitting patients.' : shutdown)
  }
  if (key === 'emergency' && enabled) return 'Assign emergency access to triage staff. Inpatient care stays as configured.'
  if (key === 'nhis' && enabled) return 'This also turns on billing. Staff still need permission to process claims.'
  if (key === 'pharmacy' && enabled) return 'This also turns on inventory. Staff still need permission to dispense medicines.'
  return enabled
    ? 'Assign staff access separately before using this service.'
    : shutdown
}

function changeError(error) {
  switch (error?.code) {
    case 'feature_open_work':
      return 'This service still has open work. Resolve it before turning the service off.'
    case 'feature_dependency_conflict':
      return 'Another service depends on this setting. Review the related services first.'
    case 'password_confirmation_required':
      return 'Confirm your password before changing facility services.'
    case 'passkey_verification_required':
      return 'Verify your passkey before changing facility services.'
    case 'reauth_required':
    case 'fresh_factor_required':
      return 'Confirm your sign-in again before changing facility services.'
    default:
      return 'The change could not be confirmed. Refresh services and check the current setting before trying again.'
  }
}

// The mutation awaits invalidation of the current capabilities query. Only
// confirm a change once all affected settings match the new server response.
function changeNotice(update, features) {
  if (update.isError) return { error: true, text: changeError(update.error) }
  if (!update.isSuccess) return null
  const { id, data: { is_enabled: enabled } } = update.variables
  const keys = id === 'admissions' ? INPATIENT : [id]
  const matches = keys.every(key => features[key] === enabled)
    && (id !== 'nhis' || !enabled || features.billing === true)
    && (id !== 'pharmacy' || !enabled || features.inventory === true)
  const service = SERVICES.find(item => item.key === id)
  return matches
    ? { text: `${service.label} turned ${enabled ? 'on' : 'off'}.` }
    : { error: true, text: 'The updated services could not be verified. Refresh and review the current settings.' }
}

function ServiceRow({ service, disabled, onReview }) {
  const { key, label, hint, locked, enabled, partial } = service
  const hintId = `service-${key}-hint`
  return (
    <li className={`flex justify-between gap-4 py-3 ${partial ? 'flex-col sm:flex-row sm:items-center' : 'items-center'}`}>
      <div className="min-w-0">
        <h2 className="font-heading text-sm font-semibold">
          {partial ? label : <label htmlFor={`service-${key}`}>{label}</label>}
        </h2>
        <p id={hintId} className="mt-0.5 text-sm text-muted-foreground">{hint}</p>
      </div>
      {partial ? (
        <div className="flex shrink-0 flex-wrap gap-2">
          {[true, false].map(next => (
            <Button key={String(next)} size="sm" variant="outline" disabled={disabled}
              aria-describedby={hintId} onClick={() => onReview({ ...service, enabled: next })}>
              {next ? 'Turn on' : 'Turn off'}
            </Button>
          ))}
        </div>
      ) : (
        <Switch id={`service-${key}`} aria-label={label} aria-describedby={hintId} checked={enabled} disabled={disabled || locked}
          onCheckedChange={next => onReview({ ...service, enabled: next })} />
      )}
    </li>
  )
}

function ServiceSetup({ features }) {
  const { user } = useAuth()
  const inpatient = INPATIENT.every(key => features[key])
  return (
    <div className="mt-4 text-sm text-muted-foreground">
      <p>Staff need separate access to each service.{inpatient && ' Set up wards and beds before admitting patients.'}</p>
      <div className="flex flex-wrap gap-x-5 gap-y-1 font-medium text-primary">
        {features.admin && canManageAccessGrants(user) && (
          <Link className="py-2 underline underline-offset-4" to="/admin/access-grants">Manage staff access</Link>
        )}
        {inpatient && canManageWardBeds(user) && (
          <Link className="py-2 underline underline-offset-4" to="/wards/new">Add a ward</Link>
        )}
      </div>
    </div>
  )
}

function ServiceEditor({ profile }) {
  const { features, facility_code: code } = profile.data
  const { canWrite, readonlyMessage } = useReadOnlyMode()
  const update = useUpdateFeatureEntitlement()
  const [review, setReview] = useState(null)
  const notice = changeNotice(update, features)
  const submitting = useRef(false)
  const services = SERVICES.map(service => serviceState(service, features))
  const inpatient = services[0]
  const setup = inpatient.partial ? 'Custom inpatient settings' : inpatient.enabled ? 'Hospital' : 'Outpatient'
  const busy = update.isPending || profile.isFetching
  const disabled = busy || !canWrite()
  const current = review && review.revision === profile.dataUpdatedAt

  function save() {
    if (!current || disabled || submitting.current) return
    submitting.current = true
    update.mutate({ id: review.key, data: { scope: 'global', is_enabled: review.enabled } }, {
      // A lost response may follow a committed change. Only the submitting
      // editor's mounted observer should request a verification read.
      onError: () => profile.refetch({ cancelRefetch: false }),
      onSettled: () => { submitting.current = false },
    })
  }

  return (
    <section className="max-w-4xl px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words font-semibold">{code} · {setup}</p>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { update.reset(); profile.refetch() }}>
          Refresh services
        </Button>
      </div>
      {!canWrite() && <p className="mt-3 text-sm" role="status">{readonlyMessage}</p>}
      {notice && <p className="mt-3 text-sm font-medium" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      <ul className="mt-3 divide-y divide-border border-y border-border" aria-busy={busy}>
        {services.map(service => (
          <ServiceRow key={service.key} service={service} disabled={disabled}
            onReview={next => setReview({ ...next, revision: profile.dataUpdatedAt })} />
        ))}
      </ul>
      <ServiceSetup features={features} />
      <AlertDialog open={Boolean(review)} onOpenChange={open => { if (!open) setReview(null) }}>
        {review && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Turn {review.enabled ? 'on' : 'off'} {review.label} for {code}?</AlertDialogTitle>
              <AlertDialogDescription>{current ? changeDetails(review) : 'The settings changed. Close this window and review the latest services.'}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction disabled={disabled || !current} onClick={save}>{review.enabled ? 'Turn on' : 'Turn off'}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </section>
  )
}

function FacilityServices({ facilityId }) {
  const profile = useDeploymentProfile()
  if (profile.admissionDenied) return <PageState variant="denied" title="Facility services access required" />
  if (profile.isLoading) {
    const label = profile.catalogMetadata?.profileLabel
    return <PageState variant="loading" title="Checking facility services">
      {label && <p className="text-sm text-muted-foreground">{label} · Checking current services…</p>}
    </PageState>
  }
  const { features, facility_id, facility_code } = profile.data || {}
  const complete = INPATIENT.every(key => typeof features?.[key] === 'boolean')
    && SERVICES.every(({ key }) => typeof features?.[key] === 'boolean')
  if (profile.isError || !complete || features.admin !== true || !facility_code || facility_id !== facilityId) {
    return <PageState variant="error" title="Facility services unavailable"
      description="Current service settings could not be verified." action={() => profile.refetch()} />
  }
  return <ServiceEditor profile={profile} />
}

export default function FacilityServicesPage() {
  const { user } = useAuth()
  const transport = useV2TransportScope()
  const facilityId = user?.accessContext?.facility_id
  const allowed = canManageFacilityServices(user)
  const meta = usePageMeta({
    title: 'Facility services | HMS',
    breadcrumbs: [{ label: 'Settings', path: '/settings' }, { label: 'Facility services' }],
  })
  return (
    <PageShell>
      {meta}
      <PageHeader title="Facility services" description="Choose which services this facility offers." />
      {allowed && canManageAccessGrants(user) && (
        <ChronicleAccessSetting key={workflowAuthorizationIdentity(user, transport)} scope={authorizationScope(user, transport)} />
      )}
      {allowed
        ? <FacilityServices key={requestAuthorizationScope(user, transport)} facilityId={facilityId} />
        : <PageState variant="denied" title="Facility administration access required" />}
    </PageShell>
  )
}
