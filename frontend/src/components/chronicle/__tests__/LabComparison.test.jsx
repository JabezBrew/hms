import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { LabComparisonButton, LabComparisonProvider } from '../LabComparison';
import { comparisonReports, comparisonRows, differentDefinitions } from '../labComparisonModel';

const history = vi.hoisted(() => vi.fn());
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatientChronicleTimeline: history }));

function event(id, value, extra = {}) {
  const data = {
    test_id: 'count', test_name: 'Blood count', value, status: 'verified',
    verified_at: '2026-10-' + id + 'T09:15:00Z', ...extra,
  };
  return { id, patient_id: 'p', type: 'lab_result', data };
}
const latest = event('15', 'Hb 12 g/dL, WBC 7 ×10⁹/L, platelets 220 ×10⁹/L');
const middle = event('12', 'WBC 8 ×10⁹/L, Hb 11 g/dL', { status: 'corrected' });
const earliest = event('10', 'Hb 10 g/dL, WBC 9 ×10⁹/L, platelets 205 ×10⁹/L', { is_critical: true });
const entries = [latest, middle, earliest];

beforeEach(() => {
  history.mockReset().mockReturnValue({ data: { pages: [{ results: entries }] } });
});

function chart(items = entries, labs = [], patientId = 'p') {
  return (
    <LabComparisonProvider patientId={patientId} labs={labs} entries={items}>
      {items.map(entry => <LabComparisonButton key={entry.id} entry={entry} />)}
    </LabComparisonProvider>
  );
}

it('links each report to the same aligned comparison across visits, on demand only', async () => {
  const user = userEvent.setup();
  render(chart());
  expect(history).not.toHaveBeenCalled();
  const buttons = screen.getAllByRole('button', { name: 'Compare Blood count' });
  expect(buttons).toHaveLength(3);
  for (const [index, button] of buttons.entries()) {
    await user.click(button);
    expect(history.mock.calls.at(-1)[0]).toBe('p');
    expect(history.mock.calls.at(-1)[1]).toEqual({ type: 'labs', limit: 50, fullClinical: expect.any(Boolean) });
    const dialog = within(screen.getByRole('dialog'));
    const columns = dialog.getAllByRole('columnheader');
    expect(columns).toHaveLength(4);
    expect(columns[index + 1]).toHaveTextContent('Selected');
    expect(columns[2]).toHaveTextContent('Corrected');
    expect(columns[3]).toHaveTextContent('Critical');
    expect(dialog.getByRole('row', { name: /Hb/ })).toHaveTextContent('12 g/dL11 g/dL10 g/dL');
    expect(dialog.getByRole('row', { name: /platelets/ })).toHaveTextContent('220 ×10⁹/L—205 ×10⁹/L');
    await user.keyboard('{Escape}');
    expect(button).toHaveFocus();
  }
});

