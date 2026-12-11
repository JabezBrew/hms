import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SpecimenReceiptAction } from '../SpecimenReceiptAction';
import { readObservation } from '../../ordered-definition/readScope';
import { ids, order } from '../../ordered-definition/__tests__/fixtures';

const controls = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  success: vi.fn(),
  exact: null,
  user: null,
  network: null,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: controls.user }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => controls.network }));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: () => true, success: controls.success }) }));
vi.mock('../../hooks', () => ({
  useLabOrder: () => ({ data: controls.exact, isFetching: false }),
  useReceiveLabSpecimen: () => ({ mutateAsync: controls.write }),
}));
vi.mock('../../api', () => ({ laboratoryApi: { getLabOrder: controls.read } }));
vi.mock('../../ordered-definition/readScope', async importOriginal => ({
  ...(await importOriginal()),
  useObservationScope: () => ({ rust: true, capture: () => ({ isCurrent: () => true }) }),
}));

beforeEach(() => {
  controls.read.mockReset();
  controls.write.mockReset().mockResolvedValue({});
  controls.success.mockReset();
  controls.user = { adminAccess: { capabilities: ['laboratory.order.manage'] } };
  controls.network = { networkConfirmed: true, isReadOnly: false };
});
afterEach(cleanup);

async function mount(fixture) {
  controls.exact = await readObservation({ rust: true, capture: () => ({ isCurrent: () => true }) }, async () => fixture);
  controls.read.mockResolvedValue(structuredClone(fixture));
  render(<SpecimenReceiptAction order={fixture} />);
}

async function openReceipt(user) {
  await user.click(screen.getByRole('button', { name: 'Receive specimen' }));
  return screen.getByRole('dialog', { name: 'Receive specimen' });
}

it('receives the one chosen collected specimen on its exact order', async () => {
  const fixture = order();
  const [first] = fixture.specimens;
  const second = { ...first, id: ids[6] };
  fixture.specimens = [
    first,
    second,
    { ...first, id: ids[3], status: 'received' },
    { ...first, id: ids[4], status: 'rejected' },
    { ...first, id: ids[5], patient_id: ids[7] },
  ];
  await mount(fixture);
  const user = userEvent.setup();
  const dialog = within(await openReceipt(user));
  expect(dialog.getByRole('button', { name: 'Receive specimen' })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Select a specimen Specimen' }));
  expect(screen.getAllByRole('option')).toHaveLength(2);
  await user.click(screen.getByRole('option', { name: new RegExp(second.id) }));
  await user.click(dialog.getByRole('button', { name: 'Receive specimen' }));
  await waitFor(() => expect(controls.success).toHaveBeenCalledWith('Specimen received'));
  expect(controls.read).toHaveBeenCalledExactlyOnceWith(fixture.id, { signal: expect.any(AbortSignal) });
  expect(controls.write).toHaveBeenCalledExactlyOnceWith({ id: second.id, expectedSpecimen: second });
});

it.each(['rejected', 'received', 'wrong order', 'cancelled'])('blocks receipt if the current record is %s', async (change) => {
  const fixture = order();
  const [first] = fixture.specimens;
  await mount(fixture);
  const current = {
    rejected: { ...fixture, specimens: [{ ...first, status: 'rejected' }] },
    received: { ...fixture, specimens: [{ ...first, status: 'received' }] },
    'wrong order': { ...fixture, id: ids[6] },
    cancelled: { ...fixture, status: 'cancelled' },
  }[change];
  controls.read.mockResolvedValue(current);
  const user = userEvent.setup();
  const dialog = within(await openReceipt(user));
  await user.click(dialog.getByRole('button', { name: 'Receive specimen' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('The current specimen could not be confirmed');
  expect(controls.write).not.toHaveBeenCalled();
});

it('withholds receipt from a verification-only session', async () => {
  controls.user = { adminAccess: { capabilities: ['laboratory.result.verify'] } };
  await mount(order());
  expect(screen.queryByRole('button', { name: 'Receive specimen' })).not.toBeInTheDocument();
});
