import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { useAuth } from '@/lib/auth';
import PharmacyDispensingPage from './PharmacyDispensingPage';

vi.mock('@/lib/auth', () => ({ useAuth: vi.fn() }));
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/components/pharmacy', () => ({ PharmacyQueue: () => <p>Pending prescriptions</p> }));
vi.mock('@/features/discharge/components/TakeHomeDischargeSupply', () => ({
  TakeHomeDischargeSupply: ({ pharmacy, discharge }) => pharmacy && (
    <p>{discharge === '10000000-0000-4000-8000-000000000003' ? 'Selected discharge' : 'All discharges'}</p>
  ),
}));

const path = '/pharmacy/dispensing';
const linkedCase = '?patient=10000000-0000-4000-8000-000000000002&discharge=10000000-0000-4000-8000-000000000003';

function openPage(search = '', features = ['pharmacy', 'patients', 'admissions']) {
  useAuth.mockReturnValue({ user: { accessContext: { features } } });
  const router = createMemoryRouter([{ path, element: <PharmacyDispensingPage /> }], {
    initialEntries: [path + search],
  });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

it('loads one queue at a time and restores the selected tab from the URL', async () => {
  const { router, user } = openPage();
  expect(screen.getByText('Pending prescriptions')).toBeVisible();
  expect(screen.queryByText('All discharges')).not.toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Discharge Supply' }));
  expect(await screen.findByText('All discharges')).toBeVisible();
  expect(router.state.location.search).toBe('?tab=discharge');
  expect(screen.queryByText('Pending prescriptions')).not.toBeInTheDocument();
  await act(() => router.navigate(-1));
  expect(screen.getByRole('tab', { name: 'Dispensing Queue', selected: true })).toBeVisible();
});

it('opens the targeted discharge and drops both identifiers on explicit queue changes', async () => {
  const { router, user } = openPage(linkedCase + '&tab=queue');
  expect(await screen.findByText('Selected discharge')).toBeVisible();
  expect(screen.getByRole('tab', { name: 'Discharge Supply', selected: true })).toBeVisible();
  expect(screen.queryByText('Pending prescriptions')).not.toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Dispensing Queue' }));
  expect(router.state.location.search).toBe('');
  await act(() => router.navigate(-1));
  expect(await screen.findByText('Selected discharge')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Show all discharges' }));
  expect(router.state.location.search).toBe('?tab=discharge');
  expect(await screen.findByText('All discharges')).toBeVisible();
});

it.each(['?discharge=', '?discharge=invalid', linkedCase + '&discharge=another'])(
  'does not fall back to a facility queue on malformed case links (%#)', (search) => {
    openPage(search);
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid discharge link');
    expect(screen.queryByText('All discharges')).not.toBeInTheDocument();
    expect(screen.queryByText('Pending prescriptions')).not.toBeInTheDocument();
  },
);

it('hides discharge supply in clinics without admissions and denies direct discharge links', async () => {
  const { router, user } = openPage(linkedCase, ['patients', 'pharmacy']);
  expect(screen.getByRole('alert')).toHaveTextContent('Discharge supply unavailable');
  expect(screen.queryByText('Selected discharge')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Open dispensing queue' }));
  expect(router.state.location.search).toBe('');
  expect(screen.getByText('Pending prescriptions')).toBeVisible();
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
});
