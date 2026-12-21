import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClockHarness, json } from '../../ordered-definition/__tests__/clockHarness';
import { captured, ids, result } from '../../ordered-definition/__tests__/fixtures';
import LabResultsPage from '../LabResultsPage';

const searchText = 'synthetic selection';
let harness;
let reads;

function NavigationProbe() {
  const location = useLocation();
  return (
    <output data-testid="navigation">
      {JSON.stringify(location).includes(searchText) ? 'leaked' : 'private'}
      {location.search}
    </output>
  );
}

beforeEach(async () => {
  reads = [];
  harness = await createClockHarness((url, options) => {
    const address = new URL(url);
    const search = address.pathname.endsWith('/laboratory/results/search');
    if (!search && !address.pathname.endsWith('/laboratory/results')) throw new Error('Unexpected route');
    const params = search ? JSON.parse(options.body) : Object.fromEntries(address.searchParams);
    const critical = params.critical_only === 'true';
    const more = !search && !critical && !params.cursor;
    reads.push({ search, critical, pageOne: !params.cursor, complete: params.search === searchText, method: options.method });
    const first = {
      ...result(captured({ name: 'First test' })), status: 'verified', verified_at: '2026-05-01T10:00:00Z',
      verification_eligibility: 'already_verified', order_verification_eligibility: 'no_pending_results',
    };
    const second = { ...result(captured({ name: 'Second test' })), id: ids[5], order_id: ids[6], patient_id: ids[7], patient_code: 'OTHER',
      status: 'verified', verified_at: '2026-05-01T10:00:00Z', verification_eligibility: 'already_verified', order_verification_eligibility: 'eligible' };
    const rows = critical ? [{ ...first, is_critical: true }] : more ? [first, second] : [second];
    return json(rows, { limit: 100, has_next: more, next_cursor: more ? 'second' : null });
  });
  render(
    <harness.Wrapper>
      <MemoryRouter initialEntries={['/laboratory/results']}>
        <LabResultsPage />
        <NavigationProbe />
      </MemoryRouter>
    </harness.Wrapper>
  );
  await screen.findByRole('button', { name: 'Go to next page' });
});

afterEach(() => {
  cleanup();
  harness.dispose();
  vi.useRealTimers();
});

it('keeps patient searches focused from page two, omits stale results while waiting and submits one private page-one query', async () => {
  expect(screen.getByText(/At least 3 matching results/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
  await screen.findByRole('button', { name: 'Go to previous page' });
  const field = screen.getByRole('searchbox', { name: 'Search lab results' });
  field.focus();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.change(field, { target: { value: 's' } });
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: searchText } });
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.queryByText('No results found')).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(299));
  expect(reads).toHaveLength(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  await act(() => vi.advanceTimersByTimeAsync(20));
  vi.useRealTimers();
  await screen.findByRole('table');
  expect(field).toHaveFocus();
  expect(field).toHaveValue(searchText);
  expect(reads).toHaveLength(3);
  expect(reads.at(-1)).toMatchObject({ search: true, method: 'POST', complete: true, pageOne: true });
  expect(screen.getByTestId('navigation')).toHaveTextContent(/^private$/);
  expect(JSON.stringify(harness.model.client.getQueryCache().getAll().map(query => query.queryKey))).not.toContain(searchText);
});

it.each(['pointer', 'Enter'])('changes tabs via %s and clears the critical filter atomically', async input => {
  const critical = screen.getByRole('tab', { name: /Critical/ });
  if (input === 'pointer') fireEvent.mouseDown(critical, { button: 0 });
  else fireEvent.keyDown(critical, { key: 'Enter' });
  await waitFor(() => expect(reads.at(-1)).toMatchObject({ critical: true, pageOne: true }));
  expect(critical).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByTestId('navigation')).toHaveTextContent('tab=critical');
  await screen.findByText('1 critical');
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await screen.findByRole('button', { name: 'Go to next page' });
  expect(screen.getByRole('tab', { name: 'All Results' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByTestId('navigation')).toHaveTextContent(/^private$/);
});

it('opens results immediately after their own order and keeps other orders independent', () => {
  const [first, second] = screen.getAllByRole('button', { name: 'Details' });
  const firstRow = first.closest('[role=row]');
  fireEvent.click(first);
  expect(first).toHaveAttribute('aria-expanded', 'true');
  expect(firstRow).toHaveTextContent('First test');
  expect(firstRow).toHaveTextContent('MRN: SYNTHETIC-28');
  expect(firstRow.nextElementSibling).toHaveTextContent('First test');
  expect(firstRow.nextElementSibling).not.toHaveTextContent('Reference');
  expect(firstRow.nextElementSibling).not.toHaveTextContent('Second test');
  expect(firstRow.nextElementSibling.nextElementSibling).toContainElement(second);
  fireEvent.click(second);
  fireEvent.click(first);
  expect(first).toHaveAttribute('aria-expanded', 'false');
  expect(firstRow.nextElementSibling).toContainElement(second);
  expect(second.closest('[role=row]').nextElementSibling).toHaveTextContent('Second test');
});

it('omits a redundant Verify All only when the whole-order rule confirms no pending results', () => {
  const [first, second] = screen.getAllByRole('button', { name: 'Details' });
  expect(first.closest('[role=row]')).not.toHaveTextContent('Verify All');
  expect(second.closest('[role=row]')).toHaveTextContent('Verify All');
  fireEvent.click(first);
  expect(first.closest('[role=row]').nextElementSibling).toHaveTextContent('Verify All');
});
