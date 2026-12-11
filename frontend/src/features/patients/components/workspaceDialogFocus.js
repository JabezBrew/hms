import { useCallback, useLayoutEffect, useRef } from 'react';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';

export const ownsModalContextDock = workspace => ['admissionMove', 'medicationCourses', 'configuredCharts', 'patientConsent'].includes(workspace);
const owner = () => {
  const principal = currentNetworkPrincipal();
  // Focus grants no read/write authority. A same-actor credential refresh must
  // not lose the opener solely because its token/factor observation rotated.
  return ['id', 'facility_code', 'facility_id', 'active_profile', 'session_version', 'permission_version'].map(key => principal?.[key]);
};
function visible(element) {
  if (!(element instanceof HTMLElement) || element.ownerDocument !== document || !element.isConnected
    || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let node = element; node instanceof HTMLElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
  }
  return true;
}
export function canFocusWorkspaceTarget(element, { programmatic = false } = {}) {
  if (!visible(element) || element.matches(':disabled, [aria-disabled="true"]')
    || element.closest('[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"]')
    || (!programmatic && element.tabIndex < 0)) return false;
  // Never return to background content under another visible dialog, even if a
  // different implementation has not yet applied aria-hidden/native inert.
  return ![...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
    .some(dialog => visible(dialog) && !dialog.contains(element));
}
export function focusWorkspaceTarget(element, options) {
  if (!canFocusWorkspaceTarget(element, options)) return false;
  element.focus(); return document.activeElement === element;
}
export function captureWorkspaceReturnFocus(isCurrent = () => true) {
  const origin = owner(), target = document.activeElement, menu = target instanceof HTMLElement ? target.closest('[role="menu"]') : null;
  // Capture an overflow menu's real trigger before selecting its item removes
  // the menu. References remain private RAM; no selector contains patient data.
  const triggers = menu?.id ? [...document.querySelectorAll('[aria-controls]')]
    .filter(element => element.getAttribute('aria-controls').split(/\s+/).includes(menu.id)) : [];
  const targets = [target, ...triggers];
  return () => {
    const current = owner();
    if (!isCurrent() || origin.some((value, index) => !Object.is(value, current[index]))) return false;
    return targets.some(element => focusWorkspaceTarget(element));
  };
}
export function useWorkspaceDialogFocus(returnFocus, open = true, openCycle = null) {
  const contentRef = useRef(null), leases = useRef(new WeakMap());
  const lifetime = useRef({ open: false, openCycle: null, lease: null });
  const ref = useCallback(element => {
    contentRef.current = element;
    if (element && lifetime.current.lease && !leases.current.has(element)) leases.current.set(element, lifetime.current.lease);
  }, []);
  useLayoutEffect(() => {
    const current = lifetime.current;
    // Presence can retain the SAME Content node throughout exit -> reopen.
    // Renew only for a real new opening, not a new callback/proof in that cycle.
    if (open && (!current.open || (openCycle !== null && openCycle !== current.openCycle))) {
      current.lease = { restore: typeof returnFocus === 'function' ? returnFocus : captureWorkspaceReturnFocus() };
      current.openCycle = openCycle;
      if (contentRef.current) leases.current.set(contentRef.current, current.lease);
    }
    current.open = open;
  }, [open, openCycle, returnFocus]);
  const onCloseAutoFocus = useCallback(event => {
    event.preventDefault();
    const element = event.currentTarget;
    // An effect replay/retainer transition is not a completed Content removal.
    if (element.isConnected) return;
    const lease = leases.current.get(element); leases.current.delete(element);
    lease?.restore();
  }, []);
  return { ref, contentRef, onCloseAutoFocus };
}