it('removes the comparison when the patient changes, and hides known singletons or preliminary tests', async () => {
  const view = render(chart([latest], [{ ...latest.data, id: latest.id, previous: [] }]));
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(chart([event('12', '1', { status: 'entered' })]));
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(chart());
  await userEvent.click(screen.getAllByRole('button')[0]);
  view.rerender(chart(entries, [], 'other'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('does not mix same-name tests, patients, unavailable observations or cursor overlap', () => {
  const other = { ...event('16', 'other patient'), patient_id: 'other' };
  const pages = [
    { results: [latest, other, event('14', 'other test', { test_id: 'other' }), middle] },
    { results: [middle, event('13', 'preliminary', { verified_at: null }), earliest] },
  ];
  const reports = comparisonReports(middle, pages, 'p');
  expect(reports.map(item => item.id)).toEqual(['15', '12', '10']);
  expect(reports.filter(item => item.selected)).toHaveLength(1);
});

it('keeps the older anchor while paging and respects a withdrawn release', () => {
  const page = { results: [latest], has_next: true };
  expect(comparisonReports(earliest, [page], 'p')).toHaveLength(2);
  page.results.push(event('10', null, { status: 'entered' }));
  expect(comparisonReports(earliest, [page], 'p')).toHaveLength(1);
});

it('combines members by recorded panel and specimen, retaining each original unit', () => {
  const panels = [{ id: 'renal', name: 'Renal' }];
  const group = { panels, order_id: 'order', specimen_id: 'one', unit: 'mmol/L' };
  const first = event('18', '1', group);
  const second = event('17', '2', { ...group, test_id: 'two', test_name: 'Other' });
  const prior = event('14', '3', { ...group, specimen_id: 'earlier', unit: 'mg/L' });
  const selected = { type: 'lab_result', data: { panelReadings: [{ ...first.data, id: first.id }] } };
  const reports = comparisonReports(selected, [{ results: [first, second, prior, middle] }], 'p');
  expect(reports).toHaveLength(2);
  expect(reports[0].tests.size).toBe(2);
  expect(differentDefinitions(reports)).toBe(true);
  expect([...comparisonRows(reports)[0].cells.values()].map(item => item.value)).toEqual(['1 mmol/L', '3 mg/L']);
});

it('pages whole dates and offers earlier pages without changing the timeline', async () => {
  const user = userEvent.setup();
  const fetchNextPage = vi.fn();
  const results = [...entries, event('09', 'Hb 9 g/dL, WBC 6 ×10⁹/L')];
  history.mockReturnValue({ data: { pages: [{ results }] }, hasNextPage: true, fetchNextPage });
  render(chart(results));
  await user.click(screen.getAllByRole('button')[3]);
  expect(screen.getByText('Selected')).toBeVisible();
  expect(screen.getByText('9 g/dL')).toBeVisible();
  expect(screen.getAllByRole('rowheader')[0]).toHaveTextContent('Hb');
  await user.click(screen.getByRole('button', { name: /Newer/ }));
  expect(screen.getByText('12 g/dL')).toBeVisible();
  expect(screen.queryByText('9 g/dL')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Check older labs' }));
  expect(fetchNextPage).toHaveBeenCalledOnce();
});

it('keeps the shared lab window independent of observation details and the editor', async () => {
  const user = userEvent.setup();
  const { default: NoteDetailModal } = await import('../NoteDetailModal');
  render(<div className="chronicle-record">
    <textarea aria-label="Draft" />
    <NoteDetailModal open entry={{ title: 'Observations', type: 'vitals', data: { heart_rate: 72 } }} onOpenChange={vi.fn()} />
    {chart()}
  </div>);
  const observations = screen.getByRole('dialog', { name: 'Observations' });
  const [first, second] = screen.getAllByRole('button', { name: 'Compare Blood count' });
  await user.click(first);
  const lab = screen.getByRole('dialog', { name: 'Blood count' });
  expect(lab.parentElement).toBe(observations.parentElement);
  expect(lab).not.toHaveAttribute('aria-modal', 'true');
  expect(within(lab).getByRole('button', { name: 'Move window' })).toBeVisible();
  expect(within(lab).getByRole('button', { name: 'Resize window' })).toBeVisible();
  const slot = observations.style.getPropertyValue('--reader-slot');
  expect(lab.style.getPropertyValue('--reader-slot')).not.toBe(slot);
  await user.click(within(lab).getByRole('button', { name: 'Minimize window' }));
  expect(within(lab).queryByRole('table')).toBeNull();
  const draft = screen.getByRole('textbox', { name: 'Draft' });
  await user.type(draft, 'Review pending{Escape}');
  expect(lab).toBeVisible();
  await user.click(within(lab).getByRole('button', { name: 'Restore window' }));
  expect(within(lab).getByRole('table')).toBeVisible();
  await user.click(second);
  const trends = screen.getAllByRole('dialog', { name: 'Blood count' });
  expect(trends).toHaveLength(2);
  expect(trends[0]).toBe(lab);
  expect(within(lab).getAllByRole('columnheader')[1]).toHaveTextContent('Selected');
  expect(within(trends[1]).getAllByRole('columnheader')[2]).toHaveTextContent('Selected');
  await user.click(within(lab).getByRole('button', { name: 'Minimize window' }));
  await user.click(first);
  expect(within(lab).getByRole('table')).toBeVisible();
  expect(screen.getAllByRole('dialog')).toHaveLength(3);
  await user.keyboard('{Escape}');
  expect(first).toHaveFocus();
  expect(trends[1]).toBeVisible();
  await user.click(within(trends[1]).getByRole('button', { name: 'Close' }));
  expect(second).toHaveFocus();
  expect(observations).toBeVisible();
  expect(observations.style.getPropertyValue('--reader-slot')).toBe(slot);
  expect(draft).toHaveValue('Review pending');
});
