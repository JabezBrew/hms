import { useCallback, useMemo, useState } from "react";

import { CHRONICLE_VISIT_PARAM } from "./visitScopeUtils";
import { useChronicleRouteActions } from "./useChronicleRouteActions";

export function useChronicleRouteState({
  canUseStandaloneClinicalWorkflows,
  clearQueryParams,
  defaultAction,
  id,
  openChronicleWorkspace,
  openWardRoundMode,
  patient,
  search,
}) {
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const actionParam = searchParams.get('action');
  const referralIdParam = searchParams.get('referral_id');
  const admissionParam = searchParams.get('admission');
  const advisoryParam = searchParams.get('advisory');
  const noteTypeParam = searchParams.get('note_type');
  const noteTitleParam = searchParams.get('title');
  const visitParam = searchParams.get(CHRONICLE_VISIT_PARAM);
  const medicalSummaryCase = searchParams.get('summary_case');
  const chronicleModeParam = searchParams.get('mode');
  const wardRoundParam = searchParams.get('wardRound');
  const consultationParam = searchParams.get('consultation');
  const isWardRoundMode = chronicleModeParam === 'ward-round' || defaultAction === 'ward_round';
  const [requestedDischargeAdmission, setRequestedDischargeAdmission] = useState(null);
  const [requestedTreatmentSheetAdmissionId, setRequestedTreatmentSheetAdmissionId] = useState(null);
  const requestedDischargeAdmissionId = requestedDischargeAdmission?.patientId === id
    ? requestedDischargeAdmission.admissionId
    : null;
  const setRequestedDischargeAdmissionId = useCallback((admissionId) => {
    setRequestedDischargeAdmission(admissionId
      ? { patientId: id, admissionId: String(admissionId) }
      : null);
  }, [id]);

  const routeAction = useMemo(() => ({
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
  }), [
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
  ]);
  useChronicleRouteActions(routeAction);

  return {
    isWardRoundMode,
    referralIdParam,
    requestedDischargeAdmissionId,
    requestedTreatmentSheetAdmissionId,
    setRequestedDischargeAdmissionId,
    setRequestedTreatmentSheetAdmissionId,
    visitParam,
  };
}
