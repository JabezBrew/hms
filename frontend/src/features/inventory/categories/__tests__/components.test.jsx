import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { CategoryCurrent } from '../components/CategoryCurrent';
import { CategoryDirectoryTable } from '../components/CategoryDirectoryTable';
import { CategoryHistory } from '../components/CategoryHistory';
import { category, historyId, listItem, parent, parentId, stamp } from './fixtures';
afterEach(cleanup);
it('keeps category rows in server order and opens exact detail by keyboard', async () => {
  const child = { ...category, parent_id: parentId };
  const onView = vi.fn();
  const user = userEvent.setup();
  render(<CategoryDirectoryTable rows={[listItem(child), listItem(parent)]} onView={onView} />);

  const grid = within(screen.getByRole('grid', { name: 'Inventory categories' }));
  expect(grid.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Category', 'Direct parent', 'Status', 'Actions']);
  const [childHeader, parentHeader] = grid.getAllByRole('rowheader');
  expect(childHeader).toHaveTextContent(child.name);
  expect(parentHeader).toHaveTextContent(parent.name);
  expect(grid.getByText('Recorded direct parent')).toBeInTheDocument();
  expect(grid.queryByText(parentId)).not.toBeInTheDocument();

  await user.tab();
  await user.keyboard('{ArrowRight>4}');
  expect(grid.getByRole('button', { name: `View category details for ${child.name}` })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(onView).toHaveBeenCalledExactlyOnceWith(child.id);
});
it('renders exact historical metadata and retained unavailable parent without foreign labels or an actionable manager control for readers', () => {
  const value = { ...category, code: '', name: 'x'.repeat(121), description: '  raw\ntext  ', parent_id: parentId, parent: null };
  render(<CategoryCurrent category={value} eligibility={{ lifecycle_blocked_by: 'item_reference', parent_unavailable: true }} access={{ canManage: false, canWrite: false }} onAction={vi.fn()} />);
  expect(screen.getAllByText(value.name).length).toBeGreaterThan(0); expect(screen.getByText('raw text', { exact: false })).toHaveTextContent('raw text');
  expect(screen.getByText(parentId)).toBeInTheDocument(); expect(screen.getByText('Recorded parent unavailable')).toBeInTheDocument(); expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
it.each(['item_reference', 'child_reference'])('blocks lifecycle for %s while leaving metadata correction available', blocker => {
  render(<CategoryCurrent category={category} eligibility={{ lifecycle_blocked_by: blocker, parent_unavailable: false }} access={{ canManage: true, canWrite: true }} onAction={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Correct category details' })).toBeEnabled(); expect(screen.getByRole('button', { name: 'Review category retirement' })).toBeDisabled();
});
it('renders only history flags and revisions without description snapshots, actor or reason content', () => {
  render(<CategoryHistory rows={[{ id: historyId, action: 'correct', recorded_at: stamp, before_version: 1, after_version: 2, name_changed: false, description_changed: true, parent_changed: false, active_changed: false }]} />);
  expect(screen.getByText('Description changed')).toBeInTheDocument(); expect(screen.getByText('Before revision')).toBeInTheDocument(); expect(screen.getByText('Recorded revision')).toBeInTheDocument(); expect(screen.queryByText(/recorded by/i)).not.toBeInTheDocument(); expect(screen.queryByText('Empty text')).not.toBeInTheDocument();
});

it('keeps the category revision visible while long reference details expand on demand', async () => {
  const user = userEvent.setup();
  render(<CategoryCurrent category={category} eligibility={{}} access={{ canManage: false }} />);
  expect(screen.getByText('Revision 1', { exact: false })).toBeVisible();
  expect(screen.getByText(category.id)).not.toBeVisible();
  await user.click(screen.getByText('Reference and dates'));
  expect(screen.getByText(category.id)).toBeVisible();
  expect(screen.getByText(category.created_at)).toBeVisible();
});
