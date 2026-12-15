import { useLayoutEffect, useState } from 'react';

export function useNoteDraft(initial = null, retained = null) {
  const [source, setSource] = useState(retained?.source ?? null);
  const [form, setForm] = useState(() => retained?.form ?? initial ?? { title: '', note_type: 'doctor_note', body: '' });
  const [revision, setRevision] = useState(retained?.revision ?? null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [reason, setReason] = useState(retained?.reason ?? '');
  // A different draft or a restored patient always requires a fresh review.
  const [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(null);
  const start = (current, copy = false) => {
    setSource(copy ? null : current);
    setForm({ title: current.title, note_type: current.note_type, body: current.body });
    setRevision(current.template_revision);
    setReason('');
    setReview(null);
    setConfirmed(false);
    setError(null);
  };
  return { source, form, setForm, revision, setRevision, templatesOpen, setTemplatesOpen, reason, setReason, review, setReview, confirmed, setConfirmed, error, setError, start };
}

export function useRetainNoteDraft(slot, draft, controller, blockStaging) {
  const { source, form, revision, reason } = draft;
  const { session, context, id, retained } = slot ?? {};
  // A protected read started before review or ordering may finish during it.
  useLayoutEffect(() => {
    if (blockStaging) return session?.blockStaging(context);
  }, [session, context, blockStaging]);
  const copiedFrom = retained?.copiedFrom;
  const recovery = controller.unknown || controller.pending ? controller.frozen : null;
  const keep = !controller.saved && Boolean(form.title || form.body || revision || source || recovery || copiedFrom);
  useLayoutEffect(() => {
    // Keep the exact frozen command, including its original recovery metadata,
    // in RAM. Switching patients cannot turn an unknown result into a new save.
    session?.retain(context, id, keep ? { form, revision, reason, source, copiedFrom, recovery } : null);
  }, [session, context, id, keep, form, revision, reason, source, copiedFrom, recovery]);
  return keep;
}
