import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { credentialWindowExpired, needsCredentialConfirmation } from '@/features/auth/protectedAction'
import { getV2ClientScopeKey } from '@/lib/api/v2/client'
import { waitForNetworkWriteAccess } from '@/lib/api/v2/networkAccessGuard'
import { useAuth } from '@/lib/auth'
import { authorizationIdentity } from '@/shared/lib/authorizationScope'
import { canManageAccessGrants, canManageFacilityServices } from '@/shared/lib/features'
import { serverClock } from '@/shared/lib/serverClock'
import { chronicleAccessKey, readChronicleAccess, saveChronicleAccess } from '../api/chronicleAccess'
import { assertNetworkSession } from '../network/model'

function accessDescription(required) {
  return required
    ? 'Staff need clinical access and a care relationship to open a chart.'
    : 'Staff with clinical access can open active charts at this facility without a care relationship. Existing permissions still apply.'
}

function canChange(network) {
  return network.networkConfirmed && network.canWrite() && network.networkDecision?.classification === 'onsite'
}

function writeError(error) {
  if (error?.status === 401) return 'Sign in again to review chart access.'
  if (error?.data?.error?.code === 'chronicle_access_version_conflict') return 'Someone else changed this setting. Review the current setting before trying again.'
  if (error?.data?.error?.code === 'chronicle_access_onsite_required') return 'Connect to the facility network to change chart access.'
  if (error?.status === 403) return 'You don’t have permission to change chart access.'
  return 'The change could not be confirmed. Check the current setting before trying again.'
}

async function confirmUser(user, reauthenticate, password, signal) {
  const current = await reauthenticate(user.email, password, user.facilityCode, { signal })
  assertNetworkSession(user, current)
  if (!canManageAccessGrants(current) || !canManageFacilityServices(current)
    || current.accessContext.permission_version !== user.accessContext.permission_version
    || current.accessContext.session_version !== user.accessContext.session_version
    || current.accessContext.auth_security?.privileged_actions_allowed !== true) {
    throw new Error('Account confirmation failed.')
  }
  await waitForNetworkWriteAccess({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(current), signal })
}

function ChangeDialog({ review, current, facility, onClose, onSave, saving, disabled }) {
  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="pr-5">{review.change.require_care_team ? 'Require a care team?' : 'Remove the care team requirement?'}</DialogTitle>
          <DialogDescription>
            {current ? <>This applies to {facility}. {accessDescription(review.change.require_care_team)}</> : 'The setting changed. Close this window and review the current setting.'}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={onSave}>
          {current && review.passwordRequired && (
            <div className="grid gap-2">
              <Label htmlFor="chart-access-password">Current password</Label>
              <Input id="chart-access-password" name="password" type="password" autoComplete="current-password" required disabled={saving} />
            </div>
          )}
          {review.error && <p role="alert" className="text-sm text-destructive">{review.error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={disabled || !current}>{saving ? 'Saving…' : 'Save change'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function ChronicleAccessSetting({ scope }) {
  const { user, reauthenticate } = useAuth()
  const network = useReadOnlyMode()
  const policy = useQuery({
    queryKey: chronicleAccessKey(scope), queryFn: readChronicleAccess,
    retry: false, gcTime: 0, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: true,
  })
  const [review, setReview] = useState(null)
  const [notice, setNotice] = useState(null)
  const [saving, setSaving] = useState(false)
  const active = useRef(null)
  const connection = useRef(network)
  useLayoutEffect(() => { connection.current = network }, [network])
  useLayoutEffect(() => () => active.current?.abort(), [])
  const setting = policy.isSuccess && policy.isFetchedAfterMount ? policy.data : null
  const current = review && setting?.version === review.change.expected_version
  const disabled = saving || policy.isFetching || !canChange(network)

  function open(required) {
    setNotice(null)
    setReview({
      change: { require_care_team: required, expected_version: setting.version },
      passwordRequired: credentialWindowExpired(serverClock(network.networkDecision)),
    })
  }

  async function save(event) {
    event.preventDefault()
    if (!current || disabled || active.current) return
    const form = event.currentTarget
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setSaving(true)
    let submitted = false
    try {
      if (review.passwordRequired) {
        const password = form.elements.password.value
        form.reset()
        await confirmUser(user, reauthenticate, password, signal)
      }
      if (signal.aborted) return
      if (!canChange(connection.current)) {
        setReview(null)
        setNotice({ error: 'Connect to the facility network to change chart access.' })
        return
      }
      submitted = true
      const saved = await saveChronicleAccess(review.change, signal)
      if (signal.aborted) return
      setReview(null)
      const result = await policy.refetch()
      if (signal.aborted) return
      setNotice(result.isSuccess && result.data.version === saved.version && result.data.require_care_team === saved.require_care_team
        ? { savedVersion: saved.version } : { error: 'The current setting could not be verified. Refresh chart access.' })
    } catch (error) {
      if (signal.aborted) return
      if (!submitted || needsCredentialConfirmation(error)) {
        setReview({ ...review, passwordRequired: true, error: submitted ? 'Confirm your password to continue.' : 'Your sign-in could not be confirmed. Check your password and connection.' })
        return
      }
      setReview(null)
      setNotice({ error: writeError(error) })
      await policy.refetch()
    } finally {
      active.current = null
      if (!signal.aborted) setSaving(false)
    }
  }

  return (
    <section id="chart-access" aria-labelledby="chart-access-title" className="max-w-4xl border-b border-border p-4 sm:px-6">
      <h2 id="chart-access-title" className="font-semibold">Patient charts</h2>
      {setting ? (
        <div className="mt-2 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <Label htmlFor="require-care-team">Require care team</Label>
            <p id="chart-access-scope" className="mt-0.5 text-sm text-muted-foreground">{accessDescription(setting.require_care_team)}</p>
            {!canChange(network) && <p className="mt-1 text-sm">Connect to the facility network to change this setting.</p>}
          </div>
          <Switch id="require-care-team" aria-describedby="chart-access-scope" checked={setting.require_care_team} disabled={disabled} onCheckedChange={open} />
        </div>
      ) : policy.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p role="status">Chart access settings are unavailable.</p>
          <Button type="button" size="sm" variant="outline" disabled={policy.isFetching} onClick={() => policy.refetch()}>Refresh chart access</Button>
        </div>
      ) : <p role="status" className="text-sm text-muted-foreground">Checking chart access…</p>}
      {notice?.error && <p role="alert" className="mt-2 text-sm text-destructive">{notice.error}</p>}
      {setting && notice?.savedVersion === setting.version && <p role="status" className="mt-2 text-sm">Chart access updated.</p>}
      {review && <ChangeDialog review={review} current={current} facility={user.facilityCode} disabled={disabled} saving={saving} onClose={() => setReview(null)} onSave={save} />}
    </section>
  )
}
