import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { dischargeKeys } from '@/features/discharge/hooks/useDischargeCaseQueries';
import { wardKeys } from '@/features/wards/hooks/useWardQueries';
import { v2Api } from '@/lib/api/v2/client';
import {
  acknowledgeWriteResponse,
  assertWriteRecoveryReadCurrent,
  markWriteResponseUncertain,
} from '@/lib/api/v2/writeUncertainty';
import { useCommandTransportLifetime } from '@/shared/hooks/useCommandTransportLifetime';

async function summaryRequestId(caseId, encounterId) {
  const scope = new TextEncoder().encode(`medical-discharge-summary:${caseId}:${encounterId}`);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', scope)).slice(0, 16);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function matchesSummary(receipt, caseId, requestId, actorId, note) {
  return receipt?.client_request_id === requestId
    && receipt.discharge_case_id === caseId
    && receipt.submitted_by_user_id === actorId
    && typeof receipt.replayed === 'boolean'
    && Number.isFinite(Date.parse(receipt.submitted_at))
    && (!note || (receipt.note_id === note.id
      && receipt.note_version === note.version
      && receipt.template_revision_id === note.template_revision.id));
}

export function MedicalSummarySubmission({ caseId, encounterId, actorId, note, canWrite, onBusy }) {
  const client = useQueryClient();
  const operation = useRef(null);
  const uncertainty = useRef(null);
  const [state, setState] = useState({ busy: false, submitted: false, uncertain: false, message: '' });
  const interrupted = useCommandTransportLifetime(operation, () => {
    onBusy(false);
    setState({ busy: false, submitted: false, uncertain: true, message: 'Check the saved submission.' });
  });
  useEffect(() => () => operation.current?.abort(), []);
  const ready = canWrite && actorId && note?.author_user_id === actorId && Boolean(note.template_revision);
  async function publish(recover) {
    if (!actorId || operation.current || (!recover && !ready)) return;
    const controller = new AbortController();
    operation.current = controller;
    setState((old) => ({ ...old, busy: true, message: '' }));
    onBusy(true);
    const path = { discharge_case_id: caseId };
    let response;
    try {
      const requestId = await summaryRequestId(caseId, encounterId);
      if (controller.signal.aborted) return;
      if (recover) {
        response = await v2Api.getMedicalDischargeSummaryReceipt({ ...path, request_id: requestId }, { signal: controller.signal });
        assertWriteRecoveryReadCurrent(response);
      } else {
        response = await v2Api.postMedicalDischargeSummary(path, {
          client_request_id: requestId,
          note_id: note.id,
          expected_version: note.version,
          expected_template_revision_id: note.template_revision.id,
        }, { signal: controller.signal });
      }
      if (!matchesSummary(response?.data, caseId, requestId, actorId, recover ? null : note)) throw new Error();
      acknowledgeWriteResponse(recover ? uncertainty.current : response);
      if (controller.signal.aborted) return;
      setState({ busy: false, submitted: true, uncertain: false, message: 'Medical discharge summary submitted.' });
      void client.invalidateQueries({ queryKey: dischargeKeys.all });
      void client.invalidateQueries({ queryKey: wardKeys.admissions() });
    } catch (error) {
      const known = error.status >= 400 && error.status < 500 && error.data?.error?.code !== 'medical_discharge_summary_unconfirmed';
      if (!recover && !known) {
        uncertainty.current = response || error;
        markWriteResponseUncertain(uncertainty.current);
      }
      if (controller.signal.aborted || interrupted(controller)) return;
      setState((old) => ({
        ...old,
        busy: false,
        uncertain: old.uncertain || (!recover && !known),
        message: recover && error.status === 404 ? 'No submission was found for this request.'
          : known ? error.message || 'Medical discharge summary submission is unavailable.'
            : 'Check the saved submission before retrying.',
      }));
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        onBusy(false);
      }
    }
  }
  return <section aria-label="Medical discharge summary submission" className="flex flex-col gap-3 rounded-xl border p-4">
    {state.message && <Alert role={state.submitted ? 'status' : 'alert'}><AlertDescription>{state.message}</AlertDescription></Alert>}
    {!state.submitted && <div className="flex flex-wrap gap-2">
      {ready && <Button type="button" disabled={state.busy} onClick={() => publish(false)}>{state.uncertain ? 'Retry exact submission' : 'Submit medical discharge summary'}</Button>}
      <Button type="button" variant="outline" disabled={state.busy} onClick={() => publish(true)}>Check saved submission</Button>
    </div>}
  </section>;
}
