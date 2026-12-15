import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { acknowledgeWriteResponse } from '@/lib/api/v2/writeUncertainty';
import { invalidatePatientTimelineQueries } from '@/hooks/useTimelineQueries';
import { noteWorkspaceApi } from '../api/workspace';
import { clearPatientNoteDrafts } from '../noteDraftSession';
import { noteKeys } from '../keys';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { useCommandTransportLifetime } from '@/shared/hooks/useCommandTransportLifetime';

export function useNoteCommand(scope, patientId, onSaved, recovery = null) {
  const client = useQueryClient(); const operation = useRef(null); const frozen = useRef(recovery);
  const { user } = useAuth();
  const capture = useScopedNotifications(patientId ? hashQueryValue(patientId) : null);
  const [state, setState] = useState(() => ({
    pending: false, unknown: Boolean(recovery), saved: null, refreshFailed: false,
    error: recovery ? 'This change may already be saved. Check the original saved result or retry the exact unchanged request.' : null,
  }));
  const interrupted = useCommandTransportLifetime(operation, () => setState((old) => old.saved ? { ...old, pending: false } : { ...old, pending: false, unknown: true, error: 'The sign-in proof changed while this request was pending. Its result is unconfirmed. Check the original result or explicitly retry the unchanged request.' }));
  useEffect(() => () => operation.current?.abort(), []);
  const run = async (input, recover = false) => {
    if (operation.current || state.saved) return;
    const original = frozen.current || input; if (!original) return;
    // The command is immutable after dispatch. Never persist clinical payloads.
    if (!frozen.current) frozen.current = { ...structuredClone(original), actorId: user?.id };
    const command = frozen.current; const controller = new AbortController(); const lease = capture(); operation.current = controller;
    setState((old) => ({ ...old, pending: true, error: null }));
    try {
      const saved = recover ? await noteWorkspaceApi.recover(command, { signal: controller.signal }) : await noteWorkspaceApi.write(command, { signal: controller.signal });
      if (controller.signal.aborted || !lease.isCurrent()) return;
      if (recover && command.uncertainty) acknowledgeWriteResponse(command.uncertainty);
      setState({ pending: false, unknown: false, saved, error: null, refreshFailed: false });
      operation.current = null;
      try { onSaved?.(saved); } catch { /* A callback cannot undo a confirmed saved receipt. */ }
      try { await Promise.all([client.invalidateQueries({ queryKey: command.kind.startsWith('template') ? noteKeys.templates(scope) : noteKeys.patient(scope, patientId) }), ...(patientId ? [invalidatePatientTimelineQueries(client, patientId)] : [])]); }
      catch { if (!controller.signal.aborted && lease.isCurrent()) setState(old => old.saved === saved ? { ...old, refreshFailed: true } : old); }
    } catch (error) {
      // Retain the opaque attempt handle on this exact request even if the
      // composer unmounted. Never publish late feedback to a different chart.
      if (error.name === 'ClinicalNoteUnconfirmedError' && frozen.current === command && !command.uncertainty) command.uncertainty = error;
      if (interrupted(controller) || controller.signal.aborted || !lease.isCurrent()) return;
      if (patientId && [401, 403].includes(error.status)) clearPatientNoteDrafts(patientId);
      const unknown = state.unknown || recover || error.name === 'ClinicalNoteUnconfirmedError';
      if (!unknown) frozen.current = null;
      setState((old) => ({ ...old, pending: false, unknown, error: unknown ? 'The change may already be saved. Check the original saved result or retry the exact unchanged request. A missing result does not authorize a new save.' : error.message || 'This change could not be saved.' }));
    } finally { if (operation.current === controller) operation.current = null; }
  };
  const reset = () => { if (operation.current || state.unknown) return; frozen.current = null; setState({ pending: false, unknown: false, saved: null, error: null, refreshFailed: false }); };
  // A confirmed receipt ends the write. Background timeline refresh must not
  // leave Close and draft switching disabled after the last state update.
  return { ...state, run, reset, frozen: frozen.current, busy: state.pending };
}
