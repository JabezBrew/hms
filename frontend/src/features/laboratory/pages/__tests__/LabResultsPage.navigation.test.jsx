import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { createClockHarness, json } from '../../ordered-definition/__tests__/clockHarness';
import { captured, ids, order, result } from '../../ordered-definition/__tests__/fixtures';
import LabResultsPage from '../LabResultsPage';

const searchText = 'synthetic selection';
let harness;
let reads;
let details;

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
  details = [];
  harness = await createClockHarness((url, options) => {
    const address = new URL(url);
    if (address.pathname.endsWith(`/laboratory/orders/${ids[0]}`)) {
      details.push(address);
      const current = order();
      current.order_tests[0].result = { id: ids[3] };
      return json({
        ...current,
        priority: 'stat', clinical_notes: 'Synthetic specimen indication',
        patient_context: {
          patient_name: 'Synthetic queue identity', date_of_birth: '2002-06-15', sex: 'female',
          ward_name: 'Synthetic ward', bed_number: 'S-09', clinic_name: null,
          ordering_clinician: 'Synthetic requester',
          prior_results: [{ test_id: ids[4], value: '9.77', unit: 'g/L', verified_at: '2026-03-30T08:22:00Z' }],
        },
        nursing_notes: 'Hidden nursing note', allergies: ['Hidden drug'], problems: ['Hidden problem'],
        medications: ['Hidden prescription'], billing: 'Hidden invoice',
      });
    }
    if (address.pathname.endsWith(`/laboratory/orders/${ids[6]}`)) {
      return json({ ...order(), id: ids[6], patient_id: ids[7], specimens: [] });
    }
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
});

async function openResults({ clinician = false, inbox = false } = {}) {
  const token = clockToken({ ordinary: true });
  token.user.permissions.push('system.deployment_capabilities.view', 'laboratory.order.manage');
  token.user.features.push('laboratory');
  if (clinician) {
    token.user.permissions.push('clinical_documentation.view', 'clinical_documentation.manage', 'encounter.manage');
    token.user.features.push('encounters');
    token.user.patient_visibility.push('full_clinical');
  }
  await harness.replaceToken(token);
  render(
    <harness.Wrapper>
      <MemoryRouter initialEntries={[inbox ? '/inbox?tab=results' : '/laboratory/results']}>
        <LabResultsPage tabParam={inbox ? 'resultsView' : undefined} />
        <NavigationProbe />
      </MemoryRouter>
    </harness.Wrapper>
  );
  await screen.findByRole('button', { name: 'Go to next page' });
}

afterEach(() => {
  cleanup();
  harness.dispose();
  vi.useRealTimers();
});

it('keeps patient searches focused from page two, omits stale results while waiting and submits one private page-one query', async () => {
  await openResults();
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
  await openResults();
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

it('preserves the Inbox results tab while changing and clearing its result filter', async () => {
  await openResults({ clinician: true, inbox: true });
  fireEvent.mouseDown(screen.getByRole('tab', { name: /Critical/ }), { button: 0 });
  await screen.findByText('1 critical');
  expect(screen.getByTestId('navigation')).toHaveTextContent('tab=results&resultsView=critical');
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await screen.findByRole('button', { name: 'Go to next page' });
  expect(screen.getByTestId('navigation')).toHaveTextContent(/^private\?tab=results$/);
});

it('keeps the patient visible without a Chronicle link for laboratory-only access', async () => {
  await openResults();
  expect(harness.model.user.role).toBe('lab_technician');
  expect(details).toHaveLength(0);
  fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]);
  expect(screen.getAllByText('MRN: SYNTHETIC-28')).toHaveLength(2);
  const context = await screen.findByRole('region', { name: 'Patient and specimen context' });
  expect(context).toHaveTextContent('Synthetic queue identity');
  expect(context).toHaveTextContent('23 years at order');
  expect(context).toHaveTextContent('DOB 2002-06-15');
  expect(context).toHaveTextContent('Sex female');
  expect(context).toHaveTextContent('Synthetic ward · Bed S-09');
  expect(context).toHaveTextContent('Synthetic requester');
  expect(context).toHaveTextContent('STAT');
  expect(context).toHaveTextContent('Synthetic specimen indication');
  expect(context).toHaveTextContent('Collected');
  expect(context).toHaveTextContent(ids[2]);
  expect(screen.getByText('9.77 g/L').closest('tr')).toHaveTextContent('First test');
  expect(screen.getByText('9.77 g/L').parentElement.querySelector('time')).toHaveAttribute('datetime', '2026-03-30T08:22:00Z');
  expect(screen.queryByRole('link', { name: 'MRN: SYNTHETIC-28' })).not.toBeInTheDocument();
  expect(document.querySelector('a[href*="/chronicle"]')).toBeNull();
  expect(document.body).not.toHaveTextContent('Hidden');
  expect(reads).toHaveLength(1);
  expect(details).toHaveLength(1);
  const surfaces = JSON.stringify([harness.fetchMock.mock.calls.map(([url]) => url),
    harness.model.client.getQueryCache().getAll().map(query => query.queryKey),
    document.title, screen.getByTestId('navigation').textContent]);
  expect(decodeURIComponent(surfaces)).not.toMatch(/Synthetic queue identity|2002-06-15|Synthetic specimen indication|SYNTHETIC-28|9\.77|S-09/);
});

it('links directly to the selected authorized Chronicle without carrying result filters', async () => {
  await openResults({ clinician: true });
  fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]);
  expect(screen.getByRole('link', { name: 'MRN: SYNTHETIC-28' })).toHaveAttribute('href', `/patients/${ids[1]}/chronicle`);
  expect(reads).toHaveLength(1);
});

it('opens results immediately after their own order and keeps other orders independent', async () => {
  await openResults();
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

it('omits a redundant Verify All only when the whole-order rule confirms no pending results', async () => {
  await openResults();
  const [first, second] = screen.getAllByRole('button', { name: 'Details' });
  expect(first.closest('[role=row]')).not.toHaveTextContent('Verify All');
  expect(second.closest('[role=row]')).toHaveTextContent('Verify All');
  fireEvent.click(first);
  expect(first.closest('[role=row]').nextElementSibling).toHaveTextContent('Verify All');
});
