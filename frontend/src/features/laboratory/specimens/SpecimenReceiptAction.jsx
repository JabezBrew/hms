import { LabPatientContext } from '@/features/laboratory/components/LabPatientContext';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuth } from '@/lib/auth';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { userHasCapability } from '@/shared/lib/access';
import { laboratoryApi } from '../api';
import { useLabOrder, useReceiveLabSpecimen } from '../hooks';
import { observationAdmitted, readObservation, useObservationScope } from '../ordered-definition/readScope';
import { ResultEntrySpecimenSelect } from './ResultEntrySpecimenSelect';
import { orderReadyForResultEntry, resultEntrySpecimens } from './resultEntrySpecimens';

function collectedSpecimens(order, current) {
  if (!current || current.id !== order.id || current.patient_id !== order.patient_id || !orderReadyForResultEntry(current)) return [];
  return resultEntrySpecimens(current).filter(specimen => specimen.status === 'collected');
}

export function SpecimenReceiptAction({ order }) {
  const [open, setOpen] = useState(false);
  const locked = useRef(false);
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  if (!userHasCapability(user, 'laboratory.order.manage') || network?.networkConfirmed !== true
    || network.isReadOnly !== false || (!open && !collectedSpecimens(order, order).length)) return null;

  return (
    <Dialog open={open} onOpenChange={next => { if (!locked.current) setOpen(next); }}>
      <DialogTrigger asChild><Button type="button" variant="outline" size="sm">Receive specimen</Button></DialogTrigger>
      {open && <SpecimenReceiptDialog order={order} locked={locked} onClose={() => setOpen(false)} />}
    </Dialog>
  );
}

function SpecimenReceiptDialog({ order, onClose, locked }) {
  const exact = useLabOrder(order.id);
  const scope = useObservationScope(true, ['laboratory-specimen-receipt', order.id]);
  const capture = useScopedNotifications('laboratory-specimen-receipt');
  const receipt = useReceiveLabSpecimen();
  const controller = useRef(null);
  const [selectedId, setSelectedId] = useState(null);
  const [phase, setPhase] = useState('review');
  const currentOrder = observationAdmitted(exact.data) && !exact.isFetching && !exact.error ? exact.data : null;
  const candidates = collectedSpecimens(order, currentOrder);
  const candidate = candidates.find(specimen => specimen.id === selectedId)
    ?? (selectedId === null && candidates.length === 1 ? candidates[0] : null);
  const busy = phase === 'checking' || phase === 'receiving';
  useEffect(() => () => { controller.current?.abort(); }, []);

  async function receive() {
    if (!candidate || phase !== 'review' || locked.current) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    const check = new AbortController();
    controller.current = check;
    locked.current = true;
    setPhase('checking');
    let dispatched = false;
    try {
      const current = await readObservation(scope, signal => laboratoryApi.getLabOrder(order.id, { signal }), check.signal);
      if (!lease.isCurrent() || check.signal.aborted) return;
      const eligible = collectedSpecimens(order, current);
      const selected = eligible.find(specimen => specimen.id === candidate.id);
      if (!selected || (selectedId === null && eligible.length !== 1)) {
        setPhase('changed');
        return;
      }
      dispatched = true;
      setPhase('receiving');
      await receipt.mutateAsync({ id: selected.id, expectedSpecimen: selected });
      if (!lease.isCurrent() || check.signal.aborted) return;
      lease.success('Specimen received');
      onClose();
    } catch {
      if (lease.isCurrent() && !check.signal.aborted) setPhase(dispatched ? 'unconfirmed' : 'changed');
    } finally {
      locked.current = false;
    }
  }

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Receive specimen</DialogTitle>
        <DialogDescription>Confirm the specimen received in the laboratory.</DialogDescription>
      </DialogHeader>
      {candidates.length > 0 && <>
        <p className="font-mono text-sm">MRN {currentOrder.patient_code || 'Unavailable'}</p>
        <LabPatientContext order={currentOrder} showName />
      </>}
      {candidates.length > 0 && <ResultEntrySpecimenSelect specimens={candidates} specimen={candidate}
        showSelect={candidates.length > 1 || !candidate} onSelect={setSelectedId} disabled={phase !== 'review'} />}
      {phase === 'review' && !candidates.length && <p role="status" className="text-sm text-muted-foreground">
        {exact.isFetching ? 'Loading the current order…' : currentOrder ? 'No collected specimen is available to receive.' : 'The current order could not be confirmed.'}
      </p>}
      {phase === 'changed' && <p role="alert" className="text-sm">The current specimen could not be confirmed. Reopen receipt to review the order.</p>}
      {phase === 'unconfirmed' && <p role="alert" className="text-sm">Receipt could not be confirmed. Reopen the order to check the saved specimen status.</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Close</Button>
        <Button type="button" onClick={receive} disabled={!candidate || phase !== 'review'}>
          {phase === 'checking' ? 'Checking specimen…' : phase === 'receiving' ? 'Receiving specimen…' : 'Receive specimen'}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
