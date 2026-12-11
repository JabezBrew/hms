import { useEffect } from "react";
import { toast } from "sonner";

function handleChronicleRouteAction({
  actionParam,
  admissionParam,
  advisoryParam,
  canUseStandaloneClinicalWorkflows,
  clearQueryParams,
  consultationParam,
  referralIdParam,
  defaultAction,
  openChronicleWorkspace,
  openWardRoundMode,
  noteTitleParam,
  noteTypeParam,
  medicalSummaryCase,
  visitParam,
  patient,
  setRequestedDischargeAdmissionId,
  setRequestedTreatmentSheetAdmissionId,
  wardRoundParam,
}) {
  const action = actionParam || defaultAction;
  if (action === 'medical_discharge_summary') {
    if (medicalSummaryCase && visitParam) {
      openChronicleWorkspace('note', { noteDraft: {
        title: 'Discharge summary',
        noteType: 'doctor_note',
        medicalSummaryCase,
        encounterId: visitParam,
      } });
    }
    clearQueryParams();
  } else if (action === 'add_note' || action === 'note') {
    const noteDraft = noteTitleParam || noteTypeParam
      ? {
          title: noteTitleParam || undefined,
          noteType: noteTypeParam || undefined,
        }
      : null;
    openChronicleWorkspace('note', noteDraft ? { noteDraft } : null);
    if (actionParam || noteTitleParam || noteTypeParam) clearQueryParams();
  } else if (action === 'referral_response') {
    openChronicleWorkspace('referralResponse', { referralId: referralIdParam || null });
    if (actionParam || referralIdParam) clearQueryParams();
  } else if (action === 'admission_move') {
    openChronicleWorkspace('admissionMove', { moveAdmissionId: admissionParam || null });
    if (actionParam || admissionParam) clearQueryParams();
  } else if (action === 'admission_follow_up') {
    openChronicleWorkspace('admissionAdvisory', { advisoryCaseId: admissionParam || null, ...(advisoryParam ? { advisoryId: advisoryParam } : {}) });
    if (actionParam || admissionParam || advisoryParam) clearQueryParams();
  } else if (action === 'vitals' || action === 'record_vitals' || action === 'add_vitals') {
    openChronicleWorkspace('vitals');
    if (actionParam) clearQueryParams();
  } else if (action === 'fluids' || action === 'fluid_balance' || action === 'record_fluids') {
    openChronicleWorkspace('fluids');
    if (actionParam) clearQueryParams();
  } else if (action === 'medication_history' || action === 'mar') {
    openChronicleWorkspace('medicationHistory');
    if (actionParam) clearQueryParams();
  } else if (action === 'ward_round' || wardRoundParam === 'true') {
    if (actionParam || wardRoundParam) {
      openWardRoundMode();
    }
  } else if (action === 'consultation' || consultationParam === 'true') {
    openChronicleWorkspace('consultation', { referralId: referralIdParam || null, explicitConsultationEntry: actionParam === 'consultation' });
    if (actionParam || consultationParam || referralIdParam) clearQueryParams();
  } else if (action === 'discharge') {
    const admissionId = admissionParam
      || patient?.local_data?.current_admission_id
      || patient?.current_admission_id;

    if (!admissionId) {
      if (!patient && !admissionParam) {
        return;
      }
      toast.error('No active admission found for this patient');
      if (actionParam || admissionParam) clearQueryParams();
      return;
    }

    setRequestedDischargeAdmissionId(String(admissionId));
    if (!canUseStandaloneClinicalWorkflows) {
      if (actionParam || admissionParam) clearQueryParams();
      return;
    }
    openChronicleWorkspace('discharge');
    if (actionParam || admissionParam) clearQueryParams();
  } else if (action === 'add_prescription') {
    openChronicleWorkspace('prescription');
    if (actionParam) clearQueryParams();
  } else if (action === 'treatment_sheet') {
    const admissionId = admissionParam
      || patient?.local_data?.current_admission_id
      || patient?.current_admission_id;

    if (!admissionId) {
      if (!patient && !admissionParam) {
        return;
      }
      toast.error('No active admission found for this patient');
      if (actionParam || admissionParam) clearQueryParams();
      return;
    }

    setRequestedTreatmentSheetAdmissionId(String(admissionId));
    openChronicleWorkspace('treatmentSheet');
    if (actionParam || admissionParam) clearQueryParams();
  }
}

export function useChronicleRouteActions(routeAction) {
  useEffect(() => {
    // react-doctor-disable-next-line react-doctor/no-event-handler -- Route/default action params are external navigation commands; this effect is the boundary that opens the matching Chronicle workspace once patient context is available.
    handleChronicleRouteAction(routeAction);
  }, [routeAction]);
}
