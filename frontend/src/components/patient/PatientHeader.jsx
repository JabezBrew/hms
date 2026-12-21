import differenceInYears from 'date-fns/differenceInYears';
import parseISO from 'date-fns/parseISO';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  formatEncounterDate,
  getEncounterChroniclePath,
  getEncounterStatusConfig,
  getEncounterTypeConfig,
} from '@/components/encounters/encounterDetailUtils';

export function PatientHeader({ encounter, patient }) {
  const local = patient?.local_data;
  const details = local?.user_details;
  const name = encounter.patient_name || patient?.name || [details?.first_name, details?.last_name].filter(Boolean).join(' ');
  const mrn = encounter.patient_mrn || patient?.medical_record_number || patient?.mrn || local?.medical_record_number;
  const dob = patient?.date_of_birth || local?.date_of_birth || details?.date_of_birth;
  const age = dob ? differenceInYears(new Date(), parseISO(dob)) : null;
  const gender = patient?.gender || local?.gender || details?.gender;
  const started = formatEncounterDate(encounter.start_time);
  const chroniclePath = getEncounterChroniclePath(encounter);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
      <div className="min-w-0 space-y-1">
        <h1 className="font-display text-2xl tracking-tight [overflow-wrap:anywhere]">{name || 'Patient name unavailable'}</h1>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span className="font-mono [overflow-wrap:anywhere]">{mrn ? `MRN ${mrn}` : 'MRN unavailable'}</span>
          {dob && <span>DOB {dob}</span>}
          {Number.isFinite(age) && age >= 0 && <span>Age {age}</span>}
          {gender && <span className="capitalize">{gender}</span>}
        </div>
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>{getEncounterTypeConfig(encounter.encounter_type).label}</span>
          <span>{getEncounterStatusConfig(encounter.status).label}</span>
          {started && <span>{started}</span>}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline">
          <Link to={`/encounters/${encounter.id}`}>Encounter details</Link>
        </Button>
        {chroniclePath && (
          <Button asChild size="sm">
            <Link to={chroniclePath}>Patient Chronicle</Link>
          </Button>
        )}
      </div>
    </header>
  );
}
