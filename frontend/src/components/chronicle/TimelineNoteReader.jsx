import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { NoteReaderContext } from '@/features/clinical-notes/NoteReaderContext';
import { useNoteAccess } from '@/features/clinical-notes/hooks/useNoteAccess';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import NoteWindows from './NoteWindows';

function readingPosition(trigger) {
  let scroll = trigger.parentElement;
  while (scroll && !['auto', 'scroll'].includes(getComputedStyle(scroll).overflowY)) {
    scroll = scroll.parentElement;
  }
  scroll ||= document.scrollingElement || document.documentElement;
  return { trigger, scroll, top: scroll.scrollTop, anchor: trigger.getBoundingClientRect().top };
}

function Reader({ children, patient, access, onCopyNote, onEditNote, onAccessDenied }) {
  const [windows, setWindows] = useState([]);
  const [denied, setDenied] = useState(false);
  const revoked = useRef(false);
  const position = useRef(null);
  const open = (trigger, target) => {
    const origin = readingPosition(trigger);
    setWindows(current => {
      const match = current.find(item => item.target.id === target.id);
      if (!match) {
        const number = (current.at(-1)?.number ?? 0) + 1;
        return [...current, { target, origin, number, minimized: false }];
      }
      return current.map(item => item === match ? { ...item, target, origin, minimized: false } : item);
    });
  };
  const toggle = id => setWindows(current => current.map(item =>
    item.target.id === id ? { ...item, minimized: !item.minimized } : item));
  const close = item => {
    position.current = item.origin;
    setWindows(current => current.filter(other => other.target.id !== item.target.id));
  };
  const onDenied = () => {
    if (revoked.current) return;
    revoked.current = true;
    position.current = null;
    setDenied(true);
    setWindows([]);
    (onAccessDenied || patient.onNoteAccessDenied)?.();
  };
  useLayoutEffect(() => {
    if (!position.current) return;
    const { trigger, scroll, top, anchor } = position.current;
    position.current = null;
    if (!trigger.isConnected) return;
    if (!windows.length) {
      scroll.scrollTop = top;
      // Opening a draft can wrap the underlying timeline to a new width.
      scroll.scrollTop += trigger.getBoundingClientRect().top - anchor;
    }
    trigger.focus({ preventScroll: true });
  }, [windows]);

  const canWrite = access.canWrite && !denied;
  const openEncounter = patient.encounterId && ['in_progress', 'in-progress'].includes(patient.encounterStatus);
  const reader = {
    patientId: patient.id, scope: access.scope, canRead: access.canRead && !denied,
    onCopyNote: canWrite && openEncounter ? onCopyNote : undefined,
    onEditNote: canWrite ? onEditNote : undefined,
    onDenied, open, focusedIds: new Set(windows.map(item => item.target.id)),
  };
  return <NoteReaderContext.Provider value={reader}>
    {denied && <p role="alert" className="mb-3 text-sm">Note access denied. Refresh the chart to check access.</p>}
    <div>{children}</div>
    {reader.canRead && windows.length > 0 && <NoteWindows {...{ windows, reader, close, toggle }} />}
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
