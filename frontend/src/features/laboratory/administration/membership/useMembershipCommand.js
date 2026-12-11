import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { acknowledgeWriteResponse, assertWriteRecoveryReadCurrent, getWriteUncertaintySnapshot, laboratoryPanelMembershipCommandRecoveryCandidate, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { MembershipWriteUnconfirmed, membershipApi, membershipWriteBlocked } from './api';

const pendingCopy = 'Check the original request result before making another change.';

export function useMembershipCommand(access, onDenied, onRecorded, beginActivity) {
  const uncertainty = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const [state, setState] = useState({ phase: 'idle' });
  const mounted = useRef(false), operation = useRef(null), retained = useRef(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      operation.current?.abort(); operation.current?.release(); operation.current = null;
    };
  }, []);

  const begin = mode => {
    if (!mounted.current || operation.current || !access.currentWriteAllowed()) return null;
    const lease = access.observation.capture();
    if (!lease.isCurrent()) return null;
    const controller = new AbortController();
    controller.mode = mode;
    controller.release = beginActivity();
    operation.current = controller;
    return { lease, controller, current: () => mounted.current && operation.current === controller
      && !controller.signal.aborted && lease.isCurrent() && access.currentWriteAllowed() };
  };
  const finish = ({ controller }) => {
    if (operation.current !== controller) return;
    operation.current = null; controller.release();
  };
  const submit = async (command, reviewCurrent) => {
    if (retained.current || membershipWriteBlocked() || !reviewCurrent()) return;
    const work = begin('write'); if (!work) return;
    setState({ phase: 'saving' });
    let dispatched = false;
    try {
      const result = await membershipApi.write(command, { signal: work.controller.signal,
        current: () => work.current() && reviewCurrent(), onDispatch: () => { dispatched = true; } });
      if (work.current()) {
        setState({ phase: 'saved', result, lease: work.lease });
        void Promise.resolve(onRecorded()).catch(() => {});
      }
    } catch (error) {
      if (error instanceof MembershipWriteUnconfirmed) retained.current = { command, error };
      if (!mounted.current) return;
      if (retained.current) setState({ phase: 'unknown', message: pendingCopy });
      else {
        const message = dispatched && error.status === 409 ? 'The reviewed membership changed. Refresh and review it again.'
          : dispatched ? 'The server refused this membership change.' : 'The membership change was not submitted.';
        setState({ phase: 'refused', message });
      }
    } finally { finish(work); }
  };
  const recover = async () => {
    const work = begin('read'); if (!work) return;
    const unresolved = retained.current;
    setState({ phase: 'looking' });
    try {
      const command = unresolved?.command;
      const requestId = command?.body.client_request_id || await laboratoryPanelMembershipCommandRecoveryCandidate();
      if (!requestId || !work.current()) throw new Error();
      const result = await membershipApi.original(requestId, access.user.id, { command, signal: work.controller.signal });
      if (work.current()) setState({ phase: 'original', result, lease: work.lease });
      else if (mounted.current) setState({ phase: 'unknown', message: pendingCopy });
    } catch (error) {
      if (mounted.current) {
        setState({ phase: 'unknown', message: 'The original panel membership result could not be confirmed.' });
        if (isCurrentReadDenial(error)) onDenied();
      }
    } finally { finish(work); }
  };
  const acceptOriginal = () => {
    if (!retained.current || !access.currentWriteAllowed() || state.phase !== 'original' || !state.lease.isCurrent()) return;
    try {
      assertWriteRecoveryReadCurrent(state.result.response);
      acknowledgeWriteResponse(retained.current.error);
      retained.current = null;
      setState({ ...state, phase: 'saved' });
      void Promise.resolve(onRecorded()).catch(() => {});
    } catch { setState({ phase: 'unknown', message: pendingCopy }); }
  };
  let result = null;
  if (state.result && access.canRecover && state.lease.isCurrent()) {
    try {
      if (state.phase === 'original') assertWriteRecoveryReadCurrent(state.result.response);
      result = state.result.value;
    } catch { /* A superseded original cannot remain visible. */ }
  }
  return { ...state, result, submit, recover, acceptOriginal, retained: Boolean(retained.current),
    dismiss: () => { if (!operation.current && !retained.current) setState({ phase: 'idle' }); },
    busy: state.phase === 'saving' || state.phase === 'looking', isDispatching: () => operation.current?.mode === 'write',
    blocked: uncertainty.unavailable || uncertainty.entries.length > 0 };
}
