import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { userCanAccess } from '@/shared/lib/access';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { renderRoutes } from '@/app/routes/renderRoutes';
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes';
import BookableServicesPanel from '../../components/BookableServicesPanel';
import ScheduleRoute from '../../pages/AppointmentsPage';
import { actor, service } from './fixtures';
const hooks = vi.hoisted(() => ({ legacy: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })), unrelated: vi.fn(() => { throw new Error('An unrelated Schedule query mounted'); }) }));
vi.mock('@/features/appointments/hooks', () => ({ useCreateSchedulingService: hooks.legacy, useCreateSchedulingException: hooks.unrelated, useCreateSchedulingSession: hooks.unrelated, useSchedulingExceptions: hooks.unrelated, useSchedulingServices: hooks.unrelated, useSchedulingSessions: hooks.unrelated }));
vi.mock('@/features/appointments/components/AppointmentList', () => ({ default: () => null }));
vi.mock('@/features/appointments/components/SchedulingTemplatesPanel', () => ({ default: () => null }));
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => children }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
beforeEach(() => { window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; hooks.legacy.mockClear(); hooks.unrelated.mockClear(); });
afterEach(() => { cleanup(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
async function routes() { return (await import('../../routes')).appointmentRoutes; }

function ScheduleProbe() {
  return <p>Appointment route content</p>;
}

async function renderAppointmentRoute(path, user) {
  const { featureRoutes } = await import('@/app/routes/featureRoutes');
  const definition = featureRoutes.find(route => route.path === path);
  const target = { ...definition, props: { ...definition.props, page: ScheduleProbe }, layout: ROUTE_LAYOUTS.BARE, title: undefined, breadcrumbs: undefined };
  const client = new QueryClient();
  return render(
    <AuthContext.Provider value={{ user, isAuthenticated: true }}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path.replace(':id', 'synthetic-appointment')]}>
          <Routes>
            {renderRoutes([target])}
            <Route path="/unauthorized" element={<p>Appointment access denied</p>} />
            <Route path="/feature-unavailable" element={<p>Appointment feature unavailable</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

it.each(['/appointments', '/appointments/:id', '/appointments/series/:id', '/appointments/create', '/appointments/new', '/appointments/:id/edit'])('reaches %s for a cross-trained Rust scheduler', async (path) => {
  await renderAppointmentRoute(path, actor);
  expect(screen.getByText('Appointment route content')).toBeInTheDocument();
});

it('keeps independent appointment grants separate from the patient registry and clinical intake', () => {
  const scheduler = { ...actor, accessContext: { ...actor.accessContext, features: ['appointments', 'patients', 'encounters'] } };
  expect(canAccessPath(scheduler, '/appointments')).toBe(true);
  for (const path of ['/patients', '/patients/:id/profile', '/patients/:id/chronicle', '/dashboards/reception', '/clinics/:clinicId/waiting-room']) {
    expect(canAccessPath(scheduler, path)).toBe(false);
  }
});

it.each(['admin', 'store_keeper'])('keeps %s out of patient bookings even with schedule grants', async role => {
  await renderAppointmentRoute('/appointments', { ...actor, role });
  expect(screen.getByText('Appointment access denied')).toBeInTheDocument();
});

it.each(['/appointments/create', '/appointments/new', '/appointments/:id/edit'])('requires management authority to open %s', async (path) => {
  const viewer = { ...actor, role: 'doctor', adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] } };
  await renderAppointmentRoute(path, viewer);
  expect(screen.getByText('Appointment access denied')).toBeInTheDocument();
  expect(screen.queryByText('Appointment route content')).not.toBeInTheDocument();
});

it('requires read authority before opening an edit form', async () => {
  const manager = { ...actor, role: 'doctor', adminAccess: { capabilities: ['appointment.manage', 'patient.demographics.view'] } };
  await renderAppointmentRoute('/appointments/:id/edit', manager);
  expect(screen.getByText('Appointment access denied')).toBeInTheDocument();
});

it('allows view-only authority to read an appointment series', async () => {
  const viewer = { ...actor, adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] } };
  await renderAppointmentRoute('/appointments/series/:id', viewer);
  expect(screen.getByText('Appointment route content')).toBeInTheDocument();
});

