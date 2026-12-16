import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import PatientChronicleListPage from '@/features/patients/pages/PatientChronicleListPage';
import WardBoardPage from '@/features/ward-board/pages/WardBoardPage';

vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime: () => false }));

let harness;
afterEach(() => { cleanup(); harness?.dispose(); });

function page(name, hasNext = false) {
  return json([{
    id: 'row', patient_id: 'row', admission_id: 'admission',
    display_name: name, patient_display_name: name, record_status: 'registered',
    ward_id: 'ward-a', ward_name: 'Unit',
  }], { limit: 25, has_next: hasNext, next_cursor: hasNext ? 'second-page' : null });
}

describe.each([
  ['directory', PatientChronicleListPage, '/patients', /Search by name/i],
  ['ward board', WardBoardPage, '/ward-board?ward=ward-a', /Search ward board/i],
])('%s search', (_label, Page, route, inputName) => {
  it('skips the old page-one read and keeps focus while superseding a slow search', async () => {
    const requests = [];
    const slow = Promise.withResolvers();
    harness = await createClockHarness((url, options) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/my-board-context')) return json({ assigned_wards: [] });
      const search = pathname.endsWith('/search');
      requests.push({ search, signal: options.signal });
      if (search) return requests.filter(item => item.search).length === 1 ? slow.promise : page('Latest result');
      return searchParams.has('cursor') ? page('Second result') : page('First result', true);
    });
    render(<harness.Wrapper><MemoryRouter initialEntries={[route]}><Page /></MemoryRouter></harness.Wrapper>);
    await screen.findByText('First result', {}, { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: /Go to next page/i }));
    await screen.findByText('Second result');
    // Model page one going stale while staff review page two.
    await act(async () => harness.model.client.invalidateQueries({ type: 'inactive', refetchType: 'none' }));

    const input = screen.getByLabelText(inputName);
    input.focus();
    fireEvent.change(input, { target: { value: 'slow' } });
    expect(screen.getByText('Second result').closest('[inert]')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Refresh (ward board|patient list)/i })).toBeDisabled();
    await waitFor(() => expect(requests.some(item => item.search)).toBe(true), { timeout: 3000 });
    expect(requests.map(item => item.search)).toEqual([false, false, true]);
    expect(screen.queryByText('Second result')).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    const pending = requests[2].signal;
    expect(pending.aborted).toBe(false);

    fireEvent.change(input, { target: { value: 'latest' } });
    expect(pending.aborted).toBe(true);
    expect(requests).toHaveLength(3);
    await screen.findByText('Latest result', {}, { timeout: 3000 });
    expect(requests.map(item => item.search)).toEqual([false, false, true, true]);
    await act(async () => { slow.resolve(page('Superseded result')); });
    expect(screen.queryByText('Superseded result')).not.toBeInTheDocument();
    expect(screen.getByText('Latest result')).toBeInTheDocument();
    expect(input).toHaveFocus();
  });
});
