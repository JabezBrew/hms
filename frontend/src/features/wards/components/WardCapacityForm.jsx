import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuth } from '@/lib/auth';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { useCatalogRequestScope } from '@/shared/hooks/useStaticCatalogQuery';
import { canManageWardBeds, canViewWards } from '@/shared/lib/features';
import { CapacityUnconfirmedError, saveCapacity } from '../api/capacity';
import { wardKeys } from '../hooks/useWardQueries';

function CapacityForm({ initialWard, user }) {
  const [ward, setWard] = useState(initialWard);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [lastBed, setLastBed] = useState(null);
  const id = useId();
  const pending = useRef(null);
  const client = useQueryClient();
  const network = useReadOnlyMode();
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot);
  const writable = network.networkConfirmed && network.canWrite();
  const blocked = busy || !writable || barrier.unavailable || barrier.entries.length > 0 || error instanceof CapacityUnconfirmedError;
  useEffect(() => () => pending.current?.abort(), []);

  const submit = async event => {
    event.preventDefault();
    if (blocked || pending.current || !canManageWardBeds(user)) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveCapacity({ ward, code: values.get('code').trim(), name: values.get('name')?.trim() }, controller.signal);
      if (controller.signal.aborted) return;
      form.reset();
      if (ward) setLastBed(saved.bed_code);
      else setWard(saved);
      for (const queryKey of [wardKeys.lists(), wardKeys.search(), wardKeys.beds(), wardKeys.detail(ward?.id || saved.id)]) {
        void client.invalidateQueries({ queryKey });
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const returnTo = canViewWards(user) ? ward ? '/wards/' + ward.id : '/wards' : '/';
  return <form onSubmit={submit} className={initialWard ? 'mb-4 grid gap-2' : 'mb-4 grid gap-3 rounded-lg border bg-card p-3 sm:p-4'}>
    {ward && !initialWard && <p role="status" className="font-medium">{ward.name} created. Add beds to make them available for admission.</p>}
    <div className="flex flex-wrap items-end gap-3">
      {!ward && <div className="grid min-w-0 flex-1 basis-60 gap-2">
        <Label htmlFor={id + '-name'}>Ward name</Label>
        <Input id={id + '-name'} name="name" required maxLength={160} disabled={busy} />
      </div>}
      <div className={initialWard ? 'flex min-w-0 grow basis-44 items-center gap-2 sm:max-w-sm' : 'grid min-w-0 grow basis-44 gap-2'}>
        <Label htmlFor={id} className="shrink-0">{ward ? 'Bed code' : 'Ward code'}</Label>
        <Input key={ward?.id} id={id} name="code" required maxLength={64} disabled={busy} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={blocked} type="submit">{busy ? 'Saving…' : ward ? 'Add bed' : 'Create ward'}</Button>
        {!initialWard && !busy && <Button asChild variant="outline"><Link to={returnTo}>{ward ? 'Done' : 'Cancel'}</Link></Button>}
      </div>
    </div>
    {lastBed && <p role="status" className="text-sm">Bed {lastBed} added to {ward.name}.</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
    {!writable && <p role="status" className="text-sm">{network.readonlyMessage}</p>}
    {!error && (barrier.unavailable || barrier.entries.length > 0) && <p role="status">Review the previous change before continuing.</p>}
  </form>;
}

export function WardBedForm({ ward = null }) {
  const { user, sessionReady } = useAuth();
  const scope = useCatalogRequestScope();
  if (!scope || sessionReady === false || !canManageWardBeds(user)) return null;
  return <CapacityForm key={scope + (ward?.id || '')} initialWard={ward} user={user} />;
}
