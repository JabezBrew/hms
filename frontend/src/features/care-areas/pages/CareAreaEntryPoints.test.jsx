import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Suspense, useState } from 'react';
import OutpatientQueue from '../components/OutpatientQueue';
import { careAreaRoutes } from '../routes';
import { dashboardRoutes } from '@/features/dashboards/routes';

const actor = {
  role: 'doctor',
  scope: 'scope',
  adminAccess: { capabilities: [] },
  accessContext: {
    facility_id: 'facility', active_profile: 'hospital',
    features: ['wards', 'patients', 'appointments', 'admissions', 'nursing', 'emergency'],
    patient_visibility: ['demographics'],
  },
};
const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor }) }));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => actor.scope }));
vi.mock('../hooks/useCareAreaQueries', () => ({ useClinicOptions: query }));
vi.mock('@/features/clinics/pages/ClinicWaitingRoomPage', () => ({
  ClinicWaitingRoomPanel: ({ clinic, clinicId }) => <p>{clinic.name} room {clinicId}</p>,
}));

function QueueHost() {
  const [page, setPage] = useState(null);
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(!visible)}>Switch tab</button>
      {visible && <OutpatientQueue page={page} onPageChange={setPage} />}
      <Destination />
    </>
  );
}

function Destination() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}

describe('direct care-area entry', () => {
  beforeEach(() => {
    vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
    actor.role = 'doctor';
    actor.scope = 'scope';
    actor.adminAccess.capabilities = ['patient.demographics.view', 'appointment.view', 'ward.view', 'nursing.task.manage'];
    query.mockReturnValue({ data: { options: [{ id: 'c1', name: 'Clinic' }] } });
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['/care-areas/outpatient?clinic=c1&unsafe=discard', '/my-work?tab=outpatient&clinic=c1', 'doctor'],
    ['/care-areas/outpatient?clinic=c1', '/dashboards/reception?tab=waiting-room&clinic=c1', 'receptionist'],
    ['/care-areas/inpatient', '/my-work?tab=inpatient', 'doctor'],
    ['/dashboards/inpatient', '/my-work?tab=inpatient', 'doctor'],
    ['/care-areas/emergency', '/my-work?tab=emergency', 'nurse'],
    ['/care-areas/outpatient?clinic=c2', '/dashboards/reception?tab=waiting-room&clinic=c2', 'doctor', 'appointment.view'],
    ['/care-areas/inpatient', '/ward-board', 'doctor', 'ward.view'],
    ['/dashboards/inpatient', '/ward-board', 'doctor', 'ward.view'],
  ])('resolves %s directly to %s', async (path, target, role, permission) => {
    if (permission) actor.adminAccess.capabilities = ['patient.demographics.view', permission];
    actor.role = role;
    const route = [...careAreaRoutes, ...dashboardRoutes].find(entry => entry.path === path.split('?')[0]);
    const Alias = route.component;
    render(<MemoryRouter initialEntries={[path]}><Suspense>
      <Routes>
        <Route path={route.path} element={<Alias {...route.props} />} />
        <Route path="*" element={<Destination />} />
      </Routes>
    </Suspense></MemoryRouter>);
    expect(await screen.findByText(target)).toBeVisible();
  });

  it('opens the live queue without a lobby and carries the selected clinic object', () => {
    render(<MemoryRouter><QueueHost /></MemoryRouter>);
    expect(screen.getByText('Clinic room c1')).toBeVisible();
  });

  it('never silently substitutes another clinic for an unavailable selection', () => {
    render(<MemoryRouter initialEntries={['/?clinic=missing']}><QueueHost /></MemoryRouter>);
    expect(screen.getByText(/requested clinic is unavailable/)).toBeVisible();
    expect(screen.queryByText('Clinic room c1')).toBeNull();
  });

  it('restores a selected clinic with its authorized page and drops cursors on a scope change', () => {
    query.mockImplementation(cursor => cursor ? { data: { options: [
      { id: 'c2', name: 'Second' }, { id: 'c3', name: 'Third' },
    ] } } : { data: { options: [{ id: 'c1', name: 'First' }], next: 'more' } });
    render(<MemoryRouter><QueueHost /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'More clinics' }));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('option', { name: 'Third' }));
    expect(screen.getByText('Third room c3')).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Switch tab' });
    fireEvent.click(toggle);
    expect(screen.queryByText('Third room c3')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Third room c3')).toBeVisible();
    expect(screen.getByText('/?clinic=c3')).toBeInTheDocument();
    fireEvent.click(toggle);
    actor.scope = 'another-facility';
    fireEvent.click(toggle);
    expect(query).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText('Third room c3')).toBeNull();
    expect(screen.getByText(/requested clinic is unavailable/)).toBeVisible();
  });

  it('supports bounded navigation through clinic pages', () => {
    query.mockImplementation(cursor => cursor ? { data: { options: [{ id: 'c2', name: 'Second' }] } } :
      { data: { options: [], next: 'more' } });
    render(<MemoryRouter><QueueHost /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'More clinics' }));
    expect(screen.getByText('Second room c2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Previous clinics' }));
    expect(screen.queryByText('Second room c2')).toBeNull();
  });
});
