import { useQuery } from '@tanstack/react-query';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import { Button } from '@/components/ui/button';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { canReadDispensing, dispensingSafetyKey, getDispensingSafety, hasSafetyTarget } from '../api/dispensingSafety';

const unavailable = 'Allergy information unavailable. Verify allergies and medicines before dispensing.';
const recordedDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

function MedicationList({ medications, prescriptionId }) {
  return <ul className="divide-y divide-border">{medications.map(item => (
    <li key={item.id} className="flex flex-wrap items-baseline gap-x-2 py-0.5">
      <span>{item.medication_name}</span>
      <span className="text-muted-foreground">{[item.dose, item.route, item.frequency].filter(Boolean).join(' · ')}</span>
      {item.id === prescriptionId && <span className="font-medium">This order</span>}
    </li>
  ))}</ul>;
}

function SafetySummary({ data, showOrder, ward, mrn, prescriptionId }) {
  const measured = Date.parse(data.weighedAt);
  const active = data.medications.filter(item => item.status === 'active');
  const held = data.medications.filter(item => item.status === 'on_hold');
  return <>
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
      {!mrn && <span className="font-mono">MRN {data.mrn}</span>}
      <span>DOB {data.dob || 'unknown'}</span>
      <span className="capitalize">{data.sex && data.sex !== 'unknown' ? data.sex : 'Sex unknown'}</span>
      <span>{data.ward || ward || 'Ward unavailable'}{data.bed && ` · Bed ${data.bed}`}</span>
      {data.weight && <span className="font-medium text-foreground">{data.weight} kg{Number.isFinite(measured) && ` · ${recordedDate.format(measured)}`}</span>}
    </p>
    <div className="flex items-start gap-2 border-s-2 border-destructive bg-destructive/5 px-2 py-1.5">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <div>
        {data.allergies.length ? <>
          <p className="font-medium text-destructive">Allergies</p>
          <ul>{data.allergies.map(item => <li key={item.id}>
            <strong>{item.substance}</strong>{item.reaction && ` · ${item.reaction}`}{item.severity && ` · ${item.severity}`}
          </li>)}</ul>
        </> : <p>No allergies listed. Confirm with the patient or care team.</p>}
        {data.moreAllergies && <p className="font-medium">More allergies recorded. Verify the complete list before supply.</p>}
      </div>
    </div>
    {showOrder && <div>
      <p>Prescriber · {data.prescriber || 'Not recorded'}</p>
      {data.instructions && <p className="whitespace-pre-wrap">{data.instructions}</p>}
    </div>}
    <div className="border-t border-border pt-2">
      <p className="font-medium">Active medications</p>
      {active.length ? <MedicationList medications={active} prescriptionId={prescriptionId} />
        : !data.moreMedications && <p className="text-muted-foreground">None listed.</p>}
      {held.length > 0 && <>
        <p className="mt-1 font-medium">On hold</p>
        <MedicationList medications={held} prescriptionId={prescriptionId} />
      </>}
      {data.moreMedications && <p className="font-medium">More medicines recorded. Verify the complete list before supply.</p>}
    </div>
  </>;
}

function SelectedSafety({ medication, scope, ...props }) {
  const safety = useQuery({
    queryKey: dispensingSafetyKey(scope, medication),
    queryFn: ({ signal }) => getDispensingSafety(medication, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  if (safety.isError) return <div role="status">
    {unavailable} <Button type="button" variant="link" onClick={() => safety.refetch()}>Retry safety check</Button>
  </div>;
  if (safety.isFetching || !safety.data) return <p role="status">Checking allergies and medications…</p>;
  return <SafetySummary data={safety.data} prescriptionId={props.showOrder ? medication.prescription_id : null} {...props} />;
}

function LegacySafety({ medication }) {
  const allergies = medication.patient_allergies;
  const medications = medication.patient_medications;
  return <>
    <p className="font-medium text-destructive">{allergies?.length ? `Allergies — ${allergies.join(' · ')}` : unavailable}</p>
    {medications?.length > 0 && <p>Active medications · {medications.join(' · ')}</p>}
  </>;
}

export function DispensingPatientDetails({ medication, name, mrn, ward, showOrder = true }) {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const rust = isRustV2ApiMode();
  if (network?.canRead === false || (rust && !canReadDispensing(user, Boolean(medication.discharge_case_id)))) return null;
  const allowed = rust && hasSafetyTarget(medication);
  const scope = requestAuthorizationScope(user, [getV2ClientScopeKey(), network?.networkDecision?.policy_version]);
  return (
    <section aria-label="Patient details" className="basis-full space-y-2 border-y border-border py-2 text-sm [overflow-wrap:anywhere]">
      {name && <p className="font-medium">{name}{mrn && ` · ${mrn}`}</p>}
      {!rust ? <LegacySafety medication={medication} /> : allowed
        ? <SelectedSafety medication={medication} scope={scope} showOrder={showOrder} ward={ward} mrn={mrn} />
        : <p className="text-muted-foreground">{unavailable}</p>}
    </section>
  );
}
