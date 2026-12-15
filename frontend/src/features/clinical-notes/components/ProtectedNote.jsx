import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { noteWorkspaceApi } from '../api/workspace';
import { useProtectedNote } from '../hooks/useProtectedNote';
import { NoteEvidence } from './NoteEvidence';

const History = lazy(() => import('./NoteHistory').then(module => ({ default: module.NoteHistory })));

// A collapsed preview is never a valid draft source. Only read this exact note
// on demand, cancelling late responses on collapse, patient or authority change.
export function CopyFromPreview({ id, version, reader }) {
  const request = useRef(null);
  const [status, setStatus] = useState(null);
  useLayoutEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, [id, version, reader.scope, reader.patientId]);

  const copy = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus('loading');
    try {
      const detail = await noteWorkspaceApi.detail(id, reader.patientId, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (detail.version !== version) {
        setStatus('changed');
        return;
      }
      setStatus(null);
      reader.onCopyNote(detail);
    } catch (error) {
      if (controller.signal.aborted) return;
      if ([401, 403].includes(error.status)) reader.onDenied();
      else setStatus('unavailable');
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  return <>
    <Button type="button" size="sm" variant="link" className="px-1" disabled={status === 'loading'} onClick={copy}>
      {status === 'loading' ? 'Checking note…' : 'Copy note'}
    </Button>
    {status === 'changed' && <p role="alert" className="text-sm">This note changed. Open it to review the latest version before copying.</p>}
    {status === 'unavailable' && <p role="alert" className="text-sm">Unable to confirm this note. Try again.</p>}
  </>;
}

export function ProtectedNote({ id, minimumVersion, reader, focused, history, initialVersion }) {
  const { scope, patientId, onDenied, onCopyNote, onEditNote } = reader;
  const detail = useProtectedNote({ id, scope, patientId, onDenied });
  if (detail.isError) return <p role="alert" className="text-sm">
    Note unavailable. <Button type="button" size="sm" variant="link" onClick={() => detail.refetch()}>Retry</Button>
  </p>;
  if (detail.isFetching || !detail.isFetchedAfterMount || !detail.data) return <p role="status" className="text-sm">Loading note…</p>;
  const note = detail.data;
  if (Number.isSafeInteger(minimumVersion) && note.version < minimumVersion) {
    return <p role="alert" className="text-sm">
      This response predates the listed version. <Button type="button" size="sm" variant="link" onClick={() => detail.refetch()}>Reload note</Button>
    </p>;
  }
  if (history) {
    // Version reads bind to a note UUID. Confirm the patient first with detail.
    return <div className="space-y-2">
      <h3 className="font-medium [overflow-wrap:anywhere]">{note.title}</h3>
      <Suspense fallback={<p role="status">Loading recorded versions…</p>}>
        <History {...{ id, scope, patientId, onDenied, initialVersion }} autoSelect />
      </Suspense>
    </div>;
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-x-2">
      <h3 className="min-w-0 font-medium [overflow-wrap:anywhere]">{note.title}</h3>
      <span className="text-xs text-muted-foreground">Version {note.version}</span>
      {onCopyNote && <Button type="button" variant="link" size="sm" className="px-1" onClick={() => onCopyNote(note)}>Copy note</Button>}
      {onEditNote && note.can_amend && <Button type="button" size="sm" variant="link" className="px-1" onClick={() => onEditNote(note)}>Amend</Button>}
    </div>
    {focused && <p className="text-sm text-muted-foreground">{note.author_display_name || 'Author not recorded'} · <time dateTime={note.created_at} className="font-mono text-xs">{new Date(note.created_at).toLocaleString(undefined, { hour12: false })}</time></p>}
    <NoteEvidence note={note} compact />
  </div>;
}
