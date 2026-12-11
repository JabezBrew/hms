import { render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';

import { OrderedPanelsDetails } from '../components/OrderedPanelsDetails';

it('shows retained panels and distinguishes explicit empty or unknown selections', () => {
  const { rerender } = render(<OrderedPanelsDetails selection={null} />);
  expect(screen.queryByRole('heading', { name: 'Panels ordered' })).not.toBeInTheDocument();

  rerender(<OrderedPanelsDetails selection={{ state: 'legacy_unknown' }} />);
  expect(screen.getByText('Historical panel selection unknown')).toBeVisible();
  expect(screen.queryByText('None selected')).not.toBeInTheDocument();

  rerender(<OrderedPanelsDetails selection={{ state: 'captured', panels: [] }} />);
  expect(screen.getByText('None selected')).toBeVisible();

  rerender(<OrderedPanelsDetails selection={{
    state: 'captured',
    panels: [
      { id: 'panel-a', name: 'Retained panel A', code: 'OLD-A', member_bits: '110' },
      { id: 'panel-b', name: 'Retained panel B', code: 'OLD-B', member_bits: '010' },
    ],
  }} />);
  const entries = screen.getAllByRole('listitem');
  expect(within(entries[0]).getByText('Retained panel A')).toBeVisible();
  expect(within(entries[0]).getByText('2 tests')).toBeVisible();
  expect(within(entries[1]).getByText('1 test')).toBeVisible();
});
