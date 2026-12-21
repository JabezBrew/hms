import { DeltaChecks, LabPatientContext, PriorTestResult, SelectedOrderDetail } from '@/features/laboratory/components/LabPatientContext';
import { createContext, useContext, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { labKeys } from '@/features/laboratory/hooks';
import { OrderedDefinitionStatus } from '../ordered-definition/components/OrderedDefinitionDetails';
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
    {selected && <Dialog open onOpenChange={next => { if (!next) close(); }}><DialogContent className="flex max-h-[90dvh] min-w-0 flex-col overflow-y-auto p-4 sm:max-w-lg sm:p-6" onCloseAutoFocus={restoreFocus} onEscapeKeyDown={event => { if (workflow.dismissalLocked) event.preventDefault(); }} onInteractOutside={event => { if (workflow.dismissalLocked) event.preventDefault(); }}>
      <DialogHeader className="text-left">
        <DialogTitle>{selected.purpose === 'order' ? 'Verify All Results' : 'Verify Lab Result'}</DialogTitle>
        <DialogDescription>
          {selected.purpose === 'order'
            ? 'Check individual results for critical flags. This order summary does not include them.'
            : 'Confirm the exact saved result before verification.'}
        </DialogDescription>
      </DialogHeader>
      {workflow.reviewValue && (
        <div className="space-y-1 border-y py-3 text-sm [overflow-wrap:anywhere]">
          <p className="font-medium">MRN <span className="font-mono">{workflow.reviewValue.patient_code || "Unavailable"}</span></p>
          <p className="text-xs text-muted-foreground">Order <span className="font-mono">{selected.purpose === 'order' ? workflow.reviewValue.id : workflow.reviewValue.order_id}</span></p>
        </div>
      )}
      <div className="min-w-0 space-y-4 [@media(min-height:640px)]:min-h-0 [@media(min-height:640px)]:overflow-y-auto">
        {workflow.busy && <p role="status" className="text-sm text-muted-foreground">{workflow.phase === 'writing' ? 'Submitting verification…' : 'Confirming the exact record and current access…'}</p>}
        {workflow.reviewValue && (selected.purpose === 'result'
          ? <SingleReview value={workflow.reviewValue} />
          : <OrderReview order={workflow.reviewValue} />)}
        {deniedSelf && <Alert><AlertDescription>The server refused self-verification. Another authorized reviewer must verify this result or order.</AlertDescription></Alert>}
        {!access.canWrite && access.canReview && <Alert><AlertDescription>To verify results, confirm your password and use a connection that allows changes.</AlertDescription><div className="col-start-2 mt-3 flex flex-wrap gap-2">{access.requestReauthentication && <Button type="button" variant="outline" disabled={workflow.busy} onClick={access.requestReauthentication}>Confirm current credentials</Button>}</div></Alert>}
        {workflow.phase === 'saved' && <p role="status" className="text-sm">Verification completed.{workflow.error ? ' The saved records could not refresh; refresh them before continuing.' : ' Review the refreshed saved records for their current status.'}</p>}
      </div>
      {workflow.phase === 'saved' ? <Button type="button" variant="outline" onClick={close}>Close</Button> : <VerificationReviewActions workflow={workflow} onCancel={close} onRefresh={() => prepare(selected.purpose, selected.id)} onConfirm={() => { void workflow.confirm().catch(() => {}); }} />}
    </DialogContent></Dialog>}
  </FlowContext.Provider>;
}
function OrderReview({ order }) {
  return (
    <DeltaChecks order={order}>
      <LabPatientContext order={order} showName showSpecimens />
      <dl className="divide-y text-sm">
        {order.order_tests.map(({ id, test_id, test, result }) => (
          <div key={id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 [overflow-wrap:anywhere]">
            <dt className="font-medium">
              {test.ordered_definition.state === 'captured'
                ? test.ordered_definition.name || "Blank text"
                : <OrderedDefinitionStatus definition={test.ordered_definition} currentLabel={test.name} />}
            </dt>
            <dd>
              {result ? (
                <>
                  <span className="whitespace-pre-wrap font-mono">{result.value} {result.unit}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{result.verified_at ? "Verified" : "Pending"}</span>
                </>
              ) : "No result"}
              <PriorTestResult testId={test_id} />
            </dd>
          </div>
        ))}
      </dl>
    </DeltaChecks>
  );
}

function SingleReview({ value }) {
  if (!value.test_id || !value.patient_id || !value.specimen_id) return <ResultReview value={value} />;
  return (
    <SelectedOrderDetail orderId={value.order_id} patientId={value.patient_id}>
      {(order, pending) => {
        const exact = order?.order_tests.some(row => row.test_id === value.test_id && row.result?.id === value.id)
          && order.specimens.some(specimen => specimen.id === value.specimen_id);
        return (
          <DeltaChecks order={exact ? order : null}>
            {exact ? <LabPatientContext order={order} showName showSpecimens specimenId={value.specimen_id} /> : (
              <p role="status" className="text-sm text-muted-foreground">
                {pending ? 'Loading order details…' : 'Patient context and previous results unavailable.'}
              </p>
            )}
            <ResultReview value={value} />
          </DeltaChecks>
        );
      }}
    </SelectedOrderDetail>
  );
}

function ResultReview({ value }) {
  const captured = value.ordered_definition.state === 'captured';
  return (
    <dl className="space-y-3 text-sm [overflow-wrap:anywhere]">
      <div>
        <dt className="text-muted-foreground">{captured ? 'Recorded test' : 'Test'}</dt>
        <dd className="font-medium">
          {captured
            ? value.ordered_definition.name || "Blank text"
            : <OrderedDefinitionStatus definition={value.ordered_definition} currentLabel={value.test_name} />}
          {value.is_critical === true && <span className="ml-2 text-sm font-semibold text-destructive">Critical</span>}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Entered result and unit</dt>
        <dd className="whitespace-pre-wrap font-mono text-base">{value.value} {value.unit}</dd>
        <dd><PriorTestResult testId={value.test_id} /></dd>
      </div>
    </dl>
  );
}

export function ResultVerificationAction({ result }) {
  const flow = useContext(FlowContext), hint = resultVerificationHint(result);
  return <VerificationActionButton purpose="result" {...hint} canReview={flow?.canReview === true} onReview={opener => flow?.prepare('result', result.id, opener)} />;
}
export function OrderVerificationAction({ orderId, results }) {
  const flow = useContext(FlowContext), hint = orderVerificationHint(orderId, results);
  return <VerificationActionButton purpose="order" {...hint} canReview={flow?.canReview === true} onReview={opener => flow?.prepare('order', orderId, opener)} />;
}
