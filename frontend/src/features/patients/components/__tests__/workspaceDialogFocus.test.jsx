// Focus contracts. Owner binding is the actual private owner registry;
// no network decision, clock, credential proof, clinical read or API is fabricated.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindNetworkAccessGuard, resetNetworkAccessGuardForTests } from '@/lib/api/v2/networkAccessGuard';
import { useChronicleWorkspaceRouting } from '@/features/patients/chronicle/useChronicleWorkspaceRouting';
import { canFocusWorkspaceTarget, captureWorkspaceReturnFocus } from '../workspaceDialogFocus';
const f = vi.hoisted(() => ({ sidebar: vi.fn() }));
vi.mock('@/components/ui/sidebar', () => ({ useSidebar: () => ({ open: true, setOpen: f.sidebar }) }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
let root;
beforeEach(() => { root = document.createElement('div'); document.body.append(root); resetNetworkAccessGuardForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; });
afterEach(async () => {
  cleanup();
  // Routing starts lazy workspace imports before opening the panel.
  await vi.dynamicImportSettled();
  root.remove();
  resetNetworkAccessGuardForTests();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});
function button() { const value = document.createElement('button'); value.textContent = 'Synthetic launcher'; root.append(value); value.focus(); return value; }
it('restores a connected current opener and uses its real overflow-menu trigger after the item is removed', () => {
  const trigger = button(); trigger.setAttribute('aria-controls', 'synthetic-action-menu');
  const menu = document.createElement('div'); menu.id = 'synthetic-action-menu'; menu.setAttribute('role', 'menu');
  const item = document.createElement('button'); menu.append(item); root.append(menu); item.focus();
  const restore = captureWorkspaceReturnFocus(); menu.remove(); expect(restore()).toBe(true); expect(trigger).toHaveFocus();
});
it.each(['removed', 'hidden', 'inert', 'aria-hidden', 'disabled', 'aria-disabled', 'display-none', 'visibility-hidden', 'closing-parent'])('does not restore an ineligible %s opener', kind => {
  const opener = button(), restore = captureWorkspaceReturnFocus();
  if (kind === 'removed') opener.remove();
  if (kind === 'hidden') root.hidden = true;
  if (kind === 'inert') root.setAttribute('inert', '');
  if (kind === 'aria-hidden') root.setAttribute('aria-hidden', 'true');
  if (kind === 'disabled') opener.disabled = true;
  if (kind === 'aria-disabled') opener.setAttribute('aria-disabled', 'true');
  if (kind === 'display-none') root.style.display = 'none';
  if (kind === 'visibility-hidden') root.style.visibility = 'hidden';
  if (kind === 'closing-parent') { root.setAttribute('role', 'dialog'); root.setAttribute('data-state', 'closed'); }
  const focus = vi.spyOn(opener, 'focus'); expect(restore()).toBe(false); expect(focus).not.toHaveBeenCalled();
});
it('does not focus background under another visible dialog even before that implementation sets inert/aria-hidden', () => {
  button();
  const restore = captureWorkspaceReturnFocus(), dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog'); dialog.tabIndex = -1; root.append(dialog); dialog.focus();
  expect(restore()).toBe(false); expect(dialog).toHaveFocus(); expect(canFocusWorkspaceTarget(dialog, { programmatic: true })).toBe(true);
});
it('rejects a different actual owner without manufacturing access/clock evidence', () => {
  bindNetworkAccessGuard({ transportScope: 'focus-transport', authorityScope: 'focus-owner-a', principal: { id: '88111111-0000-4000-8000-000000000001' }, readOwnerValue: 'synthetic-owner-a' });
  const opener = button(), restore = captureWorkspaceReturnFocus();
  bindNetworkAccessGuard({ transportScope: 'focus-transport', authorityScope: 'focus-owner-b', principal: { id: '88111111-0000-4000-8000-000000000002' }, readOwnerValue: 'synthetic-owner-b' });
  const focus = vi.spyOn(opener, 'focus'); expect(restore()).toBe(false); expect(focus).not.toHaveBeenCalled();
});
it('preserves an eligible same-principal opener through a proof/transport binding rotation without granting authority', () => {
  const principal = { id: '88111111-0000-4000-8000-000000000001', facility_id: '88111111-0000-4000-8000-000000000009', active_profile: 'hospital', session_version: 1, permission_version: 1 };
  bindNetworkAccessGuard({ transportScope: 'focus-transport-a', authorityScope: 'focus-proof-a', principal, readOwnerValue: 'synthetic-proof-a' });
  const opener = button(), restore = captureWorkspaceReturnFocus();
  bindNetworkAccessGuard({ transportScope: 'focus-transport-b', authorityScope: 'focus-proof-b', principal, readOwnerValue: 'synthetic-proof-b' });
  expect(restore()).toBe(true); expect(opener).toHaveFocus();
});
const route = (id = '88111111-0000-4000-8000-000000000003', pathname = '/synthetic-chronicle') => ({ id, pathname, search: '', navigate: f.sidebar });
it.each([false, true])('waits for mobile chart visibility without stealing a new focus target (moved=%s)', moved => {
  const frames = [];
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
  try {
    const opener = button();
    const hook = renderHook(() => useChronicleWorkspaceRouting(route()));
    act(() => hook.result.current.openChronicleWorkspace('vitals'));
    opener.blur();
    opener.style.visibility = 'hidden';
    act(() => hook.result.current.slideOvers.close());
    frames.shift()();
    frames.shift()();
    opener.style.visibility = 'visible';
    const destination = moved ? button() : opener;
    frames.shift()();
    expect(destination).toHaveFocus();
  } finally {
    frame.mockRestore();
  }
});
it('keeps the active workspace and return page when a retired launcher is encountered', () => {
  const navigate = vi.fn();
  const hook = renderHook(() => useChronicleWorkspaceRouting({
    ...route(), navigate, search: '?action=note', chronicleWardPage: 3,
  }));
  button();
  act(() => hook.result.current.openChronicleWorkspace('admissionMove'));
  const current = hook.result.current.workspaceOptions.workspaceReturnFocus;
  act(() => hook.result.current.openChronicleWorkspace('wardRound'));
  expect(hook.result.current.slideOvers.activeSlideOver).toBe('admissionMove');
  expect(current()).toBe(true);
  act(() => hook.result.current.clearQueryParams());
  expect(navigate).toHaveBeenCalledWith({ pathname: route().pathname, search: '' }, {
    replace: true, state: { chronicleWardPage: 3 },
  });
});
it('captures at real routing launch, permits ordinary close, then invalidates the old callback before a new workspace opens', () => {
  const opener = button(), hook = renderHook(() => useChronicleWorkspaceRouting(route()));
  act(() => hook.result.current.openChronicleWorkspace('admissionMove'));
  const old = hook.result.current.workspaceOptions.workspaceReturnFocus;
  act(() => hook.result.current.slideOvers.close()); expect(old()).toBe(true); expect(opener).toHaveFocus();
  act(() => hook.result.current.openChronicleWorkspace('medicationCourses')); const current = hook.result.current.workspaceOptions.workspaceReturnFocus;
  expect(old()).toBe(false); act(() => hook.result.current.slideOvers.close()); expect(current()).toBe(true);
});
it('retires a routing opener on patient/path change and unmount rather than steering the later page', () => {
  button(); const hook = renderHook(({ value }) => useChronicleWorkspaceRouting(value), { initialProps: { value: route() } });
  act(() => hook.result.current.openChronicleWorkspace('admissionMove')); const old = hook.result.current.workspaceOptions.workspaceReturnFocus;
  hook.rerender({ value: route('88111111-0000-4000-8000-000000000004', '/synthetic-other') }); expect(old()).toBe(false);
  act(() => hook.result.current.openChronicleWorkspace('medicationCourses')); const current = hook.result.current.workspaceOptions.workspaceReturnFocus;
  hook.unmount(); expect(current()).toBe(false);
});
