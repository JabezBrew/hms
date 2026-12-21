import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { laboratoryApi } from '@/features/laboratory/api';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { ids, order } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import LabTechnicianDashboard from '../LabTechnicianDashboard';

let harness;
afterEach(() => {
  cleanup();
  harness?.dispose();
  vi.restoreAllMocks();
});

function Worklist() {
  return <harness.Wrapper>
    <MemoryRouter initialEntries={['/laboratory/dashboard?tab=collected']}>
      <LabTechnicianDashboard />
    </MemoryRouter>
  </harness.Wrapper>;
}

async function openEntry() {
  let searchStatus = 503;
  harness = await createClockHarness(url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/orders/' + ids[0])) return json(order());
    if (path.endsWith('/orders/search') && searchStatus) {
      return new Response('{}', { status: searchStatus, headers: { 'content-type': 'application/json' } });
    }
    return json(path.endsWith('/orders') ? [order()] : [], { limit: 24, has_next: false, next_cursor: null });
  });
  const view = render(<Worklist />);
  fireEvent.click(await screen.findByRole('button', { name: 'Enter Results' }));
  const value = await screen.findByLabelText(/Result value for/);
  fireEvent.change(value, { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText('Entered unit reviewed'));
  return { view, value, changeStatus: status => { searchStatus = status; } };
}

it('keeps the edited result and uncertain submission lock through a failed search and retry', async () => {
  const save = vi.spyOn(laboratoryApi, 'bulkCreateResults').mockRejectedValue({ code: 'write_response_unconfirmed' });
  const { value, changeStatus } = await openEntry();
  fireEvent.click(screen.getByRole('button', { name: 'Save 1 Result' }));
  await screen.findByText(/Results may already be saved/);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'synthetic' } });
  const retry = await screen.findByRole('button', { name: 'Refresh records' });
  expect(screen.getByLabelText(/Result value for/)).toBe(value);
  expect(value).toHaveValue('12');
  expect(screen.getByRole('button', { name: 'Save 1 Result' })).toBeDisabled();
  changeStatus(0);
  fireEvent.click(retry);
  await screen.findByText('No matches in this category');
  expect(screen.getByLabelText(/Result value for/)).toBe(value);
  expect(screen.getByLabelText('Entered unit reviewed')).toBeChecked();
  expect(screen.getByRole('button', { name: 'Save 1 Result' })).toBeDisabled();
  expect(save).toHaveBeenCalledTimes(1);
});

it('withdraws protected fields when a queue read is denied', async () => {
  const { changeStatus } = await openEntry();
  changeStatus(403);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'synthetic' } });
  await screen.findByText('Laboratory records unavailable');
  expect(screen.queryByLabelText(/Result value for/)).toBeNull();
  expect(screen.queryByRole('searchbox')).toBeNull();
});

it('withdraws a retained entry when network authority changes', async () => {
  const { view } = await openEntry();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'synthetic' } });
  await screen.findByText('Laboratory records unavailable');
  await act(async () => harness.updatePolicy({ policy_version: 2 }));
  view.rerender(<Worklist />);
  expect(screen.queryByLabelText(/Result value for/)).toBeNull();
});
