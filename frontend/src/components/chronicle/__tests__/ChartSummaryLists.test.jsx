import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ActiveRegimens, CompactProblemsList, LatestInvestigations } from '../ChartSummaryLists';

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));

it('distinguishes orders from regimen counts and flags possible overlap', () => {
  const history = vi.fn();
  const add = vi.fn();
  render(<ActiveRegimens medications={[{ id: 'a', medication_name: 'Example', dose: '10 mg', route: 'oral', frequency: 'daily', order_count: 13, possible_overlap: true, regimen_total: 6 }]} onHistory={history} onAdd={add} />);
  expect(screen.getByText('1 of 6')).toBeVisible();
  expect(screen.getAllByText('Example')).toHaveLength(1);
  expect(screen.getByText('13 active orders')).toBeVisible();
  expect(screen.getByText('Possible overlap')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Prescribe medication' }));
  expect(add).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Active Medications history' }));
  expect(history).toHaveBeenCalledOnce();
});

it('keeps captured panels order-specific and reveals prior values with their own units on demand', () => {
  const history = vi.fn();
  const orderLabs = vi.fn();
  const base = { order_id: 'one', panels: [{ id: 'p', name: 'Panel' }], status: 'verified', verified_at: '2026-01-01T10:00:00Z' };
  render(<LatestInvestigations onHistory={history} onAdd={orderLabs} results={[
    { ...base, id: 'a', name: 'Test A', value: '5', unit: 'mg/L', is_critical: true, previous: [{ value: '2', unit: 'mg/dL', status: 'corrected', verified_at: '2025-01-01T10:00:00Z' }] },
    { ...base, id: 'b', name: 'Test B', value: 'Negative' },
    { ...base, id: 'c', name: 'Test C', value: 'Pending', order_id: 'two' },
  ]} />);
  expect(screen.getAllByText('Panel')).toHaveLength(2);
  expect(screen.getByText('Critical')).toBeVisible();
  expect(screen.getByText('Critical').querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  expect(screen.getByText('1 prior')).toBeVisible();
  expect(screen.getByText('Test A').closest('.chart-lab-row')).toHaveTextContent('5 mg/L');
  expect(screen.queryByText('mg/dL')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Test A.*prior/ }));
  const historyRow = screen.getByText('Test A').closest('.chart-lab-row');
  expect(historyRow).toHaveTextContent('2 mg/dL');
  expect(historyRow).not.toHaveTextContent('vs prior');
  expect(screen.getByText(/Corrected/)).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Test A.*prior/ }));
  expect(screen.queryByText('mg/dL')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Order labs' }));
  expect(orderLabs).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Recent Labs history' }));
  expect(history).toHaveBeenCalledOnce();
});

it('plots only comparable, released numeric readings and shows factual delta inline', () => {
  const ordered_definition = {
    state: 'captured',
    code: 'EX',
    name: 'Example',
    category: 'chemistry',
    catalog_version: '1',
    specimen_type: 'blood',
    result_unit: 'mg/L',
    captured_at: '2026-01-01T09:00:00Z',
  };
  const prior = { ordered_definition, status: 'verified', verified_at: '2025-01-01T10:00:00Z', value: '2', unit: 'mg/L' };
  const latest = { ...prior, id: 'a', name: 'Example', verified_at: '2026-01-01T10:00:00Z', value: '5' };
  const chart = overrides => <LatestInvestigations results={[{ ...latest, previous: [{ ...prior, ...overrides }] }]} />;
  const { container, rerender } = render(chart({}));
  expect(container.querySelector('polyline')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Example.*prior/ }));
  expect(screen.getByText('Example').closest('.chart-lab-row')).toHaveTextContent('+3 mg/L vs prior');
  fireEvent.click(screen.getByRole('button', { name: /Example.*prior/ }));
  for (const [value, priorValue, expected] of [
    ['12', '2', '+10'],
    ['1.0002', '1.0003', '−0.0001'],
    ['0.10', '-0.2', '+0.3'],
  ]) {
    rerender(<LatestInvestigations results={[{ ...latest, value, previous: [{ ...prior, value: priorValue }] }]} />);
    fireEvent.click(screen.getByRole('button', { name: /Example.*prior/ }));
    expect(screen.getByText('Example').closest('.chart-lab-row')).toHaveTextContent(`${expected} mg/L vs prior`);
    fireEvent.click(screen.getByRole('button', { name: /Example.*prior/ }));
  }
  for (const change of [{ unit: 'mg/dL' }, { status: 'preliminary' }, { value: '<2' }, { ordered_definition: { ...ordered_definition, catalog_version: '2' } }]) {
    rerender(chart(change));
    expect(container.querySelector('polyline')).not.toBeInTheDocument();
  }
});

it('names icon-only history and pairs abnormal readings with visible warning text', () => {
  render(<LatestInvestigations onHistory={vi.fn()} results={[
    { id: 'example', name: 'Example', value: '9', is_abnormal: true, abnormal_direction: 'High' },
  ]} />);
  const history = screen.getByRole('button', { name: 'Recent Labs history' });
  history.querySelector('.chart-history-label').hidden = true;
  expect(history).toHaveAccessibleName('Recent Labs history');
  const warning = screen.getByText('High ↑');
  expect(warning).toBeVisible();
  expect(warning.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  expect(screen.getByText('Example').closest('.chart-lab-row')).toHaveTextContent('9');
});

it('supports collapsing non-empty sections while keeping empty sections concise', () => {
  const history = vi.fn();
  render(
    <CompactProblemsList
      onHistory={history}
      problems={[
        { id: 'p-1', name: 'Type 2 diabetes mellitus', status: 'active', is_chronic: true },
        { id: 'p-2', name: 'Hypertension', status: 'resolved', severity: 'high' },
      ]}
    />,
  );
  const toggle = screen.getByRole('button', { name: /^Problems\s*2$/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Type 2 diabetes mellitus')).toBeVisible();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('Type 2 diabetes mellitus')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Problems history' }));
  expect(history).toHaveBeenCalledOnce();
});
