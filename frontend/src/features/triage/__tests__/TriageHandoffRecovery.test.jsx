import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { TriageHandoffRecovery } from '../components/TriageHandoffRecovery';

const evidence = vi.hoisted(() => ({
  actor: { id: 'actor' },
  scan: vi.fn(),
  receipt: vi.fn(),
  assertCurrent: vi.fn(),
  acknowledge: vi.fn(),
  lease: vi.fn(),
  snapshot: { unavailable: false, entries: [{ id: 'review-marker' }] },
}));

vi.mock('@/lib/api/v2/networkAccessGuard', () => ({ currentNetworkPrincipal: () => evidence.actor }));
vi.mock('@/lib/api/v2/writeUncertainty', () => ({
  acknowledgeWriteReview: evidence.acknowledge,
  assertExactWriteRecoveryReviewCurrent: evidence.assertCurrent,
  getWriteUncertaintySnapshot: () => evidence.snapshot,
  subscribeWriteUncertainty: () => () => {},
  triageHandoffCommandRecoveryCandidate: evidence.scan,
}));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: evidence.lease }) }));
vi.mock('../api/clinicHandoff', () => ({ getOriginalClinicHandoff: evidence.receipt }));

it('shows the original appointment and requires a separate acknowledgment after receipt validation', async () => {
  const entry = { id: 'triage-entry' };
  const result = { response: { data: 'transport-response' }, receipt: { appointment_id: 'original-appointment' } };
  const onRecovered = vi.fn();
  evidence.lease.mockReturnValue(true);
  evidence.scan.mockResolvedValue({ requestId: 'original-request', entryId: 'review-marker' });
  evidence.receipt.mockResolvedValue(result);
  evidence.assertCurrent.mockImplementationOnce(() => { throw new Error('Stale proof'); });
  evidence.acknowledge.mockResolvedValue(undefined);
  const user = userEvent.setup();
  render(<MemoryRouter><TriageHandoffRecovery entry={entry} scope="scope" onRecovered={onRecovered} /></MemoryRouter>);

  await user.click(await screen.findByRole('button', { name: 'Check original booking' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The original booking could not be confirmed.');
  expect(screen.queryByRole('link', { name: 'Review original appointment' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Check original booking' }));
  expect(await screen.findByRole('link', { name: 'Review original appointment' })).toHaveAttribute('href', '/appointments/original-appointment');
  expect(evidence.receipt).toHaveBeenLastCalledWith(entry, evidence.actor, 'original-request', expect.any(AbortSignal));
  expect(evidence.acknowledge).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Acknowledge original booking' }));
  expect(evidence.acknowledge).toHaveBeenCalledExactlyOnceWith('review-marker', evidence.actor);
  expect(onRecovered).toHaveBeenCalledExactlyOnceWith(result.receipt);
});
