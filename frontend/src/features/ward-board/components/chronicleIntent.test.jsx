import { AuthContext } from '@/lib/auth/AuthContext';
import { ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { useChronicleIntent } from '@/features/patients/hooks/useChronicleIntent';
import { useWardBoardPatient } from '@/features/ward-board/hooks';
import { ExpandedPatientDetailPanel } from './ExpandedPatientDetailPanel';
import { PatientRow } from './PatientRow';

vi.mock('@/features/patients/hooks/useChronicleIntent', () => ({ useChronicleIntent: vi.fn() }));
vi.mock('@/features/ward-board/hooks', () => ({ useWardBoardPatient: vi.fn() }));

const patient = { patient_id: 'synthetic-patient', admission_id: 'synthetic-admission' };
const start = vi.fn();
const cancel = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  useChronicleIntent.mockImplementation((target, enabled) => target && enabled ? {
    onPointerEnter: () => start(target), onFocus: () => start(target),
    onPointerLeave: cancel, onBlur: cancel,
  } : {});
  useWardBoardPatient.mockReturnValue({ data: { tasks: [] } });
});

function row(props) {
  return (
    <MemoryRouter>
      <table><tbody><PatientRow patient={patient} {...props} /></tbody></table>
    </MemoryRouter>
  );
}

it('warms the row link only and keeps its keyboard activation separate from opening the drawer', () => {
  const onOpenDetail = vi.fn();
  render(row({ onOpenDetail }));
  expect(useChronicleIntent).toHaveBeenCalledWith(patient.patient_id, true, { patientAlias: true });
  const detail = screen.getByRole('row');
  const link = screen.getByRole('link');
  fireEvent.pointerEnter(detail);
  fireEvent.focus(detail);
  expect(start).not.toHaveBeenCalled();
  fireEvent.keyDown(detail, { key: 'Enter' });
  expect(onOpenDetail).toHaveBeenCalledTimes(1);

  expect(link.tabIndex).toBe(0);
  fireEvent.pointerEnter(link);
  fireEvent.pointerLeave(link);
  fireEvent.focus(link);
  expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true);
  fireEvent.blur(link);
  expect(start.mock.calls).toEqual([[patient.patient_id], [patient.patient_id]]);
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(onOpenDetail).toHaveBeenCalledTimes(1);
  expect(useWardBoardPatient).not.toHaveBeenCalled();
});

it('never warms a previous page or substitutes an admission id for the patient', () => {
  const view = render(row({ isPreviousPage: true }));
  fireEvent.focus(screen.getByRole('link'));
  view.rerender(row({ patient: { id: patient.admission_id } }));
  fireEvent.pointerEnter(screen.getByRole('link'));
  expect(start).not.toHaveBeenCalled();
});

it('only warms the matching selection on drawer Chronicle shortcuts', () => {
  const panel = <MemoryRouter><ExpandedPatientDetailPanel patient={patient} /></MemoryRouter>;
  const view = render(panel);
  expect(useChronicleIntent).toHaveBeenCalledWith(patient.patient_id, true, { patientAlias: true });
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(5);
  for (const link of links) {
    fireEvent.focus(link);
    fireEvent.blur(link);
    expect(start).toHaveBeenLastCalledWith(patient.patient_id);
  }
  expect(cancel).toHaveBeenCalledTimes(links.length);
  start.mockClear();
  useWardBoardPatient.mockReturnValue({ data: { patient_id: 'another-patient', tasks: [{ title: 'Previous row task' }] } });
  view.rerender(<MemoryRouter><ExpandedPatientDetailPanel patient={patient} /></MemoryRouter>);
  fireEvent.focus(screen.getByRole('link', { name: 'Patient Chronicle' }));
  expect(start).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to confirm tasks');
  expect(screen.queryByText('Previous row task')).toBeNull();
  expect(screen.getByRole('link', { name: 'Patient Chronicle' }).getAttribute('href')).not.toContain('another-patient');
  useWardBoardPatient.mockReturnValue({ isError: true });
  view.rerender(<MemoryRouter><ExpandedPatientDetailPanel patient={patient} /></MemoryRouter>);
  fireEvent.focus(screen.getByRole('link', { name: 'Patient Chronicle' }));
  expect(start).not.toHaveBeenCalled();
});

it('links authorized board staff to admission clearance without requiring a nursing task read', () => {
  const original = window.__HMS_RUNTIME_CONFIG__;
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const actor = {
    id: 'staff', accessContext: { facility_id: 'facility', active_profile: 'profile', patient_visibility: ['demographics'], features: ['admissions'] },
    adminAccess: { capabilities: ['admission.manage', 'patient.demographics.view'] },
  };
  function panel(user) {
    return <MemoryRouter><AuthContext.Provider value={{ user }}>
      <ModeledReadOnlyModeProvider network={{ confirmed: true, decision: { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 } }}>
        <ExpandedPatientDetailPanel patient={{ ...patient, discharge_status: 'requested' }} />
      </ModeledReadOnlyModeProvider>
    </AuthContext.Provider></MemoryRouter>;
  }
  try {
    const view = render(panel(actor));
    expect(screen.getByRole('link', { name: 'Review discharge clearance' })).toHaveAttribute('href', '/admissions/synthetic-admission');
    view.rerender(panel({ ...actor, adminAccess: { capabilities: [] } }));
    expect(screen.queryByRole('link', { name: 'Review discharge clearance' })).not.toBeInTheDocument();
    expect(screen.getByText(/Ask an admissions team member/)).toBeInTheDocument();
  } finally {
    window.__HMS_RUNTIME_CONFIG__ = original;
  }
});
