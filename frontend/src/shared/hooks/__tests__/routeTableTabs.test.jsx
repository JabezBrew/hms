import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { useRouteTableState } from '../useRouteTableState';
import { useUrlEnumParam } from '../useUrlEnumParam';

function TableTabs() {
  const [table, setTable, tableNavigation] = useRouteTableState('table', { page: 1 });
  const [tab, setTab] = useUrlEnumParam({
    param: 'tab',
    values: ['all', 'critical'],
    defaultValue: 'all',
    resetParams: ['page'],
  });

  return (
    <>
      <output>{tab} page {table.page}</output>
      <button onClick={() => setTab('critical', tableNavigation({ page: 1 }))}>Critical</button>
      <button onClick={() => setTab('all', tableNavigation({ page: 1, filter: '' }))}>Clear</button>
      <button onClick={() => setTab('unknown', tableNavigation({ page: 1 }))}>Invalid</button>
      <button onClick={() => setTable(prev => ({ ...prev, page: prev.page + 1 }))}>Next</button>
    </>
  );
}

function renderTable() {
  const router = createMemoryRouter([{ path: '/list', element: <TableTabs /> }], {
    initialEntries: [{
      pathname: '/list',
      search: '?sort=asc&page=3',
      state: { source: 'dashboard', table: { page: 3, filter: 'local-only' } },
    }],
  });
  const navigation = vi.fn();
  router.subscribe(navigation);
  render(<RouterProvider router={router} />);
  return { router, navigation };
}

describe('URL tabs with route table state', () => {
  it('pushes the tab and page reset together without exposing private filters', async () => {
    const { router, navigation } = renderTable();
    fireEvent.click(screen.getByText('Critical'));
    await screen.findByText('critical page 1');
    expect(navigation).toHaveBeenCalledTimes(1);
    expect(router.state.historyAction).toBe('PUSH');
    expect(router.state.location).toMatchObject({
      search: '?sort=asc&tab=critical',
      state: { source: 'dashboard', table: { page: 1, filter: 'local-only' } },
    });

    fireEvent.click(screen.getByText('Next'));
    await screen.findByText('critical page 2');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(router.state.location.search).toBe('?sort=asc&tab=critical');

    navigation.mockClear();
    fireEvent.click(screen.getByText('Clear'));
    await screen.findByText('all page 1');
    expect(navigation).toHaveBeenCalledTimes(1);
    expect(router.state.location).toMatchObject({
      search: '?sort=asc',
      state: { source: 'dashboard', table: { page: 1, filter: '' } },
    });
  });

  it('ignores an unknown tab without applying its table update', async () => {
    const { router, navigation } = renderTable();
    fireEvent.click(screen.getByText('Invalid'));
    expect(navigation).not.toHaveBeenCalled();
    expect(screen.getByText('all page 3')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Next'));
    await waitFor(() => expect(router.state.location.state.table.page).toBe(4));
  });
});
