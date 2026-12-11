// Local workflow-seam controls only. The injected read admission/notification
// leases do NOT prove real auth, transport clocks, the producer or rendered UX.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVerificationReview } from '../useVerificationReview';

const leases = vi.hoisted(() => ({ current: true }));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({
  useScopedNotifications: () => () => ({ isCurrent: () => leases.current }),
}));

const resultId = '29292929-0000-4000-8000-000000000001';
const orderId = '29292929-0000-4000-8000-000000000002';
const result = (rule = 'eligible', orderRule = rule === 'own_entry' ? 'own_entry' : rule === 'unavailable' ? 'unavailable' : 'eligible') => ({ id: resultId, order_id: orderId,
  verification_eligibility: rule, order_verification_eligibility: orderRule, verified_at: rule === 'already_verified' ? '2026-11-04T12:00:00Z' : null });
const order = rule => ({ id: orderId, order_verification_eligibility: rule });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
let options, admitted;
beforeEach(() => {
  leases.current = true; admitted = new WeakSet();
  const admit = value => { admitted.add(value); return value; };
  options = { scope: 'synthetic-actor-A', canRead: true, canWrite: true, isAdmitted: value => admitted.has(value),
    readResult: vi.fn(async () => admit(result())), readOrder: vi.fn(async () => admit(order('eligible'))),
    writeResult: vi.fn(async () => ({ status: 'verified' })), writeOrder: vi.fn(async () => ({ verified_count: 2 })),
    isUncertainFailure: error => error.code === 'write_response_unconfirmed', onSaved: vi.fn() };
});
afterEach(cleanup);
const mount = () => renderHook(props => useVerificationReview(props), { initialProps: options });

it('re-reads the exact order before review and dispatch without narrowing to visible IDs', async () => {
  const view = mount();
  await act(async () => { await view.result.current.prepare('order', orderId); });
  expect(options.readOrder).toHaveBeenCalledTimes(1); expect(view.result.current.canConfirm).toBe(true);
  await act(async () => { await view.result.current.confirm('  Synthetic review  '); });
  expect(options.readOrder).toHaveBeenCalledTimes(2);
  expect(options.writeOrder).toHaveBeenCalledWith(orderId, { verificationNotes: 'Synthetic review', signal: expect.any(AbortSignal) });
  expect(view.result.current.phase).toBe('saved');
});

it('uses a fresh off-page own-entry aggregate to prevent whole-order dispatch', async () => {
  const value = order('own_entry'); admitted.add(value); options.readOrder.mockResolvedValueOnce(value);
  const view = mount(); await act(async () => { await view.result.current.prepare('order', orderId); });
  expect(view.result.current.canConfirm).toBe(false);
  await act(async () => { await view.result.current.confirm(); });
  expect(options.writeOrder).not.toHaveBeenCalled();
});

it('preserves an eligible individual even when its aggregate order is blocked', async () => {
  const value = result('eligible', 'own_entry'); admitted.add(value); options.readResult.mockResolvedValue(value);
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  await act(async () => { await view.result.current.confirm(); });
  expect(options.writeResult).toHaveBeenCalledTimes(1); expect(options.writeOrder).not.toHaveBeenCalled();
});

it('blocks a result whose rule changes while the review is open', async () => {
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  const changed = result('own_entry'); admitted.add(changed); options.readResult.mockResolvedValueOnce(changed);
  await act(async () => { await view.result.current.confirm(); });
  expect(view.result.current.detail.rule).toBe('own_entry'); expect(options.writeResult).not.toHaveBeenCalled();
});

it('rejects unadmitted cached detail and never dispatches from it', async () => {
  options.readResult.mockResolvedValue(result()); const view = mount();
  await act(async () => { await expect(view.result.current.prepare('result', resultId)).rejects.toMatchObject({ name: 'AbortError' }); });
  expect(view.result.current.canConfirm).toBe(false); expect(options.writeResult).not.toHaveBeenCalled();
});

it('invalidates a held confirmation across A to B to A even if another review is opened', async () => {
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  const stale = view.result.current.confirm;
  view.rerender({ ...options, scope: 'synthetic-actor-B' }); view.rerender(options);
  await act(async () => { await view.result.current.prepare('result', resultId); await stale(); });
  expect(options.writeResult).not.toHaveBeenCalled(); expect(view.result.current.canConfirm).toBe(true);
});

it('ignores a late read after actor change and cancels preparation safely', async () => {
  const pending = deferred(); options.readResult.mockImplementationOnce(() => pending.promise);
  const view = mount(); let request;
  act(() => { request = view.result.current.prepare('result', resultId).catch(error => error); });
  view.rerender({ ...options, scope: 'synthetic-actor-B' });
  const value = result(); admitted.add(value); await act(async () => { pending.resolve(value); await request; });
  expect(view.result.current.detail).toBeNull(); expect(options.writeResult).not.toHaveBeenCalled();
});

