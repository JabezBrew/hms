import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import { useUnitTypes } from '@/features/admin/hooks';
import UnitTypesPage from '../UnitTypesPage';

vi.mock('@/features/admin/hooks', () => ({ useUnitTypes: vi.fn() }));

function renderUnitTypesPage(data) {
  vi.mocked(useUnitTypes).mockReturnValue({ data, isLoading: false });
  render(
    <MemoryRouter initialEntries={['/admin/organization/unit-types']}>
      <BreadcrumbProvider>
        <HelmetProvider>
          <UnitTypesPage />
        </HelmetProvider>
      </BreadcrumbProvider>
    </MemoryRouter>
  );
}

it('opens Rust unit type details from the keyboard and restores grid focus', async () => {
  const user = userEvent.setup();
  renderUnitTypesPage([
    { id: 'ward', code: 'ward', name: 'Ward', can_be_root: false },
    { id: 'service', code: 'service', name: 'Service', can_be_root: false },
  ]);

  const grid = screen.getByRole('grid', { name: 'Unit types' });
  expect(within(grid).getByRole('columnheader', { name: 'Root unit' })).toBeInTheDocument();
  expect(within(grid).queryByRole('columnheader', { name: 'Level' })).not.toBeInTheDocument();
  const wardRow = within(grid).getByRole('rowheader', { name: 'Ward' }).closest('tr');
  await user.click(screen.getByRole('textbox', { name: 'Search unit types' }));
  await user.tab();
  const origin = document.activeElement;
  expect(wardRow).toContainElement(origin);

  await user.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog', { name: 'Ward' });
  expect(within(dialog).getByText('Can be root unit')).toHaveTextContent('Disabled');
  expect(within(dialog).queryByText('Can own wards')).not.toBeInTheDocument();
  expect(within(dialog).queryByText('Level')).not.toBeInTheDocument();

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(origin).toHaveFocus());
});

it('keeps search and pointer details for the legacy catalog shape', async () => {
  const user = userEvent.setup();
  renderUnitTypesPage({ data: { results: [
    { id: 1, code: 'inpatient', name: 'Ward', can_admit_patients: true, level: 0 },
    { id: 2, code: 'consult', name: 'Clinic', can_consult: true },
  ] } });

  const search = screen.getByRole('textbox', { name: 'Search unit types' });
  await user.type(search, 'INPATIENT');
  const grid = screen.getByRole('grid', { name: 'Unit types' });
  expect(within(grid).queryByRole('rowheader', { name: 'Clinic' })).not.toBeInTheDocument();
  await user.click(within(grid).getByRole('rowheader', { name: 'Ward' }));

  const dialog = await screen.findByRole('dialog', { name: 'Ward' });
  expect(within(dialog).getByText('Can admit patients')).toHaveTextContent('Enabled');
  expect(within(dialog).getByText('0')).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  await user.clear(search);
  await user.type(search, 'missing');
  expect(within(grid).getByText('No unit types match your search')).toBeInTheDocument();
});

it('offers a retry rather than showing an empty type catalog when loading fails', async () => {
  const refetch = vi.fn();
  vi.mocked(useUnitTypes).mockReturnValue({ isError: true, refetch });
  render(
    <MemoryRouter>
      <BreadcrumbProvider><HelmetProvider><UnitTypesPage /></HelmetProvider></BreadcrumbProvider>
    </MemoryRouter>
  );
  expect(screen.queryByText('No unit types configured')).not.toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalledOnce();
});
