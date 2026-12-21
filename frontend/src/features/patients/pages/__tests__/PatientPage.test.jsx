import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PatientPage from '../PatientPage';

const mocks = vi.hoisted(() => ({
  role: 'receptionist',
  permissions: [],
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: {
    id: 'worker',
    role: mocks.role,
    adminAccess: { capabilities: mocks.permissions },
    accessContext: {
      active_profile: 'hospital', facility_id: 'facility',
      features: ['patients', 'encounters', 'billing'], patient_visibility: ['demographics', 'full_clinical', 'billing'],
    },
  } }),
}));

function Destination({ children }) {
  const { search, state } = useLocation();
  return <div>{children}<output aria-label="Navigation context">{search} {state?.returnTo?.search}</output></div>;
}

function renderRoute() {
  return render(
    <MemoryRouter initialEntries={[{
      pathname: '/patients/patient-1', search: '?mode=test',
      state: { returnTo: { pathname: '/patients', search: '?tab=mine' } },
    }]}>
      <Routes>
        <Route path="/unauthorized" element={<p>Access denied</p>} />
        <Route path="/patients/:id" element={<PatientPage />} />
        <Route path="/patients/:id/profile" element={<Destination>Administrative profile</Destination>} />
        <Route path="/patients/:id/chronicle" element={<Destination>Clinical Chronicle</Destination>} />
      </Routes>
    </MemoryRouter>,
  );
}

const original = window.__HMS_RUNTIME_CONFIG__;
describe('PatientPage compatibility redirect', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    mocks.permissions = ['patient.demographics.view', 'clinical_documentation.view', 'billing.view'];
    mocks.role = 'receptionist';
  });
  afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = original; });

  it.each(['receptionist', 'billing'])('routes %s to the profile even with a secondary clinical grant', role => {
    mocks.role = role;
    renderRoute();

    expect(screen.getByText('Administrative profile')).toBeInTheDocument();
    expect(screen.getByLabelText('Navigation context')).toHaveTextContent('?mode=test ?tab=mine');
  });

  it('keeps a doctor without clinical read permission in the profile', () => {
    mocks.role = 'doctor';
    mocks.permissions = ['patient.demographics.view'];
    renderRoute();
    expect(screen.getByText('Administrative profile')).toBeInTheDocument();
  });

  it.each(['admin', 'store_keeper', 'pharmacist', 'lab_technician'])(
    'denies %s with a secondary read grant instead of opening any patient page', role => {
      mocks.role = role;
      renderRoute();
      expect(screen.getByText('Access denied')).toBeInTheDocument();
    },
  );

  it.each(['doctor', 'nurse', 'admin', 'staff'])('routes an authorized %s to Patient Chronicle', role => {
    mocks.role = role;
    if (role === 'admin') mocks.permissions.push('encounter.manage');
    renderRoute();

    expect(screen.getByText('Clinical Chronicle')).toBeInTheDocument();
    expect(screen.getByLabelText('Navigation context')).toHaveTextContent('?mode=test ?tab=mine');
  });
});