it('locks dismissal during dispatch and retains unknown outcome across ordinary eligibility refresh', async () => {
  const pending = deferred(); options.writeOrder.mockImplementationOnce(() => pending.promise);
  const view = mount(); await act(async () => { await view.result.current.prepare('order', orderId); });
  let request; act(() => { request = view.result.current.confirm().catch(error => error); });
  await act(async () => { await Promise.resolve(); });
  expect(view.result.current.phase).toBe('writing'); expect(view.result.current.cancel()).toBe(false);
  const error = Object.assign(new Error('Synthetic unconfirmed response'), { code: 'write_response_unconfirmed' });
  await act(async () => { pending.reject(error); await request; });
  expect(view.result.current.phase).toBe('unknown');
  view.rerender({ ...options, canWrite: false }); view.rerender(options);
  expect(view.result.current.phase).toBe('unknown');
  expect(view.result.current.cancel()).toBe(true);
  expect(view.result.current.phase).toBe('unknown');
  const reads = options.readOrder.mock.calls.length;
  await act(async () => { await view.result.current.prepare('order', orderId); await view.result.current.confirm(); });
  expect(options.readOrder).toHaveBeenCalledTimes(reads); expect(options.writeOrder).toHaveBeenCalledTimes(1);
});

it('preserves the exact actual403 instead of synthesizing own-entry or uncertainty', async () => {
  const denied = Object.assign(new Error('Synthetic denied request'), { status: 403 }); options.writeResult.mockRejectedValueOnce(denied);
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  await act(async () => { await expect(view.result.current.confirm()).rejects.toBe(denied); });
  expect(view.result.current.phase).toBe('unavailable'); expect(view.result.current.error).toBe(denied);
  expect(view.result.current.detail).toBeNull(); expect(options.onSaved).not.toHaveBeenCalled();
});

it('does not reinterpret a failed post-save refresh as an unknown write', async () => {
  options.onSaved.mockRejectedValueOnce(new Error('Synthetic refresh failure'));
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  await act(async () => { await view.result.current.confirm(); });
  expect(view.result.current.phase).toBe('saved'); expect(options.writeResult).toHaveBeenCalledTimes(1);
});

it('does not treat eligible rule facts as current write authority', async () => {
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  view.rerender({ ...options, canWrite: false }); await act(async () => { await view.result.current.confirm(); });
  expect(view.result.current.canConfirm).toBe(false); expect(options.writeResult).not.toHaveBeenCalled();
});

it('rejects a second confirmation while the first write is dispatched', async () => {
  const pending = deferred(); options.writeResult.mockImplementationOnce(() => pending.promise);
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  let request; act(() => { request = view.result.current.confirm(); });
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await view.result.current.confirm(); });
  expect(options.writeResult).toHaveBeenCalledTimes(1);
  await act(async () => { pending.resolve({ status: 'verified' }); await request; });
});

it('blocks a held handler when its actual external admission lease expires', async () => {
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  const held = view.result.current.confirm; leases.current = false;
  await act(async () => { await held(); });
  expect(options.writeResult).not.toHaveBeenCalled();
});

it('does not retain a provisional unknown classification after that exact request returns a definite403', async () => {
  const pending = deferred(); options.writeOrder.mockImplementationOnce(() => pending.promise);
  const view = mount(); await act(async () => { await view.result.current.prepare('order', orderId); });
  let request; act(() => { request = view.result.current.confirm().catch(error => error); });
  await act(async () => { await Promise.resolve(); });
  view.rerender({ ...options, canRead: false });
  const denied = Object.assign(new Error('Synthetic actual request denial'), { status: 403 });
  await act(async () => { pending.reject(denied); expect(await request).toBe(denied); });
  expect(view.result.current.phase).toBe('unavailable'); expect(view.result.current.error).toBe(denied);
});

it('preserves actual403 even if uncertainty bookkeeping fails', async () => {
  const denied = Object.assign(new Error('Synthetic actual denial'), { status: 403 });
  options.writeResult.mockRejectedValueOnce(denied); options.isUncertainFailure = () => { throw new Error('Synthetic bookkeeping failure'); };
  const view = mount(); await act(async () => { await view.result.current.prepare('result', resultId); });
  await act(async () => { await expect(view.result.current.confirm()).rejects.toBe(denied); });
  expect(view.result.current.phase).toBe('unavailable'); expect(view.result.current.error).toBe(denied);
});
