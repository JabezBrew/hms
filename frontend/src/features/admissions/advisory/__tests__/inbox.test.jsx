import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import AdmissionAdvisoryInbox from '../AdmissionAdvisoryInbox';
import { advisoryApi } from '../api';
import { advisoryId, caseId, caseRow, patientId, user } from './fixtures';

vi.mock('../api', () => ({ advisoryApi: { inbox: vi.fn() } }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
afterEach(() => { cleanup(); window.__HMS_RUNTIME_CONFIG__ = runtime; vi.clearAllMocks(); });

it('renders the authorized page, carries exact task scope, and conceals rows after denial', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const actor = {
    ...user,
    adminAccess: { capabilities: [...user.adminAccess.capabilities, 'patient.demographics.view'] },
    accessContext: { ...user.accessContext, patient_visibility: ['demographics', 'full_clinical'] },
  };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  const row = { ...caseRow(), id: advisoryId, assigned_role: 'nursing', task_type: 'transport', patient_display_name: 'Synthetic inbox patient' };
  advisoryApi.inbox.mockResolvedValueOnce({ rows: [row], cursor: 'synthetic-next' });
  advisoryApi.inbox.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
  render(<MemoryRouter><AuthContext.Provider value={{ user: actor }}><QueryClientProvider client={client}>
    <ModeledReadOnlyModeProvider network={{ confirmed: true, decision: { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 } }}>
      <AdmissionAdvisoryInbox />
    </ModeledReadOnlyModeProvider>
  </QueryClientProvider></AuthContext.Provider></MemoryRouter>);
  const review = await screen.findByRole('link', { name: 'Review Transport for Synthetic inbox patient' });
  const link = new URL(review.getAttribute('href'), 'http://localhost');
  expect(link.pathname).toBe(`/patients/${patientId}/chronicle`);
  expect(Object.fromEntries(link.searchParams)).toMatchObject({ action: 'admission_follow_up', admission: caseId, advisory: advisoryId, visit: 'all' });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Admission follow-up could not be loaded.');
  expect(screen.queryByText('Synthetic inbox patient')).not.toBeInTheDocument();
  expect(advisoryApi.inbox.mock.calls[1][0]).toEqual({ limit: 25, cursor: 'synthetic-next' });
});
