import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { canFocusWorkspaceTarget } from '@/features/patients/components/workspaceDialogFocus';

// A click or a keyboard traversal has already moved focus onto the launcher.
// Remember the last draft field, including the exact section in a template.
function capturePosition(field) {
  const root = document.querySelector('[data-chronicle-draft]');
  const target = root?.contains(field) ? field : root?.querySelector('textarea, input');
  if (!target) return null;
  const { selectionStart, selectionEnd, selectionDirection } = target;
  const scroll = [];
  for (let node = target; node; node = node.parentElement) {
    if (root.contains(node) || node.scrollTop || node.scrollLeft) {
      scroll.push({ node, top: node.scrollTop, left: node.scrollLeft });
    }
  }
  return () => {
    const current = root.contains(target) ? target : root.querySelector('textarea') || root.querySelector('input');
    if (!canFocusWorkspaceTarget(current)) return;
    current.focus({ preventScroll: true });
    if (current === target && selectionStart != null) target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    for (const { node, top, left } of scroll) {
      if (!node.isConnected) continue;
      node.scrollTop = top;
      node.scrollLeft = left;
    }
  };
}

export function useChronicleNoteOrder({
  writing, patientId, encounterId, admissionId, wardId, clinicalPermissions, refreshData,
}) {
  const allowed = writing && Boolean(patientId)
    && clinicalPermissions?.can_view_full_clinical === true
    && clinicalPermissions?.can_add_note === true && clinicalPermissions?.can_order_labs === true;
  // PatientChroniclePage also remounts on patient or authorization changes.
  // A later return to an encounter must never revive its earlier order panel.
  const scope = useMemo(() => allowed ? { patientId, encounterId, admissionId, wardId } : null,
    [allowed, patientId, encounterId, admissionId, wardId]);
  const [opened, setOpened] = useState(null);
  const lastField = useRef(null);
  const resume = useRef(null);
  useLayoutEffect(() => {
    if (!scope) return;
    function remember({ target }) {
      if (!target.matches?.('[data-chronicle-draft] textarea, [data-chronicle-draft] input')) return;
      lastField.current = target;
      // A clinician may continue editing on the right before placing the order.
      if (resume.current) resume.current = capturePosition(target);
    }
    document.addEventListener('focusout', remember);
    return () => {
      document.removeEventListener('focusout', remember);
      lastField.current = null;
      resume.current = null;
    };
  }, [scope]);

  const openNoteOrder = useCallback(() => {
    if (!scope || opened === scope) return;
    resume.current = capturePosition(lastField.current);
    setOpened(scope);
  }, [opened, scope]);
  // Restore only after the draft becomes visible again on narrow screens.
  useLayoutEffect(() => {
    if (opened) return;
    resume.current?.();
    resume.current = null;
  }, [opened]);
  const noteOrder = useMemo(() => scope && opened === scope ? {
    onClose: () => setOpened(current => current === scope ? null : current),
    onOrderCreated: refreshData,
  } : null, [opened, refreshData, scope]);
  return { openNoteOrder, noteOrder };
}
