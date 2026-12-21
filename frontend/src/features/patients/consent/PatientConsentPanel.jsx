import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useWorkspaceDialogFocus } from '@/features/patients/components/workspaceDialogFocus';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { usePatientConsentAccess } from './access';
import { consentKeys, listPatientConsent } from './api';
import { ConsentRecords } from './ConsentRecords';
import { consentOutcome, consentScopes, formatConsentTime, isConsentId } from './model';
import { useConsentCommands } from './useConsentCommands';

function GrantForm({ draft, onReview }) {
  const [error, setError] = useState(null);
  function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const scope = fields.get('scope');
    const purpose = String(fields.get('purpose') ?? '').trim();
    const expiryField = fields.get('expiration');
    const expiry = expiryField ? new Date(expiryField) : null;
    if (!purpose || [...purpose].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })) {
      setError('Enter the purpose on one line.');
      return;
    }
    if (expiry && !(expiry.getTime() > Date.now())) {
      setError('Choose a future expiration.');
      return;
    }
    onReview({ scope, purpose, expiryField }, expiry?.toISOString() ?? null);
  }
  return <form className="grid min-w-0 gap-3 border-t pt-4" onSubmit={submit}>
    <label className="grid min-w-0 gap-1 text-sm font-medium">Consent scope
      <select name="scope" required defaultValue={draft?.scope ?? ''} className="h-10 min-w-0 rounded-md border border-input bg-background px-3 font-normal">
        <option value="" disabled>Select scope</option>
        {Object.entries(consentScopes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    <label className="grid min-w-0 gap-1 text-sm font-medium">Purpose
      <Textarea name="purpose" required maxLength={500} rows={2} defaultValue={draft?.purpose ?? ''} className="font-normal" />
    </label>
    <label className="grid min-w-0 gap-1 text-sm font-medium">Expiration (optional, local time)
      <Input type="datetime-local" name="expiration" defaultValue={draft?.expiryField ?? ''} className="font-normal" />
    </label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" className="justify-self-start">Review consent</Button>
  </form>;
}

function ConsentReview({ intent, onSubmit, onCancel, pending }) {
  const record = intent.kind === 'grant' ? intent.body : intent.record;
  const grant = intent.kind === 'grant';
  return <section aria-label={grant ? 'Review consent' : 'Review revocation'} className="grid gap-2 rounded-md border p-3">
    <h3 className="font-semibold">{grant ? 'Confirm consent' : 'Revoke this consent?'}</h3>
    <p>{consentScopes[record.scope]}</p>
    <p className="whitespace-normal break-words text-sm">{record.purpose}</p>
    <p className="text-sm">{formatConsentTime(record.expires_at)}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Back</Button>
      <Button type="button" variant={grant ? 'default' : 'destructive'} disabled={pending} onClick={onSubmit}>
        {pending ? 'Submitting…' : grant ? 'Record consent' : 'Confirm revocation'}
      </Button>
    </div>
  </section>;
}

function ConsentRecovery({ original, hasRetry, pending, onCheck, onRetry, onAcknowledge }) {
  return <section aria-label="Original consent request" className="grid justify-items-start gap-2 rounded-md border p-3">
    {original ? <>
      <p role="status" className="text-sm font-medium">{consentOutcome(original.receipt)}</p>
      <p className="text-sm">{consentScopes[original.receipt.grant.scope]}</p>
      <p className="text-sm break-words">{original.receipt.grant.purpose}</p>
      <p className="text-sm">{formatConsentTime(original.receipt.grant.expires_at)}</p>
      <Button type="button" variant="outline" onClick={onAcknowledge} disabled={pending}>Acknowledge original request</Button>
    </> : <>
      <p className="text-sm">Check the original request before recording another change.</p>
      <Button type="button" variant="outline" onClick={onCheck} disabled={pending}>
        {pending ? 'Checking…' : 'Check original request'}
      </Button>
      {hasRetry && <Button type="button" variant="outline" onClick={onRetry} disabled={pending}>Retry original request</Button>}
    </>}
  </section>;
}

function ConsentWorkspace({ patientId, access, busyChange }) {
  const queryClient = useQueryClient();
  const [cursorStack, setCursorStack] = useState([]);
  const cursor = cursorStack.at(-1) ?? null;
  const listKey = consentKeys.patient(access.scope, patientId);
  const query = useQuery({
    queryKey: [...listKey, cursor ? hashQueryValue(cursor) : null],
    queryFn: ({ signal }) => listPatientConsent(patientId, cursor, signal),
    retry: false,
    gcTime: 0,
  });
  const [draft, setDraft] = useState(null);
  const [intent, setIntent] = useState(null);
  const {
    action, canWrite, original, hasRetry, uncertainty, submit, recover, acknowledge, retry,
  } = useConsentCommands(patientId, access, busyChange, () => {
    setDraft(null);
    setIntent(null);
    setCursorStack([]);
    return queryClient.invalidateQueries({ queryKey: listKey });
  });

  if (query.isPending) return <p role="status">Loading consent records…</p>;
  if (query.isError) return <div className="grid justify-items-start gap-2">
    <p role="alert">Consent records could not be loaded.</p>
    <Button type="button" variant="outline" onClick={() => query.refetch()}>Check again</Button>
  </div>;

  return <div className="grid min-w-0 gap-4">
    {action.message && <p role="status" className="text-sm">{action.message}</p>}
    {action.error && <p role="alert" className="text-sm text-destructive">{action.error}</p>}
    {uncertainty.unavailable && <p role="alert" className="text-sm">Consent changes are unavailable until request review is restored.</p>}
    {uncertainty.entries.length > 0 && <ConsentRecovery original={original} hasRetry={hasRetry}
      pending={action.pending} onCheck={recover} onRetry={retry} onAcknowledge={acknowledge} />}
    <ConsentRecords rows={query.data.rows} canRevoke={canWrite && !action.pending && !intent}
      onRevoke={(record) => setIntent({ kind: 'revoke', grantId: record.id, record })}
      paging={{
        previous: cursorStack.length > 0 && !action.pending,
        next: Boolean(query.data.nextCursor) && !action.pending,
        onPrevious: () => setCursorStack((stack) => stack.slice(0, -1)),
        onNext: () => setCursorStack((stack) => [...stack, query.data.nextCursor]),
      }} />
    {canWrite && (intent
      ? <ConsentReview intent={intent} pending={action.pending} onSubmit={() => submit(intent)} onCancel={() => setIntent(null)} />
      : <GrantForm draft={draft} onReview={(input, expiresAt) => {
        setDraft(input);
        setIntent({ kind: 'grant', body: { scope: input.scope, purpose: input.purpose, expires_at: expiresAt } });
      }} />)}
  </div>;
}

export default function PatientConsentPanel({ open, onClose, patientId, patientName, patientCode, workspaceReturnFocus, workspaceFocusCycle }) {
  const access = usePatientConsentAccess();
  const focus = useWorkspaceDialogFocus(workspaceReturnFocus, open, workspaceFocusCycle);
  const [busy, setBusy] = useState(false);
  const authorized = Boolean(access && isConsentId(patientId));
  return <Dialog split={authorized} open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <DialogContent ref={focus.ref} onCloseAutoFocus={focus.onCloseAutoFocus}
      className="@container min-w-0 overflow-hidden [overflow-wrap:anywhere]"
      onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}>
      <DialogHeader className="shrink-0 pr-9 text-left">
        <DialogTitle>Patient consent</DialogTitle>
        <DialogDescription>
          {authorized && patientName ? <>
            <span className="font-medium text-foreground">{patientName}</span>
            {patientCode && <span className="ml-2 font-mono text-xs">MRN {patientCode}</span>}
          </> : 'Consent records for this facility.'}
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 min-w-0 content-start gap-4 overflow-y-auto overscroll-contain p-1">
        {authorized
          ? <ConsentWorkspace key={`${access.scope}:${hashQueryValue(patientId)}`} patientId={patientId} access={access} busyChange={setBusy} />
          : <p role="alert" className="text-sm">Current consent access could not be confirmed.</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
