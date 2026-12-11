import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { acknowledgeWriteResponse, assertWriteRecoveryReadCurrent, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { useCommandTransportLifetime } from '@/shared/hooks/useCommandTransportLifetime';
import { currentDefinitionRead, currentDefinitionRefusal, definitionApi, definitionWriteBlocked, isDefinitionLocallyUnsent, isDefinitionWriteUnconfirmed } from './api';
import { verifiedReceipt } from './model';

const initial = () => ({ phase: 'idle', command: null, saved: null, savedLease: null, original: null, error: null });
const unknownCopy = 'The definition outcome is unknown. Keep this exact request. Current definitions, history and a missing original result cannot confirm it.';
const definitionWorkflow = { api: definitionApi, verify: verifiedReceipt };
export function useDefinitionCommand(access, onDenied, workflow = definitionWorkflow) {
  const [state, setState] = useState(initial), latest = useRef(state), operation = useRef(null), mounted = useRef(false);
  const uncertain = useRef(null), didSubmit = useRef(false);
  const publish = useCallback(value => { latest.current = typeof value === 'function' ? value(latest.current) : value; if (mounted.current) setState(latest.current); }, []);
  const interrupt = useCallback(() => {
    publish(old => old.command && (didSubmit.current || old.phase === 'unknown')
      ? { ...old, phase: 'unknown', original: null, error: unknownCopy } : initial());
  }, [publish]);
  const interrupted = useCommandTransportLifetime(operation, interrupt);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); operation.current = null; latest.current = initial(); uncertain.current = null; }; }, []);
  useLayoutEffect(() => {
    if (!access.canWrite && operation.current?.mode === 'write') { const controller = operation.current; operation.current = null; controller.abort(); interrupt(); }
  }, [access.canWrite, interrupt]);
  const current = (controller, lease) => mounted.current && operation.current === controller && !controller.signal.aborted && !interrupted(controller) && lease.isCurrent();
  const submit = async command => {
    if (!mounted.current || operation.current || latest.current.phase !== 'idle' || !access.currentWriteAllowed() || definitionWriteBlocked()) return;
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    const controller = new AbortController(); controller.mode = 'write'; operation.current = controller; didSubmit.current = false;
    publish({ ...initial(), phase: 'writing', command });
    let response;
    try {
      const result = await workflow.api.write(command, { signal: controller.signal,
        current: () => current(controller, lease) && access.currentWriteAllowed(),
        onDispatch: () => { didSubmit.current = true; } }); response = result.response;
      if (!current(controller, lease)) {
        try { markWriteResponseUncertain(response); uncertain.current = response; }
        catch { /* Preserve the shared storage-fault barrier. */ }
        interrupt();
        return;
      }
      // Validated before transport confirmation; no copied/stale success publishes.
      acknowledgeWriteResponse(response); publish({ ...initial(), phase: 'saved', command, saved: result.value, savedLease: lease });
    } catch (error) {
      if (isDefinitionWriteUnconfirmed(error)) uncertain.current ||= error;
      if (mounted.current && latest.current.command === command && currentDefinitionRefusal(error, command, access.user)) {
        uncertain.current = null;
        const local = isDefinitionLocallyUnsent(error);
        publish({ ...initial(), error: local ? 'This definition was not submitted. Resolve the current access or recovery notice, then explicitly review again.'
          : error.status === 409 ? 'The reviewed definition was refused. Refresh current state and review again.' : 'The server refused this definition request. Confirm current access and review again.' });
        if (!local && error.status === 403 && error.data?.error?.code !== 'reauth_required') onDenied();
        return;
      }
      if (!current(controller, lease)) { interrupt(); return; }
      const ambiguous = isDefinitionWriteUnconfirmed(error) || Boolean(response) || didSubmit.current;
      if (ambiguous) publish(old => ({ ...old, phase: 'unknown', original: null, error: unknownCopy }));
      else {
        publish({ ...initial(), error: error.status === 409 ? 'The reviewed definition could not be changed. Refresh current state and review again.' : 'The request was refused before confirmation. Refresh access and explicitly review again.' });
        if (error.status === 403 && error.data?.error?.code !== 'reauth_required') onDenied();
      }
    } finally { if (operation.current === controller) operation.current = null; }
  };
  const recover = async () => {
    const retained = latest.current;
    if (!mounted.current || operation.current || retained.phase !== 'unknown' || !retained.command || !access.currentWriteAllowed()) return;
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    const controller = new AbortController(); controller.mode = 'read'; operation.current = controller;
    publish(old => ({ ...old, original: null, error: null }));
    try {
      const command = retained.command, result = await workflow.api.original(command.input.input.client_request_id, command.actorId, { signal: controller.signal, command });
      if (!current(controller, lease)) return;
      assertWriteRecoveryReadCurrent(result.response);
      publish(old => ({ ...old, original: { ...result, lease }, error: null }));
    } catch (error) {
      if (current(controller, lease)) { publish(old => ({ ...old, original: null, error: unknownCopy })); if (isCurrentReadDenial(error)) onDenied(); }
    } finally { if (operation.current === controller) { operation.current = null; publish(old => ({ ...old })); } }
  };
  const acknowledgeOriginal = async () => {
    const retained = latest.current, original = retained.original;
    if (!mounted.current || operation.current || retained.phase !== 'unknown' || !original || !access.currentWriteAllowed() || !original.lease.isCurrent() || !currentDefinitionRead(original.value)) return;
    const controller = new AbortController(); controller.mode = 'read'; operation.current = controller;
    publish(old => ({ ...old }));
    try {
      await workflow.verify(original.value, { requestId: retained.command.input.input.client_request_id, actorId: retained.command.actorId, command: retained.command });
      if (!current(controller, original.lease) || !access.currentWriteAllowed()) return;
      assertWriteRecoveryReadCurrent(original.response);
      if (!uncertain.current) throw new Error('The exact retained uncertainty could not be confirmed.');
      acknowledgeWriteResponse(uncertain.current);
      publish({ ...initial(), phase: 'saved', command: retained.command, saved: original.value, savedLease: original.lease });
    } catch { if (current(controller, original.lease)) publish(old => ({ ...old, original: null, error: unknownCopy })); }
    finally { if (operation.current === controller) { operation.current = null; publish(old => ({ ...old })); } }
  };
  const reset = () => { if (operation.current || latest.current.phase === 'unknown') return false; uncertain.current = null; didSubmit.current = false; publish(initial()); return true; };
  const cancelRead = () => {
    if (operation.current?.mode !== 'read') return;
    const controller = operation.current; operation.current = null; controller.abort();
    publish(old => ({ ...old, original: null, error: old.phase === 'unknown' ? unknownCopy : old.error }));
  };
  const originalCurrent = Boolean(access.canRecover && state.original?.lease.isCurrent() && currentDefinitionRead(state.original.value));
  return { ...state, saved: access.canRecover && state.savedLease?.isCurrent() ? state.saved : null,
    original: originalCurrent ? state.original.value : null, submit, recover, acknowledgeOriginal, reset,
    currentLocked: () => latest.current.phase !== 'idle',
    currentBusy: () => Boolean(operation.current) || latest.current.phase === 'writing',
    currentSaved: () => mounted.current && latest.current.phase === 'saved',
    dismissalLocked: () => operation.current?.mode === 'write' || latest.current.phase === 'writing', cancelRead,
    busy: Boolean(operation.current) || state.phase === 'writing', locked: state.phase !== 'idle', unknown: state.phase === 'unknown' };
}
