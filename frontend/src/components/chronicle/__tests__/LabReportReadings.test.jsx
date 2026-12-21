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

it('shows one text report as labelled readings in both views without an extra popup', () => {
  const view = render(<LatestInvestigations results={[blood]} />);
  expect(screen.getByText('7.3 ×10⁹/L')).toBeVisible();
  expect(screen.getByText('Critical')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Full Blood Count/ })).toBeNull();
  view.rerender(<LabResultContent result={blood} />);
  for (const text of ['Hb', '13.2 g/dL', 'WBC', '7.3 ×10⁹/L', 'platelets', '250 ×10⁹/L']) {
    expect(screen.getByText(text)).toBeVisible();
  }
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

it('groups recorded members across a cursor boundary and retains per-result warnings without a definition disclosure', () => {
  const first = lab('First');
  const second = lab('Second', { is_critical: true });
  const rows = timelineRows(pages([first], [first, second]));
  expect(rows).toHaveLength(1);
  render(<LabResultContent result={rows[0].data} />);
  const group = screen.getByRole('region', { name: 'Recorded group' });
  expect(group).toHaveTextContent('First');
  expect(group).toHaveTextContent('Second');
  expect(group).toHaveTextContent('Critical');
  expect(within(group).getAllByText(/Reported/)).toHaveLength(1);
  expect(screen.queryByText('Definition recorded with order')).toBeNull();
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

const longReport = {
  ...blood, unit: 'summary', specimen_type: 'blood', ordered_definition: captured(),
  value: blood.value + ', RBC 4.5 ×10¹²/L, Hct 40 %, MCV 85 fL, MCH 30 pg, MCHC 34 g/dL, RDW 14 %, Neutrophils 55 %, Lymphocytes 32 %, Monocytes 9 %, Eosinophils 4 %',
};

it.each(['sidebar', 'timeline'])('opens a 13-reading report from the %s only when there is more to show', source => {
  render(source === 'sidebar' ? <LatestInvestigations results={[longReport]} /> : <LabResultContent result={longReport} />);
  expect(screen.getByText('RBC')).toBeVisible();
  expect(screen.queryByText('Eosinophils')).toBeNull();
  expect(screen.queryByText('blood')).toBeNull();
  const trigger = screen.getByRole('button', { name: /View all 13 readings/ });
  fireEvent.click(trigger);
  const panel = screen.getByRole('dialog', { name: 'Full Blood Count' });
  expect(panel.querySelectorAll('.lab-report-reading')).toHaveLength(13);
  expect(within(panel).getByText('Eosinophils')).toBeVisible();
  expect(within(panel).getByText('4 %')).toBeVisible();
  expect(panel).not.toHaveTextContent(/specimen|catalog|summary|order details|Hb 13.2 g\/dL,/i);
  expect(panel).not.toHaveTextContent(captured().code);
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['sidebar', 'timeline'])('keeps late critical results visible in the %s preview', source => {
  const entries = Array.from({ length: 7 }, (_, i) => lab('Test ' + i, { is_critical: i === 6 }));
  const results = entries.map(({ id, data }) => ({ ...data, id, name: data.test_name }));
  render(source === 'sidebar' ? <LatestInvestigations results={results} /> : <LabResultContent result={timelineRows(pages(entries))[0].data} />);
  expect(screen.getByText('Critical')).toBeVisible();
  expect(screen.getByText('Test 6')).toBeVisible();
  expect(screen.queryByText('Test 4')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /View all 7 readings/ }));
  const panel = screen.getByRole('dialog');
  for (const row of results) expect(within(panel).getByText(row.name)).toBeVisible();
});

it('leaves short urinalysis reports and single results inline without order metadata or summary units', () => {
  render(<LatestInvestigations results={[
    { ...blood, name: 'Urinalysis', value: 'Protein negative, blood negative, glucose trace', unit: 'summary', ordered_definition: captured() },
    { id: 'b', name: 'Creatinine', value: '85', unit: 'µmol/L', ordered_definition: captured() },
  ]} />);
  expect(screen.getByText('trace')).toBeVisible();
  expect(screen.getByText('µmol/L')).toBeVisible();
  expect(screen.queryByText(/summary|order details/i)).toBeNull();
  expect(screen.queryByRole('button', { name: /Urinalysis|Creatinine|View all/ })).toBeNull();
});

it('finds the final index in a large report and clears the filter without closing the panel', () => {
  const value = Array.from({ length: 300 }, (_, i) => `Reading ${i + 1}: ${i} mg/L`).join('; ');
  render(<LabResultContent result={{ ...blood, value }} />);
  fireEvent.click(screen.getByRole('button', { name: /View all 300/ }));
  const panel = screen.getByRole('dialog');
  const search = within(panel).getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'reading 300' } });
  expect(within(panel).getByText('299 mg/L')).toBeVisible();
  expect(within(panel).getByRole('status')).toHaveTextContent('1 of 300');
  fireEvent.change(search, { target: { value: 'no such index' } });
  expect(within(panel).getByText('No matching readings.')).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  expect(within(panel).getByRole('status')).toHaveTextContent('300 of 300');
});
