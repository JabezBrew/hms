// Local review-intent regression; current-read authority is an explicit mock.
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useVerificationReview } from '../useVerificationReview';
import { integrationIds, integrationResult, resultId } from './integration-fixtures';
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: () => true }) }));
it.each([false, true])('rejects a held confirmation after target replacement, including return to the same UUID: %s', async returnToA => {
  const writeResult = vi.fn().mockResolvedValue({});
  const { result } = renderHook(() => useVerificationReview({ scope: 'synthetic-review-intent', canRead: true, canWrite: true,
    isAdmitted: () => true, readResult: async id => integrationResult({ id }), writeResult, isUncertainFailure: () => true }));
  await act(async () => { await result.current.prepare('result', resultId); }); const held = result.current.confirm;
  await act(async () => { await result.current.prepare('result', integrationIds[5]); });
  if (returnToA) await act(async () => { await result.current.prepare('result', resultId); });
  await act(async () => { await held(); }); expect(writeResult).not.toHaveBeenCalled();
  await act(async () => { await result.current.confirm(); });
  expect(writeResult).toHaveBeenCalledWith(returnToA ? resultId : integrationIds[5], { verificationNotes: undefined, signal: expect.any(AbortSignal) });
});
