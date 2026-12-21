import { validId } from '@/features/clinical-notes/model';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import format from 'date-fns/format';
import parseISO from 'date-fns/parseISO';
import isValid from 'date-fns/isValid';

export function getEncounterPatientId(encounter) {
  const value = encounter?.patient_id || encounter?.patient?.id || encounter?.patient;
  return typeof value === 'string' || typeof value === 'number' ? value : null;
}

export function getEncounterChroniclePath(encounter) {
  const patientId = getEncounterPatientId(encounter);
  if (!validId(patientId) || !validId(encounter.id)) return null;
  return `/patients/${patientId}/chronicle?visit=${encounter.id}`;
}

export const formatEncounterDate = (dateString) => {
  if (!dateString) return null;
  try {
    const date = parseISO(dateString);
    return isValid(date) ? format(date, 'MMM d, yyyy h:mm a') : null;
  } catch {
    return null;
  }
};

export const getEncounterStatusConfig = (status) => {
  const configs = {
    planned: {
      label: 'Planned',
      badgeClass: 'bg-muted text-muted-foreground border-border',
      icon: Clock,
    },
    'in-progress': {
      label: 'In Progress',
      badgeClass: 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30',
      icon: Activity,
    },
    finished: {
      label: 'Completed',
      badgeClass: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
      icon: CheckCircle,
    },
    cancelled: {
      label: 'Cancelled',
      badgeClass: 'bg-destructive/10 text-destructive border-destructive/30',
      icon: XCircle,
    },
  };

  return configs[status] || { ...configs.planned, label: 'Unknown status' };
};

export const getEncounterTypeConfig = (type) => {
  switch (type) {
    case 'inpatient': return { label: 'Inpatient Admission', shortLabel: 'Inpatient' };
    case 'outpatient': return { label: 'Outpatient Visit', shortLabel: 'Outpatient' };
    case 'triage': return { label: 'Triage', shortLabel: 'Triage' };
    case 'emergency': return { label: 'Emergency Visit', shortLabel: 'Emergency' };
    default: return { label: 'Encounter', shortLabel: type || 'Encounter' };
  }
};

export const buildEncounterTimelineEntries = (clinicalNotes) => {
  if (!clinicalNotes || clinicalNotes.length === 0) return [];

  return clinicalNotes.map((note) => ({
    id: note.id,
    type: note.note_type || 'doctor_note',
    title: note.title,
    content: note.content,
    timestamp: note.created_at,
    author: note.author_name,
    data: note,
  }));
};

export const getEncounterActionState = (encounter, rustV2Mode) => {
  const isOpen = encounter.status === 'planned' || encounter.status === 'in-progress';
  const canEdit = isOpen && (!rustV2Mode || ['outpatient', 'emergency', 'triage'].includes(encounter.encounter_type));
  const isActiveInpatient = encounter.encounter_type === 'inpatient'
    && encounter.status === 'in-progress'
    && !encounter.end_time;

  return {
    canEdit,
    canCancel: isOpen,
    canDischarge: !rustV2Mode && isActiveInpatient,
    dischargeHandledByAdmissionWorkflow: rustV2Mode && isActiveInpatient,
  };
};
