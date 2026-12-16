import { createContext, useCallback, useContext, useLayoutEffect, useSyncExternalStore } from 'react';

// One store belongs to the authenticated, network-authorized React tree. Only
// revocation notifications cross components outside that tree. Nothing is
// serialized to route state, the query cache or browser storage.
export const NoteDraftSession = createContext(null);
const revocations = new Set();

export function clearPatientNoteDrafts(patientId) {
  if (patientId) Array.from(revocations).forEach(clear => clear(patientId));
}

export function useNoteDraftRevocation(clear) {
  useLayoutEffect(() => {
    revocations.add(clear);
    return () => revocations.delete(clear);
  }, [clear]);
}

export function draftDestination({ patientId, encounterId, admissionId, wardId }) {
  return JSON.stringify([patientId, encounterId ?? null, admissionId ?? null, wardId ?? null]);
}

function wardRow({ patientId, admissionId, wardId }) {
  return JSON.stringify([patientId, admissionId ?? null, wardId ?? null]);
}

export function createNoteDraftSession() {
  const groups = new Map();
  const patientsWithDrafts = new Set();
  const subscribers = new Set();
  const locked = new Set();
  let counts = new Map();

  // Keystrokes update only the selected local draft. Ward rows subscribe to
  // counts and never receive the clinical content.
  function publish() {
    counts = new Map();
    patientsWithDrafts.clear();
    for (const group of groups.values()) {
      patientsWithDrafts.add(group.patientId);
      const key = wardRow(group);
      counts.set(key, (counts.get(key) || 0) + group.items.size);
    }
    subscribers.forEach(notify => notify());
  }
  function remove(key, id) {
    const group = groups.get(key);
    if (!group?.items.delete(id)) return;
    if (!group.items.size) groups.delete(key);
    else if (group.selected === id) group.selected = group.items.keys().next().value;
    publish();
  }
  function retain(context, id, snapshot) {
    const key = draftDestination(context);
    if (!snapshot) return remove(key, id);
    let group = groups.get(key);
    if (!group) {
      group = { ...context, items: new Map(), serial: 0 };
      groups.set(key, group);
    }
    const previous = group.items.get(id);
    group.items.set(id, { ...snapshot, number: previous?.number ?? ++group.serial });
    if (!previous) {
      group.selected = id;
      publish();
    }
  }
  function forget(predicate) {
    let changed = false;
    for (const [key, group] of groups) {
      if (predicate(group)) { groups.delete(key); changed = true; }
    }
    if (changed) publish();
  }
  return {
    retain, remove, forget,
    blockStaging(context) {
      const key = draftDestination(context);
      locked.add(key);
      return () => locked.delete(key);
    },
    canStage: context => !locked.has(draftDestination(context)),
    read: key => groups.get(key),
    hasPatientDraft: patientId => patientsWithDrafts.has(patientId),
    clearPatient: patientId => forget(group => group.patientId === patientId),
    counts: () => counts,
    subscribe: notify => { subscribers.add(notify); return () => subscribers.delete(notify); },
    select(key, id) {
      const group = groups.get(key);
      if (group?.items.has(id)) group.selected = id;
    },
  };
}

const emptyCounts = new Map();
const emptySnapshot = () => emptyCounts;
const noopSubscribe = () => () => {};

export function useWardDraftCounts(wardId) {
  const session = useContext(NoteDraftSession);
  const counts = useSyncExternalStore(session?.subscribe || noopSubscribe, session?.counts || emptySnapshot, emptySnapshot);
  return row => counts.get(wardRow({ patientId: row.patient_id, admissionId: row.admission_id, wardId })) || 0;
}

// The reader supplies a freshly validated detail. Only the opaque draft ID is
// passed back to workspace routing. An amendment retains its version evidence;
// a copy carries only attribution and independently editable values.
export function useStageNoteDraft() {
  const session = useContext(NoteDraftSession);
  return useCallback(({ source, intent, patientId, encounterId, admissionId, wardId }) => {
    if (!session || !patientId || source?.patient_id !== patientId || !source.id
      || typeof source.body !== 'string' || !['amend', 'copy'].includes(intent)
      || (intent === 'amend' && source.can_amend !== true)) return null;
    const context = { patientId, encounterId, admissionId, wardId };
    if (!session.canStage(context)) return null;
    const id = crypto.randomUUID();
    session.retain(context, id, {
      form: { title: source.title, note_type: source.note_type, body: source.body },
      revision: source.template_revision,
      source: intent === 'amend' ? source : null,
      copiedFrom: intent === 'copy' ? { author: source.author_display_name, created: source.created_at } : null,
    });
    return id;
  }, [session]);
}
