import { useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { draftDestination, NoteDraftSession } from '../noteDraftSession';

// The caller is keyed by the authorized patient and writable clinical context.
// Each key change needs fresh confirmation and its own command controller.
export function useDraftSlots({ patient, encounterId, admissionId, wardId, noteDraftOverrides, noteChart, open }) {
  const session = useContext(NoteDraftSession);
  const patientId = patient.id;
  const context = useMemo(() => ({ patientId, encounterId, admissionId, wardId }), [patientId, encounterId, admissionId, wardId]);
  const key = draftDestination(context);
  useSyncExternalStore(session.subscribe, session.counts, session.counts);
  const group = session.read(key);
  const preferred = () => session.read(key)?.selected ?? crypto.randomUUID();
  const [id, setId] = useState(preferred);
  const consumed = useRef(null);
  const requestId = noteDraftOverrides?.requestId;
  const onShowDraft = noteChart?.onShowDraft;
  useLayoutEffect(() => {
    if (!open || !requestId || consumed.current === requestId || session.read(key)?.selected !== requestId) return;
    consumed.current = requestId;
    setId(requestId);
    onShowDraft?.();
  }, [session, open, key, requestId, onShowDraft]);
  useLayoutEffect(() => {
    if (admissionId && wardId) session.forget(item => item.patientId === patientId
      && item.admissionId === admissionId && item.wardId !== wardId);
  }, [session, patientId, admissionId, wardId]);
  const select = next => {
    session.select(key, next);
    setId(next);
  };
  const remove = () => {
    session.remove(key, id);
    setId(preferred());
  };
  return {
    session, context, id, retained: group?.items.get(id),
    drafts: group?.items, select, remove,
    newDraft: () => setId(crypto.randomUUID()),
  };
}
