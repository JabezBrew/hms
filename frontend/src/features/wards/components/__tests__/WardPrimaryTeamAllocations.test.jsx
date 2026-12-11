import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import WardPrimaryTeamAllocations from '../WardPrimaryTeamAllocations';
import { teamAllocationApi } from '../../api/primaryTeamAllocations';

vi.mock('@/features/admin/organization/useOrganizationAccess', () => ({
  useOrganizationAccess: () => ({ user: { id: 'synthetic-admin' }, scope: 'synthetic-admin-scope', canRead: true, canWrite: true, canRecover: true }),
}));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: () => true }) }));
vi.mock('../../api/primaryTeamAllocations', () => ({ teamAllocationApi: { list: vi.fn(), write: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('starts from current allocation evidence and submits the exact reviewed versions only after confirmation', async () => {
  const queryClient = new QueryClient();
  const row = { team: { unit_id: 'synthetic-unit', unit_name: 'Synthetic clinical unit' }, unit_version: 4, eligible: true, allocation: { enabled: false, version: 2 } };
  teamAllocationApi.list.mockResolvedValue({ data: [row], page: { has_next: false } });
  teamAllocationApi.write.mockResolvedValue({ team: row.team, allocation: { enabled: true, version: 3 } });
  render(<MemoryRouter><QueryClientProvider client={queryClient}><WardPrimaryTeamAllocations wardId="synthetic-ward" wardName="Synthetic ward" /></QueryClientProvider></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Clinical team allocations' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Review enabling Synthetic clinical unit' }));
  expect(screen.getByText('Enable Synthetic clinical unit for Synthetic ward.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Confirm allocation' })).toBeDisabled();
  fireEvent.click(screen.getByLabelText('I reviewed this allocation'));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }));
  expect(await screen.findByText('Synthetic clinical unit · Enabled')).toBeInTheDocument();
  expect(teamAllocationApi.write).toHaveBeenCalledWith('synthetic-ward', 'synthetic-admin', expect.objectContaining({
    client_request_id: expect.any(String), unit_id: 'synthetic-unit', expected_unit_version: 4,
    expected_allocation_version: 2, enabled: true,
  }), { signal: expect.any(AbortSignal) });
});
