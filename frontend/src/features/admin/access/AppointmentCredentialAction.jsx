import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { freshAppointmentProof, sameAppointmentAuthority } from './authorityAppointment';

export function AppointmentCredentialAction({ user, disabled, reauthenticate, refresh, label = 'Confirm appointment credentials' }) {
  const id = useId();
  const pending = useRef(null);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);

  const changeOpen = next => {
    if (pending.current) return;
    setPassword('');
    setError('');
    setOpen(next);
  };

  const confirm = async event => {
    event.preventDefault();
    if (disabled || pending.current || !password) return;
    const operation = new AbortController();
    const { signal } = operation;
    pending.current = operation;
    const origin = getV2ClientScopeKey();
    setBusy(true);
    setError('');
    try {
      const authenticated = await reauthenticate(user.email, password, user.facilityCode, { signal });
      if (signal.aborted) return;
      if (!sameAppointmentAuthority(user, authenticated) || !freshAppointmentProof(authenticated)) {
        throw new Error('Current appointment credentials could not be confirmed.');
      }
      setOpen(false);
      if (getV2ClientScopeKey() === origin) void refresh();
    } catch (failure) {
      if (!signal.aborted) setError(failure.message || 'Current appointment credentials could not be confirmed.');
    } finally {
      pending.current = null;
      if (!signal.aborted) { setPassword(''); setBusy(false); }
    }
  };

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><Button type="button" disabled={disabled}>{label}</Button></DialogTrigger>
    {open && <DialogContent
      onEscapeKeyDown={event => { if (pending.current) event.preventDefault(); }}
      onInteractOutside={event => { if (pending.current) event.preventDefault(); }}>
      <DialogHeader>
        <DialogTitle>{label}</DialogTitle>
        <DialogDescription>Confirm your password before assigning a permission or appointing a staff member.</DialogDescription>
      </DialogHeader>
      <form onSubmit={confirm} className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor={id}>Current password</Label>
          <Input id={id} type="password" autoComplete="current-password" value={password}
            onChange={event => setPassword(event.target.value)} required disabled={busy} />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>Cancel</Button>
          <Button type="submit" disabled={disabled || busy}>{busy ? 'Confirming…' : 'Confirm credentials'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>}
  </Dialog>;
}