it.each([
  [{ adminAccess: { capabilities: [] } }],
  [{ adminAccess: { capabilities: ['appointment.view', 'appointment.manage'] } }],
  [{ accessContext: { ...actor.accessContext, patient_visibility: [] } }],
  [{ accessContext: { ...actor.accessContext, features: [] } }],
])('denies the Rust schedule before mounting when effective appointment authority is incomplete (%#)', async (missing) => {
  await renderAppointmentRoute('/appointments', { ...actor, role: 'admin', ...missing });
  expect(screen.getByText('Appointment access denied')).toBeInTheDocument();
  expect(screen.queryByText('Appointment route content')).not.toBeInTheDocument();
});

it('keeps the independent Services authorization and legacy availability route rules', async () => {
  const definitions = await routes();
  const services = definitions.find(route => route.path === '/appointments/services');
  const availability = definitions.find(route => route.path === '/practitioner-availability');
  expect(userCanAccess(actor, services)).toBe(true);
  expect(userCanAccess({ role: 'admin' }, services)).toBe(false);
  expect(userCanAccess(actor, availability)).toBe(false);
  expect(userCanAccess({ role: 'doctor' }, availability)).toBe(true);
});

it('keeps automation settings available to an authority administrator without booking permissions', async () => {
  const { settingsRoutes } = await import('@/features/settings/routes');
  const automation = settingsRoutes.find(route => route.path === '/settings/scheduled-booking');
  expect(userCanAccess({ ...actor, adminAccess: { capabilities: ['admin.authority.manage'] } }, automation)).toBe(true);
  expect(userCanAccess(actor, automation)).toBe(false);
});

it('keeps Services inside the scheduling workspace and hides it from unrelated sidebars', async () => {
  const { resolveSidebarSections } = await import('@/components/layout/sidebar');
  const appointmentLinks = (user, enabled) => resolveSidebarSections({
    user, enabledFeatures: { appointments: enabled }, location: { pathname: '/' },
  }).flatMap(section => section.items.map(item => item.href)).filter(href => href?.startsWith('/appointments'));
  const scheduler = { ...actor, role: 'receptionist' };
  expect(appointmentLinks(scheduler, true)).toEqual(['/appointments']);
  expect(appointmentLinks(actor, true)).toEqual([]);
  expect(appointmentLinks({ ...scheduler, adminAccess: { capabilities: [] } }, true)).toEqual([]);
  expect(appointmentLinks(scheduler, false)).toEqual([]);
});
it('guards the direct Rust Host before legacy mutation or directory hooks mount', async () => { render(<AuthContext.Provider value={{ user: { ...actor, role: 'admin', adminAccess: { capabilities: [] } } }}><MemoryRouter><BookableServicesPanel services={[service]} /></MemoryRouter></AuthContext.Provider>); await screen.findByText('Bookable service administration unavailable'); expect(hooks.legacy).not.toHaveBeenCalled(); expect(screen.queryByText(service.name)).not.toBeInTheDocument(); });
it('redirects the exact legacy Services tab URL before unrelated Schedule queries mount', async () => { render(<MemoryRouter initialEntries={['/appointments?tab=services']}><Routes><Route path="/appointments" element={<ScheduleRoute />} /><Route path="/appointments/services" element={<p>Independent service entry</p>} /></Routes></MemoryRouter>); await screen.findByText('Independent service entry'); expect(hooks.unrelated).not.toHaveBeenCalled(); expect(hooks.legacy).not.toHaveBeenCalled(); });
it('preserves the Django role route and supplied legacy form without Rust administration', async () => { window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }; const { bookableServiceRouteAccess } = await import('../access'); expect(userCanAccess({ role: 'doctor' }, bookableServiceRouteAccess())).toBe(true); render(<BookableServicesPanel services={[service]} />); await screen.findByRole('button', { name: 'Add Service' }); expect(screen.getByText(service.name)).toBeInTheDocument(); expect(hooks.legacy).toHaveBeenCalledTimes(1); });


it('redirects a legacy booking link to the canonical form while retaining booking context', async () => {
  const alias = (await routes()).find(route => route.path === '/appointments/new');
  const { component: Guard, props } = alias;
  function BookingLocation() {
    const { search, state } = useLocation();
    return <p>{search === '?slot=synthetic' && state?.origin === 'test' ? 'Booking context retained' : 'Missing context'}</p>;
  }
  render(
    <AuthContext.Provider value={{ user: actor }}>
      <MemoryRouter initialEntries={[{ pathname: alias.path, search: '?slot=synthetic', state: { origin: 'test' } }]}>
        <Routes>
          <Route path={alias.path} element={<Guard {...props} />} />
          <Route path="/appointments/create" element={<BookingLocation />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
  expect(await screen.findByText('Booking context retained')).toBeVisible();
});
