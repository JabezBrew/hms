import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { MembershipEditor } from '../MembershipEditor';
import { actorId, baseline, newMember, newTest, panelId, proposal, requestId, retainedTest } from './fixtures';

const mocks = vi.hoisted(() => ({ preview: vi.fn(), readProof: vi.fn(), available: null }));
vi.mock('../api', () => ({ membershipApi: { preview: mocks.preview } }));
vi.mock('../../useCatalogRead', () => ({ useCatalogRead: () => ({ current: true,
  data: { lease: { isCurrent: () => true } }, value: { data: [mocks.available], page: { has_next: false } } }) }));
vi.mock('@/lib/api/v2/writeUncertainty', async original => ({ ...await original(), assertWriteRecoveryReadCurrent: mocks.readProof }));
afterEach(cleanup);

function setup() {
  mocks.available = newMember.facts;
  mocks.preview.mockResolvedValue({ value: proposal, response: { data: proposal, meta: {} } });
  const readCurrent = { isCurrent: vi.fn(() => true) };
  const access = { scope: 'synthetic-scope', user: { id: actorId }, canWrite: true, currentWriteAllowed: () => true,
    observation: { capture: () => readCurrent } };
  const flow = { phase: 'idle', isDispatching: () => false, dismiss: vi.fn(), submit: vi.fn() };
  const focus = vi.fn();
  const tree = () => <MembershipEditor {...{ access, baseline, flow }} refresh={vi.fn()} onDenied={vi.fn()}
    beginActivity={() => vi.fn()} captureReturnFocus={() => focus} />;
  const view = render(tree());
  const user = userEvent.setup();
  const replace = async () => {
    await user.click(screen.getByRole('button', { name: 'Remove Synthetic retained test' }));
    await user.click(screen.getByRole('button', { name: 'Add Synthetic new test' }));
    await user.click(screen.getByRole('button', { name: 'Review complete membership' }));
    return screen.findByRole('dialog', { name: 'Review complete panel membership' });
  };
  return { user, view, tree, readCurrent, flow, replace, focus };
}

it('reviews every kept or withdrawn source and requires a reason and separate consent before saving', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(requestId);
  const { user, flow, replace } = setup();
  const dialog = within(await replace());
  expect(mocks.preview).toHaveBeenCalledWith(panelId, { mode: 'proposed', expected_panel_version: baseline.panel.version,
    expected_membership_generation: baseline.panel.membership_generation, desired_test_ids: [newTest] }, { signal: expect.any(AbortSignal) });
  expect(dialog.getByRole('row', { name: /Synthetic retained test/ })).toHaveTextContent('Removed');
  expect(dialog.getByRole('row', { name: /Synthetic new test/ })).toHaveTextContent('Added');
  const save = dialog.getByRole('button', { name: 'Save membership' });
  expect(save).toBeDisabled();
  await user.type(dialog.getByRole('textbox', { name: 'Reason' }), '   Synthetic reason   ');
  expect(save).toBeDisabled();
  await user.click(dialog.getByRole('checkbox', { name: /reviewed the complete/ }));
  await user.click(save);
  expect(flow.submit).toHaveBeenCalledWith({ panelId, actorId, reviewed: proposal, body: expect.objectContaining({
    client_request_id: requestId, reason: 'Synthetic reason', baseline_test_ids: [retainedTest], desired_test_ids: [newTest],
  }) }, expect.any(Function));
});

it('removes the proposed record content and disables save when its read lease expires', async () => {
  const { user, flow, readCurrent, view, tree, replace, focus } = setup();
  const dialog = within(await replace());
  await user.type(dialog.getByRole('textbox', { name: 'Reason' }), 'Synthetic reason');
  await user.click(dialog.getByRole('checkbox'));
  expect(dialog.getByRole('button', { name: 'Save membership' })).toBeEnabled();
  readCurrent.isCurrent.mockReturnValue(false);
  view.rerender(tree());
  expect(dialog.queryByText('Synthetic new test')).not.toBeInTheDocument();
  expect(dialog.getByRole('button', { name: 'Save membership' })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Save membership' }));
  expect(flow.submit).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(focus).toHaveBeenCalledOnce());
});

it('requires a new membership review after a definite stale-version refusal', async () => {
  const { flow, view, tree, replace } = setup();
  const dialog = within(await replace());
  expect(dialog.getByRole('button', { name: 'Save membership' })).toBeInTheDocument();
  flow.phase = 'refused'; flow.message = 'The reviewed membership changed. Refresh and review it again.';
  view.rerender(tree());
  expect(dialog.queryByRole('button', { name: 'Save membership' })).not.toBeInTheDocument();
  expect(dialog.getByRole('button', { name: 'Close review' })).toBeEnabled();
  expect(dialog.getByRole('alert')).toHaveTextContent('Refresh and review it again.');
});
