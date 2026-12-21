import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import Copy from 'lucide-react/dist/esm/icons/copy.js';
import HistoryIcon from 'lucide-react/dist/esm/icons/history.js';
import Pencil from 'lucide-react/dist/esm/icons/pencil.js';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { noteWorkspaceApi } from '../api/workspace';
import { useProtectedNote } from '../hooks/useProtectedNote';
import { NoteEvidence } from './NoteEvidence';

const History = lazy(() => import('./NoteHistory').then(module => ({ default: module.NoteHistory })));

export function NoteAction({ icon: Icon, secondary = false, children, ...props }) {
  return (
    <Button type="button" variant="ghost" size="sm"
      className={cn('h-7 gap-1.5 has-[>svg]:px-1.5 pointer-coarse:min-h-10',
        secondary ? 'text-muted-foreground' : 'text-primary')}
      {...props}>
      <Icon aria-hidden="true" className="size-3.5" />
      {children}
    </Button>
  );
}

export function NoteHistoryAction({ version, onClick }) {
  if (!Number.isSafeInteger(version) || version < 2) return null;
  return <NoteAction icon={HistoryIcon} secondary onClick={onClick}>
    Edited · View history ({version})
  </NoteAction>;
}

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
    <NoteAction icon={Copy} secondary disabled={status === 'loading'} onClick={copy}>
      {status === 'loading' ? 'Checking note…' : 'Copy note'}
    </NoteAction>
    {status === 'changed' && <p role="alert" className="text-sm">This note changed. Open it to review the latest version before copying.</p>}
    {status === 'unavailable' && <p role="alert" className="text-sm">Unable to confirm this note. Try again.</p>}
  </>;
}

export function ProtectedNote({ id, minimumVersion, reader, focused, history, initialVersion, onShowHistory }) {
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
    return <div className="chronicle-reader-history space-y-3">
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
        <span className="font-medium text-foreground">{note.title}</span> · {note.version} {note.version === 1 ? 'version' : 'versions'}
      </p>
      <Suspense fallback={<p role="status">Loading recorded versions…</p>}>
        <History {...{ id, scope, patientId, onDenied, initialVersion }} currentVersion={note.version} autoSelect />
      </Suspense>
    </div>;
  }
  return <div className="space-y-2">
    <header className={focused ? 'mb-4 space-y-1' : undefined}>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        <h3 className={cn('mr-auto min-w-0 font-semibold leading-snug [overflow-wrap:anywhere]', focused && 'font-heading text-lg')}>{note.title}</h3>
        <NoteHistoryAction version={note.version} onClick={event => onShowHistory(event.currentTarget, note.version)} />
        {onCopyNote && <NoteAction icon={Copy} onClick={() => onCopyNote(note)}>Copy note</NoteAction>}
        {onEditNote && note.can_amend && <NoteAction icon={Pencil} onClick={() => onEditNote(note)}>Amend</NoteAction>}
      </div>
      {focused && <p className="flex flex-wrap items-baseline gap-x-3 text-sm [overflow-wrap:anywhere]">
        <span className="font-medium">{note.author_display_name || 'Author not recorded'}</span>
        <time dateTime={note.created_at} className="font-mono text-xs text-muted-foreground">{new Date(note.created_at).toLocaleString(undefined, { hour12: false })}</time>
      </p>}
    </header>
    <NoteEvidence note={note} compact />
  </div>;
}
