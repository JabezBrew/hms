import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { userHasCapability } from '@/shared/lib/access';
import { requestAuthorizationScope, workflowAuthorizationIdentity } from '@/shared/lib/authorizationScope';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { canWriteSeriesOnNetwork, hasFreshSeriesRead, useSeriesAutomation } from './hooks';
import { scheduledSeriesApi, validSchedulerIdentity } from './scheduledSeriesApi';

const capability = 'admin.authority.manage';

function sameAuthority(user, authenticated) {
  return authenticated?.id === user.id && authenticated.facilityCode === user.facilityCode
    && authenticated.accessContext?.facility_id === user.accessContext.facility_id
    && authenticated.accessContext?.active_profile === user.accessContext.active_profile
    && authenticated.accessContext?.session_version === user.accessContext.session_version
    && authenticated.accessContext?.permission_version === user.accessContext.permission_version
    && userHasCapability(authenticated, capability);
}

function AutomationEditor({ user, authenticate, scope }) {
  const id = useId();
  const query = useSeriesAutomation(scope, true);
  const active = useRef(null);
  const [draftIdentity, setDraftIdentity] = useState(null);
  const [review, setReview] = useState(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [unknown, setUnknown] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const automation = hasFreshSeriesRead(query) ? query.data : null;
  const currentIdentity = draftIdentity ?? automation?.service_identity_id ?? '';
  const network = useReadOnlyMode({ optional: true });
  const currentNetwork = useRef(network);
  const canChange = canWriteSeriesOnNetwork(network) && network.networkDecision.classification === 'onsite';
  const canVerify = Boolean(authenticate && user.accessContext.auth_security?.passkey_enrolled === true);
  useLayoutEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => { currentNetwork.current = network; }, [network]);

  async function confirm(event) {
    event.preventDefault();
    if (active.current || unknown || !review || review.expected_version !== automation?.version || !canVerify
      || !canChange || !canWriteSeriesOnNetwork(currentNetwork.current)) return;
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setMessage(null); setReceipt(null);
    const credential = password || undefined;
    setPassword('');
    let dispatched = false;
    try {
      const authenticated = await authenticate(user.email, credential, user.facilityCode, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!sameAuthority(user, authenticated)) {
        setMessage('Your account or access changed. Review the facility setting again.');
        return;
      }
      if (authenticated.accessContext.auth_security?.session_assurance?.method !== 'passkey') {
        setMessage('A current passkey could not be verified. Review the facility setting again.');
        return;
      }
      if (!canWriteSeriesOnNetwork(currentNetwork.current) || currentNetwork.current.networkDecision.classification !== 'onsite') {
        setMessage('Use the facility network to change scheduled booking settings.');
        return;
      }
      dispatched = true;
      const saved = await scheduledSeriesApi.updateAutomation(review, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setReceipt(saved); setReview(null); setDraftIdentity(null);
      void query.refetch();
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error.data?.error?.code;
      const unconfirmed = dispatched && (!error.status || error.status >= 500 || String(code || '').endsWith('_unconfirmed'));
      setUnknown(unconfirmed);
      if (unconfirmed) setMessage('The change may have been saved. Refresh the facility setting to check its current status.');
      else if (code === 'appointment_series_automation_onsite_required') setMessage('Use the facility network to change scheduled booking settings.');
      else if (!dispatched || code === 'passkey_verification_required') setMessage('Passkey verification could not be completed. Confirm your password too if needed.');
      else setMessage('The facility setting could not be updated. Refresh its current status before reviewing another change.');
      if (dispatched && !unconfirmed) { setReview(null); void query.refetch(); }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }

  return <Card>
    <CardHeader><CardTitle>Facility setting</CardTitle></CardHeader>
    <CardContent className="grid gap-4">
      {query.isError ? <Alert variant="destructive"><AlertDescription>The facility setting could not be loaded.</AlertDescription></Alert> : automation ? <p role="status">Scheduled booking is {automation.enabled ? 'enabled' : 'disabled'}.</p> : <p role="status">Checking the current facility setting…</p>}
      {receipt && <p role="status">Saved · Scheduled booking {receipt.enabled ? 'enabled' : 'disabled'}.</p>}
      {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
      {automation && (!canVerify || !canChange) && <p className="text-sm text-muted-foreground">Use an enrolled passkey on the facility network to change this setting.</p>}
      {automation && !review && !unknown && canChange && <>
        <div className="grid gap-2"><Label htmlFor={`${id}-identity`}>Scheduler service identity UUID</Label><Input id={`${id}-identity`} value={currentIdentity} onChange={(event) => setDraftIdentity(event.target.value)} disabled={automation.enabled} autoComplete="off" />{!automation.service_identity_id && <p className="text-sm text-muted-foreground">Get the configured scheduler service identity from your deployment operator.</p>}</div>
        <Button type="button" disabled={!validSchedulerIdentity(currentIdentity.trim()) || !canVerify} className="justify-self-start" onClick={() => { setReceipt(null); setMessage(null); setReview({ expected_version: automation.version, enabled: !automation.enabled, service_identity_id: currentIdentity.trim() }); }}>
          Review {automation.enabled ? 'disabling' : 'enabling'} scheduled booking
        </Button>
      </>}
      {review && !unknown && canChange && <form className="grid gap-4" onSubmit={confirm}>
        <div className="grid gap-1 rounded-xl border p-3">
          <h3 className="text-sm font-semibold">{review.enabled ? 'Enable scheduled booking' : 'Disable scheduled booking'}</h3>
          <p className="break-all text-sm text-muted-foreground">Scheduler service identity {review.service_identity_id}</p>
          {!review.enabled && <p className="text-sm text-muted-foreground">The service will stop processing scheduled booking plans for this facility.</p>}
        </div>
        <div className="grid gap-2"><Label htmlFor={`${id}-password`}>Current password (if required)</Label><Input id={`${id}-password`} type="password" autoComplete="current-password" value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} /></div>
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => { setReview(null); setPassword(''); }}>Back</Button><Button type="submit" disabled={busy || !canVerify || review.expected_version !== automation?.version}>{busy ? 'Verifying and saving…' : review.enabled ? 'Verify passkey and enable' : 'Verify passkey and disable'}</Button></div>
      </form>}
      <Button type="button" variant="outline" className="justify-self-start" disabled={query.isFetching || busy} onClick={() => query.refetch()}>Refresh facility setting</Button>
    </CardContent>
  </Card>;
}

export default function SeriesAutomationSettingsPage() {
  const meta = usePageMeta({ title: 'Scheduled appointment booking', breadcrumbs: [{ label: 'Settings', path: '/settings' }, { label: 'Scheduled appointment booking' }] });
  const { user, reauthenticate } = useAuth();
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const allowed = isRustV2ApiMode() && user?.id && user.email && user.facilityCode
    && user.accessContext?.facility_id && user.accessContext?.active_profile && userHasCapability(user, capability);
  return <PageShell>{meta}<PageHeader title="Scheduled appointment booking" description="Allow staff to schedule an attempt to book an exact, reviewed group of appointments." />
    {allowed ? <div className="mx-auto w-full max-w-3xl p-4 sm:p-6"><AutomationEditor key={workflowAuthorizationIdentity(user, transport)} user={user} authenticate={reauthenticate} scope={requestAuthorizationScope(user, transport)} /></div>
      : <PageState variant="denied" title="Facility administration access required" />}
  </PageShell>;
}
