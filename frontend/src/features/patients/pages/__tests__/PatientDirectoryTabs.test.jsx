import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { patientRoutes } from '../../routes';
import PatientChronicleListPage from '../PatientChronicleListPage';

const mocks = vi.hoisted(() => ({
  directory: vi.fn(() => ({ data: [], refetch: vi.fn() })),
  personal: vi.fn(() => ({ data: [], refetch: vi.fn() })),
  chronicleEnabled: true,
  user: null,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/hooks/useSystemQueries', () => ({
  useSystemCapabilities: () => ({ data: { features: { patient_chronicle: mocks.chronicleEnabled } } }),
}));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatientSearch: mocks.directory }));
vi.mock('@/features/patients/hooks/useMyPatientsQueries', () => ({
  useMyPatients: mocks.personal,
  useRemoveFromMyPatients: () => ({ mutate: vi.fn() }),
  useToggleMyPatientPin: () => ({ mutate: vi.fn() }),
}));

const original = window.__HMS_RUNTIME_CONFIG__;
const aliases = patientRoutes.filter(route => ['/patients/create', '/patients/my-patients'].includes(route.path));

function RouteState() {
  const { pathname, search, state } = useLocation();
  return <output aria-label="Current directory route">{JSON.stringify({ pathname, search, state })}</output>;
}
function renderDirectory(path = '/patients') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <RouteState />
        <Routes>
          {aliases.map(({ path, component: Alias, props }) => (
            <Route key={path} path={path} element={<Alias {...props} />} />
          ))}
          <Route path="/patients" element={<PatientChronicleListPage />} />
          <Route path="/patients/find-or-register" element={<p>Registration flow</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Patient directory entry points', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.chronicleEnabled = true;
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    mocks.user = {
      id: 'clinician',
      role: 'doctor',
      accessContext: {
        active_profile: 'hospital',
        facility_id: 'facility',
        features: ['patients', 'encounters', 'appointments'],
        patient_visibility: ['demographics', 'full_clinical'],
      },
      adminAccess: { capabilities: ['patient.demographics.view', 'clinical_documentation.view', 'encounter.manage'] },
    };
  });

  afterEach(() => {
    cleanup();
    window.__HMS_RUNTIME_CONFIG__ = original;
  });

  it('switches lists without serializing a patient search or losing the current filter', async () => {
    const user = userEvent.setup();
    renderDirectory();
    const search = 'Search by name, MRN, or NHIS ID';
    await user.type(screen.getByLabelText(search), 'synthetic-filter');
    expect(mocks.personal).not.toHaveBeenCalled();
    await user.click(screen.getByRole('tab', { name: 'My Patients' }));
    expect(await screen.findByText('No patients in your list')).toBeVisible();
    expect(screen.queryByLabelText(search)).toBeNull();
    const route = screen.getByLabelText('Current directory route');
    expect(route).toHaveTextContent('?tab=mine');
    expect(route).not.toHaveTextContent('synthetic-filter');
    await user.click(screen.getByRole('tab', { name: 'All Patients' }));
    expect(route).not.toHaveTextContent('tab=');
    expect(screen.getByLabelText(search)).toHaveValue('synthetic-filter');
    await user.click(screen.getByRole('tab', { name: 'My Patients' }));
    await user.click(screen.getByRole('button', { name: 'Browse Patient Directory' }));
    expect(screen.getByLabelText(search)).toHaveValue('synthetic-filter');
  });

  it('redirects the personal list alias without dispatching the general patient search', async () => {
    renderDirectory('/patients/my-patients');
    expect(await screen.findByText('No patients in your list')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'My Patients' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Current directory route')).toHaveTextContent('?tab=mine');
    expect(mocks.directory).not.toHaveBeenCalled();
  });

  it('redirects the old registration URL to identity lookup', () => {
    renderDirectory('/patients/create');
    expect(screen.getByText('Registration flow')).toBeVisible();
    expect(mocks.directory).not.toHaveBeenCalled();
  });

  it('offers the registration grant to reception without mounting the personal list', () => {
    mocks.user.role = 'receptionist';
    mocks.user.adminAccess.capabilities = ['patient.demographics.view', 'patient.create', 'appointment.view'];
    renderDirectory('/patients?tab=mine');
    expect(screen.getByRole('link', { name: 'Register patient' })).toHaveAttribute('href', '/patients/find-or-register');
    expect(screen.queryByRole('tab', { name: 'My Patients' })).toBeNull();
    expect(mocks.personal).not.toHaveBeenCalled();
  });

  it('hides registration without create authority and ignores unknown tabs', () => {
    renderDirectory('/patients?tab=unknown');
    expect(screen.queryByRole('link', { name: 'Register patient' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'All Patients' })).toHaveAttribute('aria-selected', 'true');
    expect(mocks.personal).not.toHaveBeenCalled();
  });

  it('does not fetch a personal list through the tab URL when Chronicle is disabled', () => {
    mocks.chronicleEnabled = false;
    renderDirectory('/patients?tab=mine');
    expect(screen.queryByRole('tab', { name: 'My Patients' })).toBeNull();
    expect(mocks.personal).not.toHaveBeenCalled();
    expect(mocks.directory).toHaveBeenCalled();
  });
});
