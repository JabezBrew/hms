import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { WaitingRoomQueue } from '@/components/visits/WaitingRoomQueue';
import MyWorkPage from '@/features/dashboards/pages/MyWorkPage';
import { TriageWorkTable } from '@/features/triage/components/TriageWorkTable';
import { EmergencyQueueTable, OutpatientVisitTable } from './CareAreaWorkTables';

const probes = vi.hoisted(() => ({ chart: vi.fn(), ward: vi.fn(), visits: [] }));

vi.mock('@/features/patients/hooks/useChronicleIntent', () => ({
  useChronicleIntent: (patientId, enabled, options) => enabled && options?.patientAlias ? {
    onPointerEnter: () => probes.chart(patientId),
    onFocus: () => probes.chart(patientId),
  } : {},
}));
vi.mock('@/shared/hooks/useIntentPrefetch', () => ({
  useIntentPrefetch: (options) => ({ onFocus: () => probes.ward(options) }),
}));
vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({ hasFeatureMap: true, canUse: () => true }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: {
    role: 'doctor',
    adminAccess: { capabilities: ['ward.view', 'appointment.view', 'patient.demographics.view', 'nursing.task.manage'] },
    accessContext: { features: ['wards', 'appointments', 'emergency', 'patients'], patient_visibility: ['demographics'] },
  } }),
}));
vi.mock('@/features/care-areas/hooks/useCareAreaQueries', () => ({
  useSingleClinic: () => null,
  useCareAreaMyWork: () => ({ data: {
    outpatient: { appointments: [{ id: 'booking', patient_id: 'first', patient_display_name: 'Booked' }] },
    inpatient: { assigned_wards: [{ ward_id: 'ward-key', ward_name: 'Ward' }] },
    emergency: { waiting_triage: [{ id: 'waiting', patient_id: 'second', patient_display_name: 'Emergency row' }] },
    patient_context: { recent_patients: [{ id: 'third', display_name: 'Recent' }] },
  } }),
}));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/hooks/useVisitQueries', () => ({
  useWaitingRoom: () => ({ data: probes.visits }),
  useVisitActions: () => ({ callPatient: {}, startConsultation: {}, markNoShow: {} }),
}));
vi.mock('@/components/visits/CheckoutDialog', () => ({ default: () => null }));

const item = {
  id: 'queue-key',
  visit_id: 'visit-key',
  patient_id: 'chart-key',
  patient_name: 'Queue row',
  priority: 'urgent',
  v2_status: 'waiting',
  created_at: '2026-01-01T12:00:00Z',
  checked_in_at: '2026-01-01T12:00:00Z',
  queue_number: 1,
};

function Destination() {
  const { search } = useLocation();
  return <span>{new URLSearchParams(search).get('visit') || 'No encounter'}</span>;
}

describe('queue navigation intent', () => {
  it('selects the correct patient for each My Work row and keeps ward intent independent', () => {
    render(<MemoryRouter><MyWorkPage /></MemoryRouter>);
    expect(probes.chart).not.toHaveBeenCalled();
    fireEvent.focus(screen.getByRole('link', { name: 'Ward' }));
    expect(probes.ward).toHaveBeenCalledWith({ routePath: '/wards/ward-key/board' });
    expect(probes.chart).not.toHaveBeenCalled();
    for (const label of ['Booked', 'Emergency row', 'Recent']) {
      fireEvent.focus(screen.getByRole('link', { name: label }));
    }
    expect(probes.chart.mock.calls).toEqual([['first'], ['second'], ['third']]);
  });

  it('warms the outpatient chart on intent, excluding the room link and incomplete rows', () => {
    render(
      <MemoryRouter>
        <OutpatientVisitTable visits={[item, { id: 'other-visit' }]} waitingRoomHref="/room" />
      </MemoryRouter>,
    );
    const [chart, missing] = screen.getAllByRole('link', { name: 'Chronicle' });
    fireEvent.pointerOver(screen.getAllByRole('link', { name: 'Room' })[0]);
    fireEvent.focus(missing);
    expect(probes.chart).not.toHaveBeenCalled();
    expect(missing).toHaveAttribute('href', '/patients');
    fireEvent.pointerOver(chart);
    expect(probes.chart).toHaveBeenCalledExactlyOnceWith('chart-key');
    expect(chart).toHaveAttribute('href', '/patients/chart-key');
  });

  it('keeps the emergency encounter on navigation while warming only the patient', () => {
    render(<MemoryRouter><EmergencyQueueTable entries={[{ ...item, visit_encounter_id: 'encounter' }]} /></MemoryRouter>);
    const link = screen.getByRole('link', { name: 'Chronicle' });
    fireEvent.focus(link);
    expect(probes.chart).toHaveBeenCalledExactlyOnceWith('chart-key');
    expect(link).toHaveAttribute('href', '/patients/chart-key?visit=encounter');
  });

  it('ignores triage actions and stops intent on a retained page with the same rows', () => {
    const entries = [item];
    const view = (isPreviousPage) => (
      <MemoryRouter>
        <TriageWorkTable entries={entries} isPreviousPage={isPreviousPage} />
      </MemoryRouter>
    );
    const { rerender } = render(view(false));
    fireEvent.focus(screen.getByRole('button', { name: 'Assess' }));
    expect(probes.chart).not.toHaveBeenCalled();
    fireEvent.pointerOver(screen.getByRole('link', { name: 'Queue row' }));
    expect(probes.chart).toHaveBeenCalledExactlyOnceWith('chart-key');
    rerender(view(true));
    expect(screen.queryByRole('link', { name: 'Queue row' })).not.toBeInTheDocument();
    fireEvent.pointerOver(screen.getByText('Queue row'));
    for (const action of screen.getAllByRole('button')) expect(action).toBeDisabled();
    expect(probes.chart).toHaveBeenCalledTimes(1);
    rerender(view(false));
    expect(screen.getByRole('button', { name: 'Assess' })).toBeEnabled();
    fireEvent.focus(screen.getByRole('link', { name: 'Queue row' }));
    expect(probes.chart).toHaveBeenCalledTimes(2);
  });

  it.each(['waiting', 'called', 'ready_checkout'])('keeps encounter handoff for %s visits', (status) => {
    probes.visits = [{ ...item, visit_status: status, encounter_id: 'selected-encounter' }];
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<WaitingRoomQueue clinicId="clinic" />} />
          <Route path="/patients/chart-key" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    );
    const title = screen.getByRole('button', { name: /Queue row/ });
    fireEvent.focus(title);
    expect(probes.chart).toHaveBeenCalledExactlyOnceWith('chart-key');
    fireEvent.click(title);
    expect(screen.getByText('selected-encounter')).toBeInTheDocument();
  });

  it('does not assume a custom waiting-room selection opens a chart', () => {
    probes.visits = [{ ...item, visit_status: 'waiting' }];
    const select = vi.fn();
    render(<MemoryRouter><WaitingRoomQueue clinicId="clinic" onPatientClick={select} /></MemoryRouter>);
    const title = screen.getByRole('button', { name: /Queue row/ });
    fireEvent.focus(title);
    fireEvent.click(title);
    expect(probes.chart).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledExactlyOnceWith(probes.visits[0]);
  });
});
