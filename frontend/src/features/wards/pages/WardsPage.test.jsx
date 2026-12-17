import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { PageBreadcrumb } from '@/components/layout/PageBreadcrumb';
import { AuthContext } from '@/lib/auth/AuthContext';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import { userCanAccess } from '@/shared/lib/access';
import { wardRoutes } from '../routes';
import WardReportsPage from './WardReportsPage';
import WardsPage from './WardsPage';

vi.mock('@/lib/api/v2/runtime', async importOriginal => ({
  ...await importOriginal(),
  isRustV2ApiMode: () => true,
}));
vi.mock('@/features/wards/hooks/useWardQueries', () => ({
  useWards: () => ({ data: [], isLoading: false, isError: false }),
}));
vi.mock('@/components/reports/WardOccupancyReports', () => ({
  WardOccupancyReports: () => <p>Occupancy summary</p>,
}));

afterEach(cleanup);

const directory = wardRoutes.find(route => route.path === '/wards');
const reports = wardRoutes.find(route => route.path === '/wards/reports');

function renderWardRoute(role, route = directory, capabilities = ['ward.view']) {
  const user = {
    role,
    accessContext: { facility_id: 'facility', features: ['wards'] },
    adminAccess: { capabilities },
  };
  expect(userCanAccess(user, route)).toBe(true);
  render(
    <AuthContext.Provider value={{ user, sessionReady: true }}>
      <MemoryRouter initialEntries={[route.path]}>
        <PageMetaProvider>
          <PageBreadcrumb />
          <Routes>
            <Route path={directory.path} element={<WardsPage />} />
            <Route path={reports.path} element={<WardReportsPage />} />
          </Routes>
        </PageMetaProvider>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
  return user;
}

it('keeps the directory available without offering reports to ward.view-only staff', () => {
  const user = renderWardRoute('staff');
  expect(userCanAccess(user, reports)).toBe(false);
  expect(screen.getByRole('heading', { name: 'Ward Management' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reports' })).not.toBeInTheDocument();
});

it.each(['admin', 'doctor', 'nurse'])('opens ward reports for an authorized %s', async role => {
  const user = renderWardRoute(role);
  expect(userCanAccess(user, reports)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
  expect(await screen.findByText('Occupancy summary')).toBeInTheDocument();
});

it('does not link report viewers without ward.view to the ward directory', async () => {
  const user = renderWardRoute('nurse', reports, []);
  expect(userCanAccess(user, directory)).toBe(false);
  expect(await screen.findByText('Occupancy summary')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Back to Wards' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Wards' })).not.toBeInTheDocument();
});

it('offers both directory links to report viewers with ward.view', async () => {
  renderWardRoute('nurse', reports);
  expect(await screen.findByRole('link', { name: 'Wards' })).toHaveAttribute('href', directory.path);
  fireEvent.click(screen.getByRole('button', { name: 'Back to Wards' }));
  expect(await screen.findByRole('heading', { name: 'Ward Management' })).toBeInTheDocument();
});
