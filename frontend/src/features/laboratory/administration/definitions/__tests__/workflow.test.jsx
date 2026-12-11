// Unit orchestration controls at the API/lease seam. These are not live auth,
// transport, browser or persistence evidence; actual-SDK tests are separate.
import { webcrypto } from 'node:crypto';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ write: vi.fn(), original: vi.fn(), unknown: new WeakSet(), definite: new WeakSet(), ack: vi.fn(), assertRead: vi.fn(), mark: vi.fn() }));
vi.mock('../api', () => ({ definitionApi: { write: f.write, original: f.original }, currentDefinitionRead: value => Boolean(value),
  definitionWriteBlocked: () => false, isDefinitionLocallyUnsent: () => false,
  isDefinitionWriteUnconfirmed: error => f.unknown.has(error), currentDefinitionRefusal: error => f.definite.has(error) }));
vi.mock('@/lib/api/v2/writeUncertainty', async importOriginal => ({ ...await importOriginal(), acknowledgeWriteResponse: f.ack, assertWriteRecoveryReadCurrent: f.assertRead, markWriteResponseUncertain: f.mark }));
import { useDefinitionCommand } from '../useDefinitionCommand';
import { prepareCommand } from '../model';
import { actorId, createInput, original, subjectId } from './fixtures';
let live, allowed, access;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto); vi.clearAllMocks(); f.unknown = new WeakSet(); f.definite = new WeakSet(); live = true; allowed = true;
  access = { user: { id: actorId }, scope: 'modeled-definition-owner', canWrite: true, canRecover: true, readReady: true,
    currentWriteAllowed: () => allowed, observation: { capture: () => ({ isCurrent: () => live }) } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const command = () => prepareCommand({ action: 'create', input: createInput() }, actorId);
const lost = () => { const error = new Error('Synthetic lost response'); f.unknown.add(error); return error; };
it('latches synchronous double submission and retains the exact reviewed object', async () => {
  const fixed = await command(); let release;
  f.write.mockImplementation((_input, options) => { options.onDispatch(); return new Promise(done => { release = done; }); });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  let pending; act(() => { pending = hook.result.current.submit(fixed); void hook.result.current.submit(fixed); });
  expect(f.write).toHaveBeenCalledTimes(1); expect(hook.result.current.command).toBe(fixed);
  expect(hook.result.current.dismissalLocked()).toBe(true); act(() => { hook.result.current.cancelRead(); }); expect(hook.result.current.dismissalLocked()).toBe(true);
  await act(async () => { release({ value: original(fixed), response: {} }); await pending; });
  expect(hook.result.current.phase).toBe('saved'); expect(f.ack).toHaveBeenCalledTimes(1);
});
it('cancels only the original-result read and retains the unknown UUID through a late reply', async () => {
  const fixed = await command(), failure = lost(); let release, signal;
  f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw failure; });
  f.original.mockImplementation((_id, _actor, options) => { signal = options.signal; return new Promise(done => { release = done; }); });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  await act(async () => { await hook.result.current.submit(fixed); });
  let pending; act(() => { pending = hook.result.current.recover(); });
  expect(hook.result.current.currentBusy()).toBe(true); expect(hook.result.current.dismissalLocked()).toBe(false);
  act(() => { hook.result.current.cancelRead(); }); expect(signal.aborted).toBe(true);
  await act(async () => { release({ value: original(fixed), response: {} }); await pending; });
  expect(hook.result.current.unknown).toBe(true); expect(hook.result.current.command).toBe(fixed); expect(hook.result.current.original).toBeNull();
  expect(hook.result.current.reset()).toBe(false); expect(f.ack).not.toHaveBeenCalled(); expect(f.write).toHaveBeenCalledTimes(1);
});
it('refuses a held submit callback after its command owner unmounts', async () => {
  const fixed = await command(), hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  const held = hook.result.current.submit; hook.unmount(); await act(async () => { await held(fixed); }); expect(f.write).not.toHaveBeenCalled();
});
it('keeps an unknown request locked against reset and a replacement UUID', async () => {
  const fixed = await command(), failure = lost(); f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw failure; });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  await act(async () => { await hook.result.current.submit(fixed); });
  expect(hook.result.current.unknown).toBe(true); expect(hook.result.current.reset()).toBe(false);
  const other = await prepareCommand({ action: 'create', input: createInput({ client_request_id: subjectId }) }, actorId);
  await act(async () => { await hook.result.current.submit(other); }); expect(f.write).toHaveBeenCalledTimes(1); expect(hook.result.current.command).toBe(fixed);
});
it('keeps404 original lookup unresolved without a secondPOST or acknowledgment', async () => {
  const fixed = await command(), failure = lost(); f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw failure; }); f.original.mockRejectedValue({ status: 404 });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  await act(async () => { await hook.result.current.submit(fixed); await hook.result.current.recover(); });
  expect(hook.result.current.unknown).toBe(true); expect(hook.result.current.original).toBeNull(); expect(f.ack).not.toHaveBeenCalled(); expect(f.write).toHaveBeenCalledTimes(1);
});
it('requires a separate current original-result acknowledgment gesture', async () => {
  const fixed = await command(), saved = original(fixed), failure = lost(); f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw failure; }); f.original.mockResolvedValue({ value: saved, response: {} });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  await act(async () => { await hook.result.current.submit(fixed); });
  await act(async () => { await hook.result.current.recover(); }); expect(hook.result.current.original).toEqual(saved); expect(hook.result.current.unknown).toBe(true); expect(f.ack).not.toHaveBeenCalled();
  await act(async () => { await hook.result.current.acknowledgeOriginal(); }); expect(f.ack).toHaveBeenCalledWith(failure); expect(hook.result.current.phase).toBe('saved');
});
it('refuses an old copied original after its exact read lease expires', async () => {
  const fixed = await command(), failure = lost(); f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw failure; }); f.original.mockResolvedValue({ value: original(fixed), response: {} });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  await act(async () => { await hook.result.current.submit(fixed); }); await act(async () => { await hook.result.current.recover(); });
  const held = hook.result.current.acknowledgeOriginal; live = false;
  await act(async () => { await held(); }); expect(f.ack).not.toHaveBeenCalled(); expect(hook.result.current.unknown).toBe(true);
});
it('keeps unknown intent across fresh-proof loss and does not automatically resubmit on restoration', async () => {
  const fixed = await command(), failure = lost(); f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw failure; });
  const hook = renderHook(({ value }) => useDefinitionCommand(value, vi.fn()), { initialProps: { value: access } });
  await act(async () => { await hook.result.current.submit(fixed); }); allowed = false;
  hook.rerender({ value: { ...access, canWrite: false, canRecover: false } }); expect(hook.result.current.command).toBe(fixed);
  allowed = true; hook.rerender({ value: access }); expect(hook.result.current.unknown).toBe(true); expect(f.write).toHaveBeenCalledTimes(1);
});
it('settles only its owned definite refusal even when that response invalidates its clock', async () => {
  const fixed = await command(), failure = { status: 403, data: { error: { code: 'reauth_required' } } }; f.definite.add(failure);
  f.write.mockImplementation(async (_value, options) => { options.onDispatch(); live = false; throw failure; });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn())); await act(async () => { await hook.result.current.submit(fixed); });
  expect(hook.result.current.unknown).toBe(false); expect(hook.result.current.phase).toBe('idle'); expect(f.ack).not.toHaveBeenCalled();
});
it('does not turn an unbranded post-dispatch error into a definite outcome', async () => {
  const fixed = await command(); f.write.mockImplementation(async (_value, options) => { options.onDispatch(); throw { status: 409, data: { error: { code: 'lookalike_definite' } } }; });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn())); await act(async () => { await hook.result.current.submit(fixed); });
  expect(hook.result.current.unknown).toBe(true); expect(f.ack).not.toHaveBeenCalled();
});
it('marks a late saved reply uncertain after unmount instead of publishing or acknowledging it', async () => {
  const fixed = await command(); let release;
  f.write.mockImplementation((_input, options) => { options.onDispatch(); return new Promise(done => { release = done; }); });
  const hook = renderHook(() => useDefinitionCommand(access, vi.fn())); let pending; act(() => { pending = hook.result.current.submit(fixed); }); hook.unmount();
  const response = {}; await act(async () => { release({ value: original(fixed), response }); await pending; }); expect(f.ack).not.toHaveBeenCalled(); expect(f.mark).toHaveBeenCalledWith(response);
});
