import { useId, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { careAreasApi } from '@/features/care-areas/api';
import { buildMyWorkScope, careAreaKeys } from '@/features/care-areas/hooks/useCareAreaQueries';
import { clinicWalkInApi } from '@/features/clinics/api';
import { visitKeys } from '@/hooks/useVisitQueries';
import { useAuth } from '@/lib/auth';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { keyWith } from '@/shared/lib/queryKeys';
import { patientKeys } from '../patientKeys';

// Rust intake accepts an explicit active clinic and reuses any current visit
// for the same patient and clinic. Legacy department pool flags aren't part of this API.
export default function PatientArrivalDialog({ patientId, name, mrn, scope, onClose, onArrival }) {
  const clinicControl = useId();
  const [clinicId, setClinicId] = useState('');
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const submitting = useRef(false);
  const { user, facilityCode } = useAuth();
  const capture = useScopedNotifications(scope);
  const client = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: keyWith('clinics', 'walk-in', scope),
    queryFn: ({ pageParam, signal }) => clinicWalkInApi.activeClinicPage({ cursor: pageParam, signal }),
    initialPageParam: undefined,
    getNextPageParam: page => page.next,
    retry: false,
    gcTime: 0,
  });
  const clinics = query.data?.pages.flatMap(page => page.clinics) ?? [];
  const ready = query.isSuccess && !query.isFetching && clinics.some(clinic => clinic.id === clinicId);

  async function checkIn() {
    const lease = capture();
    if (!ready || !lease.isCurrent() || submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      const result = await careAreasApi.startOutpatientIntake({
        patient_id: patientId, clinic_id: clinicId, appointment_id: null,
        idempotency_key: globalThis.crypto.randomUUID(),
      });
      if (!lease.isCurrent()) {
        setUnconfirmed(true);
        return;
      }
      const visit = result?.visit;
      if (result?.patient_id !== patientId || !visit?.id || visit.patient_id !== patientId || visit.clinic_id !== clinicId) {
        setUnconfirmed(true);
        return;
      }
      void client.invalidateQueries({ queryKey: visitKeys.waitingRoom(clinicId) });
      void client.invalidateQueries({ queryKey: patientKeys.currentContexts(patientId) });
      void client.invalidateQueries({ queryKey: careAreaKeys.myWork(buildMyWorkScope(user, facilityCode)) });
      onArrival(clinicId);
    } catch {
      setUnconfirmed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader className="min-w-0 gap-1 pr-6 text-left">
          <DialogTitle>Arrived now</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            <span className="font-medium text-foreground">{name}</span> · <span className="font-mono">{mrn}</span>
          </DialogDescription>
        </DialogHeader>
        {query.isError ? (
          <div role="alert">
            Unable to load clinics. <Button variant="outline" onClick={() => void query.refetch()}>Retry</Button>
          </div>
        ) : query.isPending ? (
          <p role="status">Loading clinics…</p>
        ) : (
          <>
            {clinics.length ? (
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={clinicControl} className="block text-sm font-medium">Clinic</label>
                <Select value={clinicId} onValueChange={setClinicId} disabled={pending || unconfirmed}>
                  <SelectTrigger id={clinicControl} className="w-full min-w-0">
                    <SelectValue placeholder="Select a clinic" />
                  </SelectTrigger>
                  <SelectContent className="max-w-(--radix-select-trigger-width)">
                    {clinics.map(clinic => (
                      <SelectItem key={clinic.id} value={clinic.id}>{clinic.name} · {clinic.code}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : <p role="status">{query.hasNextPage ? 'No active clinics on this page.' : 'No active clinics available.'}</p>}
            {query.hasNextPage && !pending && !unconfirmed && (
              <Button variant="outline" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>Load more clinics</Button>
            )}
          </>
        )}
        {unconfirmed && <p role="alert" className="text-sm text-destructive">Check-in could not be confirmed. Check the clinic waiting room before trying again.</p>}
        <DialogFooter className="flex-row justify-end">
          <Button variant="outline" disabled={pending} onClick={onClose}>{unconfirmed ? 'Close' : 'Cancel'}</Button>
          <Button onClick={checkIn} disabled={!ready || pending || unconfirmed}>{pending ? 'Checking in…' : 'Check In'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
