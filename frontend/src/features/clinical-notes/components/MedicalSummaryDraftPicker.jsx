import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { listMedicalSummaryDrafts, readMedicalSummaryDraft } from '../api/medicalSummaryDrafts';
import { NoteEvidence } from './NoteEvidence';

export function MedicalSummaryDraftPicker({ patientId, encounterId, actorId, onReview, onClose }) {
  const labelId = useId();
  const operation = useRef(null);
  const capture = useScopedNotifications(hashQueryValue(patientId));
  const [state, setState] = useState({ page: null, note: null, busy: true, message: '' });
  const [confirmed, setConfirmed] = useState(false);

  const load = useCallback(async ({ source, cursor } = {}) => {
    operation.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const lease = capture();
    operation.current = controller;
    setConfirmed(false);
    setState((old) => ({ ...old, note: null, busy: true, message: '' }));
    try {
      if (!lease.isCurrent()) throw new Error();
      if (source) {
        const note = await readMedicalSummaryDraft({ patientId, encounterId, actorId, source, signal });
        if (signal.aborted) return;
        if (!lease.isCurrent()) throw new Error();
        setState((old) => ({ ...old, note, busy: false }));
      } else {
        const page = await listMedicalSummaryDrafts(patientId, encounterId, { cursor, signal });
        if (signal.aborted) return;
        if (!lease.isCurrent()) throw new Error();
        setState({ page, note: null, busy: false, message: '' });
      }
    } catch {
      if (!signal.aborted && (!lease.isCurrent() || !source)) {
        setState({ page: null, note: null, busy: false, message: 'Saved summaries could not be confirmed.' });
      } else if (!signal.aborted) {
        setState((old) => ({ ...old, note: null, busy: false, message: 'Could not confirm you authored the current version of this summary.' }));
      }
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }, [actorId, capture, encounterId, patientId]);

  useEffect(() => {
    void load();
    return () => operation.current?.abort();
  }, [load]);

  const { page, note, busy, message } = state;
  return <section className="flex flex-col gap-3 rounded-xl border p-4" aria-label="Saved medical discharge summaries">
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={onClose}>Return to new summary</Button>
      {message && <Button type="button" variant="outline" disabled={busy} onClick={() => load()}>Reload saved summaries</Button>}
    </div>
    {busy && <p role="status">Checking current summary evidence…</p>}
    {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
    {note ? <>
      <NoteEvidence note={note} title="Saved medical discharge summary" />
      <div className="flex items-start gap-2">
        <Checkbox id={labelId} checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} />
        <Label htmlFor={labelId}>I reviewed this patient and the complete saved summary.</Label>
      </div>
      <Button type="button" disabled={!confirmed} onClick={() => {
        if (capture().isCurrent()) onReview(note);
        else setState({ page: null, note: null, busy: false, message: 'Current clinical access could not be confirmed.' });
      }}>Use this reviewed version</Button>
    </> : page && !busy && <>
      {!page.rows.length && <p className="text-sm text-muted-foreground">This page has no saved summaries for the selected encounter.</p>}
      {page.rows.map((row) => <Button key={row.id} type="button" variant="outline" onClick={() => load({ source: row })}>
        Review version {row.version} · {new Date(row.updated_at).toLocaleString()}
      </Button>)}
      {page.cursor && <Button type="button" variant="outline" onClick={() => load({ cursor: page.cursor })}>Next saved notes</Button>}
    </>}
  </section>;
}
