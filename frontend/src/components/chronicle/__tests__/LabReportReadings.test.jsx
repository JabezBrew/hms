import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LatestInvestigations } from '../ChartSummaryLists';
import { LabResultContent } from '../TimelineEntryVitalsLabContent';
import { timelineRows } from '@/features/patients/chronicle/useChronicleTimelineViewModel';
import { captured } from '@/features/laboratory/ordered-definition/__tests__/fixtures';

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));

const stamp = '2026-12-01T09:00:00Z';
const blood = {
  id: 'demo', name: 'Full Blood Count', test_name: 'Full Blood Count',
  value: 'Hb 13.2 g/dL, WBC 7.3 ×10⁹/L, platelets 250 ×10⁹/L',
  verified_at: stamp, status: 'verified', is_critical: true,
};

it('shows one text report as labelled readings in both views and preserves its exact source in details', () => {
  const view = render(<LatestInvestigations results={[blood]} />);
  const button = screen.getByRole('button', { name: /Full Blood Count/ });
  expect(within(button).getByText('7.3 ×10⁹/L')).toBeVisible();
  expect(within(button).getByText('Critical')).toBeVisible();
  fireEvent.click(button);
  expect(screen.getByRole('dialog')).toHaveTextContent(blood.value);
  view.rerender(<LabResultContent result={blood} />);
  for (const text of ['Hb', '13.2 g/dL', 'WBC', '7.3 ×10⁹/L', 'platelets', '250 ×10⁹/L']) {
    expect(screen.getByText(text)).toBeVisible();
  }
  view.rerender(<LabResultContent result={blood} detail />);
  expect(screen.getByText(blood.value)).toBeVisible();
});

it.each([
  ['ALT 22 U/L; AST 29 U/L', '29 U/L'],
  ['Sodium: 138 mmol/L, Creatinine: 81 µmol/L', '81 µmol/L'],
  ['Protein negative, blood negative, glucose trace', 'trace'],
])('preserves the individual units or qualitative findings in %s', (value, expected) => {
  render(<LabResultContent result={{ test_name: 'Report', value }} />);
  expect(screen.getByText(expected)).toBeVisible();
});

it.each(['Hb 13.2 g/dL, review pending', 'Hb 13.2 g/dL, Hb 10 g/dL', 'Hb 13,2 g/dL, WBC 7 ×10⁹/L', 'Trace, repeat sample', '12.4'])(
  'keeps ambiguous or scalar text unchanged for %s', value => {
    render(<LabResultContent result={{ test_name: 'Report', value }} />);
    expect(screen.getByText(value)).toBeVisible();
  },
);

function lab(id, data = {}) {
  return {
    id, patient_id: 'one', encounter_id: 'visit', type: 'lab_result', occurred_at: stamp,
    data: {
      order_id: 'order', specimen_id: 'tube', test_id: id, test_name: id, value: '1',
      panels: [{ id: 'p', name: 'Recorded group' }], reported_at: stamp, verified_at: stamp,
      ordered_definition: captured({ code: id }), status: 'verified', ...data,
    },
  };
}
const pages = (...lists) => ({ pages: lists.map(results => ({ results })) });

it('groups recorded members across a cursor boundary and retains per-result warnings and definitions', () => {
  const first = lab('First');
  const second = lab('Second', { is_critical: true });
  const rows = timelineRows(pages([first], [first, second]));
  expect(rows).toHaveLength(1);
  const view = render(<LabResultContent result={rows[0].data} />);
  const group = screen.getByRole('region', { name: 'Recorded group' });
  expect(group).toHaveTextContent('First');
  expect(group).toHaveTextContent('Second');
  expect(group).toHaveTextContent('Critical');
  expect(within(group).getAllByText(/Reported/)).toHaveLength(1);
  expect(screen.queryByText('Definition recorded with order')).toBeNull();
  view.rerender(<LabResultContent result={rows[0].data} detail />);
  expect(screen.getAllByText('Definition recorded with order')).toHaveLength(2);
});

it('keeps different orders, specimens, encounters, days, repeated tests and standalone events separate', () => {
  const first = lab('First');
  for (const next of [
    lab('B', { order_id: 'two' }), lab('B', { specimen_id: 'other' }), lab('B', { panels: [] }),
    lab('B', { test_id: 'First' }), { ...lab('B'), patient_id: 'other' }, { ...lab('B'), encounter_id: 'two' },
    { ...lab('B'), occurred_at: '2026-11-27T11:00:00Z' },
  ]) expect(timelineRows(pages([first, next]))).toHaveLength(2);
  expect(timelineRows(pages([first, { id: 'x', type: 'problem' }, lab('B')]))).toHaveLength(3);
});
