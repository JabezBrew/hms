import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

import { formatEncounterDate, getEncounterTypeConfig } from './encounterDetailUtils';

function EncounterSummary({ encounter }) {
  if (!encounter) return null;
  return (
    <span className="mb-2 block text-foreground [overflow-wrap:anywhere]">
      <strong>{encounter.patient_name || 'Patient name unavailable'}</strong>
      {encounter.patient_mrn && ` · MRN ${encounter.patient_mrn}`}
      <span className="block">{[getEncounterTypeConfig(encounter.encounter_type).label, formatEncounterDate(encounter.start_time)].filter(Boolean).join(' · ')}</span>
    </span>
  );
}

export function EncounterDetailDialogs({
  encounter,
  actionInProgress,
  onCancelEncounter,
  onDischargePatient,
  setShowCancelDialog,
  setShowDischargeDialog,
  showCancelDialog,
  showDischargeDialog,
}) {
  return (
    <>
      <AlertDialog open={showDischargeDialog} onOpenChange={setShowDischargeDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discharge Patient</AlertDialogTitle>
            <AlertDialogDescription>
              <EncounterSummary encounter={encounter} />
              Are you sure you want to discharge this patient? This will mark the encounter as finished.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionInProgress}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={onDischargePatient}
              disabled={actionInProgress}
            >
              {actionInProgress ? 'Processing...' : 'Discharge Patient'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showCancelDialog} onOpenChange={setShowCancelDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel Encounter</AlertDialogTitle>
            <AlertDialogDescription>
              <EncounterSummary encounter={encounter} />
              Are you sure you want to cancel this encounter? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionInProgress}>Keep Encounter</AlertDialogCancel>
            <AlertDialogAction
              onClick={onCancelEncounter}
              disabled={actionInProgress}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {actionInProgress ? 'Processing...' : 'Cancel Encounter'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
