import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { StorageLocationDirectoryTable } from '../components/StorageLocationDirectoryTable';
import { location, otherId } from './fixtures';

afterEach(cleanup);

const inactive = { ...location, id: otherId, code: 'SECONDARY', name: 'Secondary location', is_active: false };
const rows = [location, inactive];

it('navigates named rows and opens the correct management action by keyboard', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(<StorageLocationDirectoryTable rows={rows} canManage onSelect={onSelect} />);

  const grid = within(screen.getByRole('grid', { name: 'Storage locations' }));
  const second = grid.getByRole('rowheader', { name: /^Secondary location/ }).closest('tr');
  const rename = within(second).getByRole('button', { name: 'Rename Secondary location' });
  await user.tab();
  await user.keyboard('{ArrowDown}');
  expect(second).toContainElement(document.activeElement);
  for (let attempt = 0; attempt < 4 && document.activeElement !== rename; attempt++) await user.tab();
  expect(rename).toHaveFocus();
  await user.keyboard('{Enter}');

  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ action: 'rename', location: inactive });
  expect(grid.queryByRole('row', { selected: true })).not.toBeInTheDocument();
});

it('updates management controls on the same server rows while preserving permitted stock navigation', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  const onStock = vi.fn();
  const props = { rows, onSelect, onStock };
  const { rerender } = render(<StorageLocationDirectoryTable {...props} canManage />);

  expect(screen.getByRole('button', { name: `Retire ${location.name}` })).toBeEnabled();
  expect(screen.getByRole('button', { name: `Reactivate ${inactive.name}` })).toBeEnabled();
  rerender(<StorageLocationDirectoryTable {...props} canManage disabled />);
  expect(screen.getByRole('button', { name: `Retire ${location.name}` })).toBeDisabled();
  expect(screen.getByRole('button', { name: `Reactivate ${inactive.name}` })).toBeDisabled();

  rerender(<StorageLocationDirectoryTable {...props} canManage={false} />);
  expect(screen.queryByRole('button', { name: /^Rename/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: `View stock at ${inactive.name}` })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: `View stock at ${location.name}` }));
  expect(onStock).toHaveBeenCalledExactlyOnceWith(location.id);
  expect(onSelect).not.toHaveBeenCalled();
});
