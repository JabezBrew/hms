import { createContext, useContext, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { labKeys } from '@/features/laboratory/hooks';
import { observationAdmitted, readObservation } from '../ordered-definition/readScope';
import { VerificationActionButton, VerificationReviewActions } from './VerificationReviewActions';
import { currentVerificationRead, uncertainVerificationFailure, verificationApi } from './api';
import { orderVerificationHint, resultVerificationHint } from './hints';
import { useVerificationAccess } from './useVerificationAccess';
import { useVerificationReview } from './useVerificationReview';

const FlowContext = createContext(null);
export function VerificationFlowProvider({ children }) {
  const { user } = useAuth();
  return isRustV2ApiMode() && user?.id ? <RustVerificationFlow>{children}</RustVerificationFlow> : children;
}
function RustVerificationFlow({ children }) {
  const access = useVerificationAccess();
  return <ScopedVerificationFlow key={access.scope} access={access}>{children}</ScopedVerificationFlow>;
}
function ScopedVerificationFlow({ access, children }) {
  const client = useQueryClient();
  const [selected, setSelected] = useState(null);
  const closing = useRef(null);
  const workflow = useVerificationReview({ scope: access.scope, canRead: access.canReview, canWrite: access.canWrite,
    isAdmitted: value => observationAdmitted(value) && currentVerificationRead(value),
    readResult: (id, { signal }) => readObservation(access.observation, () => verificationApi.readResult(id, { signal }), signal),
    readOrder: (id, { signal }) => readObservation(access.observation, () => verificationApi.readOrder(id, { signal }), signal),
    writeResult: verificationApi.writeResult, writeOrder: verificationApi.writeOrder, isUncertainFailure: uncertainVerificationFailure,
    onSaved: async () => { await Promise.all([client.invalidateQueries({ queryKey: labKeys.results() }), client.invalidateQueries({ queryKey: labKeys.orders() })]); },
  });
  const prepare = (purpose, id, opener) => {
    if (!access.canReview || workflow.busy || workflow.phase === 'unknown') return;
    if (opener) {
      closing.current = null;
      setSelected({ purpose, id, opener, fallback: opener.closest('main') });
    }
    void workflow.prepare(purpose, id).catch(() => {});
  };
  const close = () => {
    if (!workflow.cancel()) return;
    closing.current = selected;
    setSelected(null);
  };
  const restoreFocus = event => {
    event.preventDefault();
    if (closing.current !== selected || event.currentTarget.isConnected) return;
    closing.current = null;
    const { opener, fallback } = selected;
    if (opener.isConnected && !opener.matches(':disabled, [aria-disabled="true"]')
      && !opener.closest('[hidden], [inert], [aria-hidden="true"]')) {
      opener.focus();
    }
    if (opener.ownerDocument.activeElement !== opener && fallback?.isConnected
      && !fallback.closest('[hidden], [inert], [aria-hidden="true"]')) {
      fallback.focus();
    }
  };
  const deniedSelf = workflow.error?.status === 403 && workflow.error?.data?.error?.code === 'lab_result_self_verification_denied';
  const flow = { prepare, canReview: access.canReview && !workflow.busy && workflow.phase !== 'unknown', busy: workflow.busy };
  return <FlowContext.Provider value={flow}>{children}
    {!selected && workflow.phase === 'unknown' && <Alert><AlertDescription>The verification outcome is unknown. Review the saved records and the verification notice before starting another verification.</AlertDescription></Alert>}
    {selected && <Dialog open onOpenChange={next => { if (!next) close(); }}><DialogContent className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden sm:max-w-lg" onCloseAutoFocus={restoreFocus} onEscapeKeyDown={event => { if (workflow.dismissalLocked) event.preventDefault(); }} onInteractOutside={event => { if (workflow.dismissalLocked) event.preventDefault(); }}>
      <DialogHeader><DialogTitle>{selected.purpose === 'order' ? 'Verify All Results' : 'Verify Lab Result'}</DialogTitle><DialogDescription>{selected.purpose === 'order' ? 'Review all pending results for this order, including results outside this page.' : 'Confirm the exact saved result before verification.'}</DialogDescription></DialogHeader>
      <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto">
        {workflow.busy && <p role="status" className="text-sm text-muted-foreground">{workflow.phase === 'writing' ? 'Submitting verification…' : 'Confirming the exact record and current access…'}</p>}
        {workflow.reviewValue && selected.purpose === 'result' && <ResultReview value={workflow.reviewValue} />}
        {deniedSelf && <Alert><AlertDescription>The server refused self-verification. Another authorized reviewer must verify this result or order.</AlertDescription></Alert>}
        {!access.canWrite && access.canReview && <Alert><AlertDescription>Verification requires an enrolled passkey, fresh passkey verification and current credentials on a writable connection. Eligibility alone does not authorize submission.</AlertDescription><div className="col-start-2 mt-3 flex flex-wrap gap-2">{access.passkeyEnrolled && access.requestReauthentication && <Button type="button" variant="outline" disabled={workflow.busy} onClick={access.requestReauthentication}>Confirm current credentials</Button>}<Button asChild variant="link"><Link to="/settings/security">Review security settings</Link></Button></div></Alert>}
        {workflow.phase === 'saved' && <p role="status" className="text-sm">Verification completed.{workflow.error ? ' The saved records could not refresh; refresh them before continuing.' : ' Review the refreshed saved records for their current status.'}</p>}
      </div>
      {workflow.phase === 'saved' ? <Button type="button" variant="outline" onClick={close}>Close</Button> : <VerificationReviewActions workflow={workflow} onCancel={close} onRefresh={() => prepare(selected.purpose, selected.id)} onConfirm={() => { void workflow.confirm().catch(() => {}); }} />}
    </DialogContent></Dialog>}
  </FlowContext.Provider>;
}
function ResultReview({ value }) {
  const name = value.ordered_definition.state === 'captured' ? value.ordered_definition.name : value.test_name;
  return <dl className="space-y-3 rounded-xl border bg-muted/30 p-4 text-sm"><div><dt className="text-xs text-muted-foreground">Recorded test</dt><dd className="mt-1 [overflow-wrap:anywhere]">{name}</dd></div><div><dt className="text-xs text-muted-foreground">Entered result and unit</dt><dd className="mt-1 whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">{value.value} {value.unit}</dd></div></dl>;
}
export function ResultVerificationAction({ result }) {
  const flow = useContext(FlowContext), hint = resultVerificationHint(result);
  return <VerificationActionButton purpose="result" {...hint} canReview={flow?.canReview === true} onReview={opener => flow?.prepare('result', result.id, opener)} />;
}
export function OrderVerificationAction({ orderId, results }) {
  const flow = useContext(FlowContext), hint = orderVerificationHint(orderId, results);
  return <VerificationActionButton purpose="order" {...hint} canReview={flow?.canReview === true} onReview={opener => flow?.prepare('order', orderId, opener)} />;
}
