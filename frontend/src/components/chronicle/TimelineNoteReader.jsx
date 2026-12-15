import { useContext, useLayoutEffect, useRef, useState } from 'react';
import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import { Button } from '@/components/ui/button';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { NoteReaderContext } from '@/features/clinical-notes/NoteReaderContext';
import { useNoteAccess } from '@/features/clinical-notes/hooks/useNoteAccess';
import { ProtectedNote } from '@/features/clinical-notes/components/ProtectedNote';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

function readingPosition(trigger) {
  let scroll = trigger.parentElement;
  while (scroll && !['auto', 'scroll'].includes(getComputedStyle(scroll).overflowY)) {
    scroll = scroll.parentElement;
  }
  scroll ||= document.scrollingElement || document.documentElement;
  return { trigger, scroll, top: scroll.scrollTop, anchor: trigger.getBoundingClientRect().top };
}

function Reader({ children, patient, access, onCopyNote, onEditNote, onAccessDenied }) {
  const [focus, setFocus] = useState(null);
  const [denied, setDenied] = useState(false);
  const revoked = useRef(false);
  const position = useRef(null);
  const back = useRef(null);
  const panel = useRef(null);
  const open = (trigger, target) => {
    position.current = readingPosition(trigger);
    setFocus(target);
  };
  const close = () => setFocus(null);
  const onDenied = () => {
    if (revoked.current) return;
    revoked.current = true;
    setDenied(true);
    close();
    (onAccessDenied || patient.onNoteAccessDenied)?.();
  };
  useLayoutEffect(() => {
    if (focus) {
      back.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView?.({ block: 'start' });
      // The draft is a non-modal Radix dialog, which also listens for Escape.
      // Only claim it when the keyboard is inside the focused reader.
      const escape = event => {
        if (event.key !== 'Escape' || !panel.current?.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      };
      window.addEventListener('keydown', escape, true);
      return () => window.removeEventListener('keydown', escape, true);
    }
    if (position.current) {
      const { trigger, scroll, top, anchor } = position.current;
      position.current = null;
      scroll.scrollTop = top;
      if (trigger.isConnected) {
        // Opening a draft can wrap the underlying timeline to a new width.
        scroll.scrollTop += trigger.getBoundingClientRect().top - anchor;
        trigger.focus({ preventScroll: true });
      }
    }
  }, [focus]);

  const canWrite = access.canWrite && !denied;
  const openEncounter = !patient.encounterId || ['in_progress', 'in-progress'].includes(patient.encounterStatus);
  const reader = {
    patientId: patient.id, scope: access.scope, canRead: access.canRead && !denied,
    onCopyNote: canWrite && openEncounter ? onCopyNote : undefined,
    onEditNote: canWrite ? onEditNote : undefined,
    onDenied, open,
  };
  return <NoteReaderContext.Provider value={reader}>
    {denied && <p role="alert" className="mb-3 text-sm">Note access denied. Refresh the chart to check access.</p>}
    <div hidden={Boolean(focus)}>{children}</div>
    {focus && reader.canRead && (
      <section ref={panel} aria-label="Focused note" className="mx-auto max-w-3xl scroll-mt-28 space-y-3">
        <div className="sticky top-[var(--pane-top,3.5rem)] z-10 flex flex-wrap items-center gap-2 border-b bg-card py-1.5">
          <Button ref={back} type="button" variant="ghost" size="sm" onClick={close}>
            <ArrowLeft aria-hidden="true" />Back to record
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setFocus({ ...focus, history: !focus.history })}>
            {focus.history ? 'Current note' : 'Version history'}
          </Button>
        </div>
        <ProtectedNote {...focus} reader={reader} focused />
      </section>
    )}
  </NoteReaderContext.Provider>;
}

function AuthorizedReader({ patient, ...props }) {
  const access = useNoteAccess();
  const identity = JSON.stringify([access.scope, patient.id, patient.encounterId, patient.admissionId, patient.wardId, patient.encounterStatus]);
  return <Reader key={identity} {...props} patient={patient} access={access} />;
}

export default function TimelineNoteReader(props) {
  const patient = useContext(NotePatientContext);
  if (!isRustV2ApiMode() || !patient?.id) return props.children;
  return <AuthorizedReader {...props} patient={patient} />;
}
