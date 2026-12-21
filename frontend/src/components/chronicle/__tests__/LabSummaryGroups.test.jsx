import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LatestInvestigations } from '../ChartSummaryLists';

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));

const panel = { id: 'cbc', name: 'Complete blood count' };
const other = { id: 'other', name: 'Other panel' };
const result = (id, changes) => ({
  id, name: id, value: '7', unit: 'u', status: 'verified', verified_at: '2026-12-17T12:00:00Z',
  panels: [panel], order_id: 'one', ...changes,
});

it('distinguishes a partial panel from standalone tests and repeat orders without hiding warnings', () => {
  render(<LatestInvestigations results={[
    result('Haemoglobin'), result('Glucose', { panels: [] }),
    result('Platelets', { is_critical: true }), result('White cells', { order_id: 'two' }),
  ]} />);
  const [first, repeat] = screen.getAllByRole('region', { name: panel.name });
  expect(within(first).getByText(/2 shown/)).toBeVisible();
  expect(within(first).getByText('Critical')).toBeVisible();
  expect(within(first).getAllByRole('button')).toHaveLength(2);
  expect(within(repeat).getByText(/1 shown/)).toBeVisible();
  expect(within(repeat).getByText('White cells')).toBeVisible();
  expect(screen.getByText('Glucose').closest('.lab-summary-panel')).toBeNull();
});

it('shows shared results once, retaining each date when days differ', () => {
  render(<LatestInvestigations results={[
    result('First', { panels: [panel, other] }),
    result('Second', { panels: [other, panel], verified_at: '2026-12-16T12:00:00Z' }),
  ]} />);
  const group = screen.getByRole('region', { name: /Complete blood count.*Other panel/ });
  expect(within(group).getByText(/Shared across panels/)).toBeVisible();
  expect(within(group).getAllByRole('button')).toHaveLength(2);
  expect(group.querySelectorAll('time')).toHaveLength(2);
});

it('never joins readings on a panel name or a missing order identifier', () => {
  render(<LatestInvestigations results={[
    result('First', { order_id: null }), result('Second', { order_id: null }),
    result('Third'), result('Fourth', { panels: [{ ...panel, id: 'different' }] }),
  ]} />);
  expect(screen.getAllByRole('region', { name: panel.name })).toHaveLength(4);
});
