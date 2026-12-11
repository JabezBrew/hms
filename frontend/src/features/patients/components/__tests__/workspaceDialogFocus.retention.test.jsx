// UNRUN regression contracts against the actual hook and real Radix
// Root/Portal/Content/Presence/FocusScope. No dialog/focus/Presence mocks.
// The animation case supplies only a live animationName facade for jsdom's
// snapshot computed style plus actual animation events; no clock is fabricated.
import { useLayoutEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetNetworkAccessGuardForTests } from '@/lib/api/v2/networkAccessGuard';
import { captureWorkspaceReturnFocus, useWorkspaceDialogFocus } from '../workspaceDialogFocus';
let driver;
beforeEach(() => { driver = null; resetNetworkAccessGuardForTests(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetNetworkAccessGuardForTests(); });
function RetainedDialog({ mode }) {
  const [state, setState] = useState({ show: false, open: false, restore: null, token: null }), current = useRef(null);
  const focus = useWorkspaceDialogFocus(state.restore, state.open, state.token);
  useLayoutEffect(() => {
    driver = {
      prepare(opener, token = Object.freeze({})) {
        // Prepared while all launchers are eligible BEFORE any modal opens.
        // No test focus is moved into hidden background under an open modal.
        opener.focus();
        return { token, restore: captureWorkspaceReturnFocus(() => current.current === token) };
      },
      open(record) { current.current = record.token; setState(old => ({ ...old, open: true, show: true, token: record.token, restore: record.restore })); },
      close() { setState(old => ({ ...old, open: false })); },
      reproof(record) { setState(old => ({ ...old, restore: record.restore })); },
      removeRetainer() { setState(old => ({ ...old, show: false })); },
    };
    return () => { driver = null; };
  });
  const forceMount = mode === 'forceMount' ? true : undefined;
  const animation = { animationName: state.open ? 'focus-lease-enter' : 'focus-lease-exit', animationDuration: '1s' };
  return <><button type="button">First launch opener</button><button type="button">Second launch opener</button><button type="button">Same-cycle proof opener</button>
    <DialogPrimitive.Root open={state.open} onOpenChange={open => setState(old => ({ ...old, open }))}>
      {state.show && <DialogPrimitive.Portal forceMount={forceMount}>
        <DialogPrimitive.Overlay forceMount={forceMount} data-focus-retainer="overlay" style={animation} />
        <DialogPrimitive.Content forceMount={forceMount} data-focus-retainer="content" ref={focus.ref} onCloseAutoFocus={focus.onCloseAutoFocus} aria-modal="true" aria-describedby={undefined} style={animation}>
          <DialogPrimitive.Title>Actual retained modal</DialogPrimitive.Title><button type="button">Modal focus target</button>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>}
    </DialogPrimitive.Root></>;
}
function liveAnimationStyles() {
  const actual = globalThis.getComputedStyle.bind(globalThis);
  vi.stubGlobal('getComputedStyle', (element, ...args) => {
    const style = actual(element, ...args);
    if (!element.hasAttribute('data-focus-retainer')) return style;
    // Browsers return live resolved styles. Only animationName is modeled for
    // jsdom; visibility, inert/ARIA, layout declarations and focus stay real DOM.
    return new Proxy(style, { get(target, key) {
      if (key === 'animationName') return element.style.animationName || 'none';
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  });
}
function animationEvent(element, type, name) {
  const event = new Event(type, { bubbles: true }); Object.defineProperty(event, 'animationName', { value: name });
  element.dispatchEvent(event);
}
function startAnimation() {
  act(() => document.querySelectorAll('[data-focus-retainer]').forEach(element => animationEvent(element, 'animationstart', element.style.animationName)));
}
async function finalExit(mode) {
  if (mode === 'forceMount') act(() => driver.removeRetainer());
  else act(() => [...document.querySelectorAll('[data-focus-retainer]')].forEach(element => animationEvent(element, 'animationend', 'focus-lease-exit')));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Actual retained modal' })).not.toBeInTheDocument());
}
async function setup(mode) {
  if (mode === 'presence') liveAnimationStyles(); render(<RetainedDialog mode={mode} />);
  const first = screen.getByRole('button', { name: 'First launch opener' }), second = screen.getByRole('button', { name: 'Second launch opener' }), proof = screen.getByRole('button', { name: 'Same-cycle proof opener' });
  let a, b, sameCycle;
  act(() => { a = driver.prepare(first); b = driver.prepare(second); sameCycle = driver.prepare(proof, a.token); });
  act(() => driver.open(a));
  const content = await screen.findByRole('dialog', { name: 'Actual retained modal' }); await waitFor(() => expect(screen.getByRole('button', { name: 'Modal focus target' })).toHaveFocus());
  startAnimation(); return { first, second, proof, a, b, sameCycle, content };
}
describe.each(['presence', 'forceMount'])('real Content retained by %s', mode => {
  it('renews the logical opening on the SAME node after exit/reopen and restores the second actual opener', async () => {
    const value = await setup(mode);
    act(() => driver.close()); expect(value.content.isConnected).toBe(true); expect(value.content).toHaveAttribute('data-state', 'closed');
    act(() => driver.open(value.b)); expect(screen.getByRole('dialog', { name: 'Actual retained modal' })).toBe(value.content); expect(value.content).toHaveAttribute('data-state', 'open');
    // An end event from the cancelled first exit must not remove the reopened node.
    act(() => animationEvent(value.content, 'animationend', 'focus-lease-exit')); expect(value.content.isConnected).toBe(true);
    startAnimation(); act(() => driver.close()); expect(value.content.isConnected).toBe(true);
    await finalExit(mode); await waitFor(() => expect(value.second).toHaveFocus()); expect(value.first).not.toHaveFocus();
  });
  it('renews an explicit new launch even when close/reopen is committed in one batch', async () => {
    const value = await setup(mode);
    act(() => { driver.close(); driver.open(value.b); });
    expect(screen.getByRole('dialog', { name: 'Actual retained modal' })).toBe(value.content); expect(value.content).toHaveAttribute('data-state', 'open');
    startAnimation(); act(() => driver.close()); expect(value.content.isConnected).toBe(true); await finalExit(mode);
    await waitFor(() => expect(value.second).toHaveFocus());
  });
  it('does not renew the same opening solely for a new same-cycle proof callback', async () => {
    const value = await setup(mode); act(() => driver.reproof(value.sameCycle));
    expect(screen.getByRole('dialog', { name: 'Actual retained modal' })).toBe(value.content);
    act(() => driver.close()); expect(value.content.isConnected).toBe(true); await finalExit(mode);
    await waitFor(() => expect(value.first).toHaveFocus()); expect(value.proof).not.toHaveFocus();
  });
});
