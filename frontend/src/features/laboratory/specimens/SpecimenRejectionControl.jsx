import { useRef, useState } from 'react';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { observationErrorCode } from '../ordered-definition/model';
import { observationAdmitted } from '../ordered-definition/readScope';
import { rejectLaboratorySpecimen } from './rejectionApi';

const reasonId = specimenId => `specimen-rejection-reason-${specimenId}`;
const definitiveErrors = new Set([
  'specimen_rejection_reason_invalid', 'specimen_rejection_conflict',
  'specimen_rejection_busy', 'specimen_not_found', 'permission_denied',
  'patient_access_denied', 'laboratory_authority_required',
]);

export function SpecimenRejectionControl({ specimen, order, onResolved }) {
  const capture = useScopedNotifications(['specimen-rejection', specimen.id, order.id]);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [phase, setPhase] = useState('review');
  const latest = useRef(false);
  const text = reason.trim();
  const canSubmit = text.length > 0 && [...text].length <= 1000 && !/\p{Cc}/u.test(text);
  const writing = phase === 'writing';

  function handleOpen(next) {
    if (latest.current || (next && !observationAdmitted(order))) return;
    setOpen(next);
    setReason('');
    setPhase('review');
  }

  async function submit(event) {
    event.preventDefault();
    if (latest.current || !open || !canSubmit || phase === 'refused'
      || !observationAdmitted(order) || specimen.status !== 'collected'
      || specimen.order_id !== order.id || specimen.patient_id !== order.patient_id) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    latest.current = true;
    setPhase('writing');
    try {
      await rejectLaboratorySpecimen(specimen, text);
      if (!lease.isCurrent() || !observationAdmitted(order)) return;
      setOpen(false);
      setReason('');
      setPhase('review');
      lease.success('Specimen rejected');
      onResolved();
    } catch (error) {
      if (!lease.isCurrent() || !observationAdmitted(order)) return;
      const definitive = definitiveErrors.has(observationErrorCode(error))
        || [400, 401, 403, 404, 422].includes(error?.status);
      setPhase(definitive ? 'refused' : 'unknown');
    } finally {
      if (lease.isCurrent()) latest.current = false;
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm">Reject specimen</Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="z-[201]" onEscapeKeyDown={event => { if (writing) event.preventDefault(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Reject specimen?</AlertDialogTitle>
          <AlertDialogDescription>
            Existing results remain on record. New results cannot be entered for this specimen.
          </AlertDialogDescription>
          <p className="text-sm [overflow-wrap:anywhere]">
            {order.patient_mrn && <span>MRN: {order.patient_mrn} · </span>}
            {specimen.specimen_type} specimen
            {specimen.collected_at && <span> · Collected {new Date(specimen.collected_at).toLocaleString()}</span>}
          </p>
        </AlertDialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <div className="grid gap-2">
            <Label htmlFor={reasonId(specimen.id)}>Reason</Label>
            <Textarea id={reasonId(specimen.id)} value={reason} rows={3}
              onChange={event => setReason(event.target.value)} required maxLength={1000}
              disabled={phase !== 'review'} />
          </div>
          {phase === 'refused' && <p role="alert" className="text-sm text-destructive">Rejection was refused. Refresh the order.</p>}
          {phase === 'unknown' && <p role="alert" className="text-sm text-destructive">The outcome is unconfirmed. Retry this same rejection or review the saved specimen.</p>}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={writing} onClick={() => { if (phase !== 'review') onResolved(); }}>
              {phase === 'refused' || phase === 'unknown' ? 'Close' : 'Cancel'}
            </AlertDialogCancel>
            {phase !== 'refused' && <Button type="submit" variant="destructive" disabled={writing || !canSubmit}>
              {writing ? 'Rejecting specimen' : phase === 'unknown' ? 'Retry rejection' : 'Reject specimen'}
            </Button>}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
