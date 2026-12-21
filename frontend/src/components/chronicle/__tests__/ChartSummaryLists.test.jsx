import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ActiveRegimens, LatestInvestigations } from '../ChartSummaryLists';

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));

it('distinguishes orders from regimen counts and flags possible overlap', () => {
  const history = vi.fn();
  render(<ActiveRegimens medications={[{ id: 'a', medication_name: 'Example', dose: '10 mg', route: 'oral', frequency: 'daily', order_count: 13, possible_overlap: true, regimen_total: 6 }]} onHistory={history} />);
  expect(screen.getByText('1 of 6')).toBeVisible();
  expect(screen.getAllByText('Example')).toHaveLength(1);
  expect(screen.getByText('13 active orders')).toBeVisible();
  expect(screen.getByText('Possible overlap')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Active Medications history' }));
  expect(history).toHaveBeenCalledOnce();
});

it('keeps captured panels order-specific and reveals prior values with their own units on demand', () => {
  const history = vi.fn();
  const base = { order_id: 'one', panels: [{ id: 'p', name: 'Panel' }], status: 'verified', verified_at: '2026-01-01T10:00:00Z' };
  render(<LatestInvestigations onHistory={history} results={[
    { ...base, id: 'a', name: 'Test A', value: '5', unit: 'mg/L', is_critical: true, previous: [{ value: '2', unit: 'mg/dL', status: 'corrected', verified_at: '2025-01-01T10:00:00Z' }] },
    { ...base, id: 'b', name: 'Test B', value: 'Negative' },
    { ...base, id: 'c', name: 'Test C', value: 'Pending', order_id: 'two' },
  ]} />);
  expect(screen.getAllByText('Panel')).toHaveLength(2);
  expect(screen.getByText('Critical')).toBeVisible();
  expect(screen.getByText('Test A').closest('.chart-lab-row')).toHaveTextContent('5 mg/L');
  expect(screen.queryByText('mg/dL')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Test A.*prior/ }));
  expect(screen.getByText('Test A').closest('.chart-lab-row')).toHaveTextContent('2 mg/dL');
  expect(screen.getByText(/Corrected/)).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Test A.*prior/ }));
  expect(screen.queryByText('mg/dL')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Recent Labs history' }));
  expect(history).toHaveBeenCalledOnce();
});

it('plots only comparable, released numeric readings', () => {
  const ordered_definition = { state: 'captured', code: 'EX', catalog_version: '1', specimen_type: 'blood' };
  const prior = { ordered_definition, status: 'verified', verified_at: '2025-01-01T10:00:00Z', value: '2', unit: 'mg/L' };
  const latest = { ...prior, id: 'a', name: 'Example', verified_at: '2026-01-01T10:00:00Z', value: '5' };
  const chart = overrides => <LatestInvestigations results={[{ ...latest, previous: [{ ...prior, ...overrides }] }]} />;
  const { container, rerender } = render(chart({}));
  expect(container.querySelector('polyline')).toBeInTheDocument();
  for (const change of [{ unit: 'mg/dL' }, { status: 'preliminary' }, { value: '<2' }, { ordered_definition: { ...ordered_definition, catalog_version: '2' } }]) {
    rerender(chart(change));
    expect(container.querySelector('polyline')).not.toBeInTheDocument();
  }
});
