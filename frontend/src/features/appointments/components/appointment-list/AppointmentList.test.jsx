import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import AppointmentList from './AppointmentList';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: {
  role: 'receptionist',
  accessContext: { facility_id: 'facility', features: ['patients', 'appointments'], patient_visibility: ['demographics'] },
  adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] },
} }) }));
vi.mock('@/components/patients/PatientContextPanel', () => ({ default: () => null }));
vi.mock('@/features/appointments/hooks/useAppointmentQueries', () => ({
  useAppointments: ({ search }) => {
    if (search === 'p') return { isLoading: true };
    if (search) return { data: [] };
    return {
      data: [{
        id: 'appointment-one',
        patient_name: 'Synthetic Patient',
        patient_id: 'opaque',
        comment: 'Private clinical details',
        patient_mrn: 'SYNTH-ONE',
        status: 'booked',
      }],
    };
  },
}));

it('opens the selected profile without putting display details in the URL', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  try {
    const router = createMemoryRouter([
      { path: '/', element: <AppointmentList /> },
      { path: '/patients/:id/profile', element: <p>Patient Profile</p> },
    ]);
    render(<RouterProvider router={router} />);
    expect(screen.queryByText('Private clinical details')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    expect(router.state.location).toMatchObject({ pathname: '/patients/opaque/profile', search: '' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps search focus through loading and lets staff clear a filter with no matches', () => {
  render(<MemoryRouter><AppointmentList /></MemoryRouter>);
  const search = screen.getByRole('textbox', { name: 'Search appointments' });
  const identity = screen.getByText('Synthetic Patient').closest('[role="cell"]');
  expect(identity).toHaveAttribute('data-identity-cell', 'true');
  expect(within(identity).getByText('SYNTH-ONE')).toBeInTheDocument();

  search.focus();
  fireEvent.change(search, { target: { value: 'p' } });
  expect(search).toHaveFocus();
  expect(screen.getByRole('status', { name: 'Loading appointments' })).toBeVisible();
  expect(screen.queryByText('SYNTH-ONE')).toBeNull();

  fireEvent.change(search, { target: { value: 'pending' } });
  expect(search).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(search).toHaveValue('');
  expect(screen.getByText('SYNTH-ONE')).toBeVisible();
});
