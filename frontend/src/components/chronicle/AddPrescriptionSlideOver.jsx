import { SlideOver } from '@/components/ui/SlideOver';
import { emptyScheduledStockForm, scheduledStockPolicyPayload, validateScheduledStockForm } from '@/features/pharmacy/prescribing/scheduledStockPolicy';
import { useEffect, useReducer, useRef } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useSafetyCheck, usePatientAllergies, useDrugForms } from "@/hooks/useDrugSafetyQueries";
import { DrugSafetyDialog } from "@/components/drug-safety/DrugSafetyDialog";
import { patientKeys } from "@/features/patients/hooks/usePatientQueries";
import {
  createPrescription as createPrescriptionRequest,
  invalidatePrescriptionMutationQueries,
} from "@/hooks/usePrescriptionMutations";
import { nursingKeys } from "@/hooks/useNursingQueries";
import { emitOnboardingEvent } from "@/features/onboarding";
import { isRustV2ApiMode } from "@/lib/api/v2/runtime";
import { Alert, AlertDescription } from '@/components/ui/alert';
import { emptyPrnPolicyForm, prnPolicyPayload, validatePrnPolicyForm } from '@/features/pharmacy/prescribing/prnPolicy';
import {
  PatientAllergyWarning,
  PrescriptionFormContent,
  PrescriptionSlideOverFooter,
  PrescriptionSlideOverHeader,
} from './AddPrescriptionSlideOverSections';

/**
 * AddPrescriptionSlideOver - Split-screen panel for prescribing medications
 *
 * Features:
 * - Slides in from right without backdrop (timeline remains visible)
 * - Medication entry with route, frequency, duration
 * - Auto-populates dosage and route from RxNorm drug forms
 * - Only available to doctors
 * - Backend API integration
 */
const createPrescriptionFormData = () => ({
  medication_name: '',
  inventory_item_id: null,
  inventory_item_name: '',
  inventory_item_unit: '',
  inventory_item_controlled: false,
  ...emptyPrnPolicyForm(),
  ...emptyScheduledStockForm(),
  dosage: '',
  route: 'oral',
  frequency: 'daily',
  duration_days: '',
  start_date: new Date().toISOString().split('T')[0],
  instructions: '',
  reason: ''
});

const createPrescriptionState = (marGenerationAvailable) => ({
  formData: createPrescriptionFormData(),
  generateMAR: marGenerationAvailable,
  marDays: 7,
  selectedRxcui: null,
  errors: {},
  safetyCheckPending: false,
  safetyDialogOpen: false,
  safetyAlerts: [],
  hasCriticalAlerts: false,
  writeUnconfirmed: false,
});

const withoutFieldError = (errors, field) => {
  if (!errors[field]) {
    return errors;
  }

  const nextErrors = { ...errors };
  delete nextErrors[field];
  return nextErrors;
};

const prescriptionReducer = (state, action) => {
  switch (action.type) {
    case 'reset':
      return createPrescriptionState(action.marGenerationAvailable);
    case 'fieldChanged':
      return {
        ...state,
        formData: {
          ...state.formData,
          [action.field]: action.value,
          ...(action.field === 'medication_name' ? { inventory_item_id: null, inventory_item_name: '', inventory_item_unit: '', inventory_item_controlled: false, ...emptyPrnPolicyForm(), ...emptyScheduledStockForm() } : {}),
          ...(action.field === 'frequency' && action.value !== 'prn' ? emptyPrnPolicyForm() : {}),
          ...(action.field === 'frequency' && (action.value === 'prn') !== (state.formData.frequency === 'prn') ? emptyScheduledStockForm() : {}),
        },
        errors: withoutFieldError(state.errors, action.field),
      };
    case 'medicationSelected':
      return {
        ...state,
        formData: {
          ...state.formData,
          medication_name: action.name,
          inventory_item_id: null,
          inventory_item_name: '',
          inventory_item_unit: '',
          inventory_item_controlled: false,
          ...emptyPrnPolicyForm(),
          ...emptyScheduledStockForm(),
        },
        selectedRxcui: action.rxcui,
        errors: withoutFieldError(state.errors, 'medication_name'),
      };
    case 'stockSelected':
      return {
        ...state,
        formData: {
          ...state.formData,
          inventory_item_id: action.item?.id || null,
          inventory_item_name: action.item ? `${action.item.code} · ${action.item.name}` : '',
          inventory_item_unit: action.item?.unit || '',
          inventory_item_controlled: Boolean(action.item?.controlled),
          ...(action.item?.id !== state.formData.inventory_item_id
            || action.item?.unit !== state.formData.inventory_item_unit
            || Boolean(action.item?.controlled) !== state.formData.inventory_item_controlled ? { ...emptyPrnPolicyForm(), ...emptyScheduledStockForm() } : {}),
          ...(action.item ? { medication_name: action.item.name } : {}),
        },
        errors: withoutFieldError(withoutFieldError(state.errors, 'medication_name'), 'inventory_item_id'),
      };
    case 'drugFormSelected':
      return {
        ...state,
        formData: {
          ...state.formData,
          dosage: action.dosage,
          route: action.route,
        },
        errors: withoutFieldError(state.errors, 'dosage'),
      };
    case 'validationFailed':
      return {
        ...state,
        errors: action.errors,
      };
    case 'writeUnconfirmed':
      return { ...state, writeUnconfirmed: true };
    case 'setGenerateMAR':
      return {
        ...state,
        generateMAR: action.value,
      };
    case 'setMarDays':
      return {
        ...state,
        marDays: action.value,
      };
    case 'safetyCheckStarted':
      return {
        ...state,
        safetyCheckPending: true,
      };
    case 'safetyCheckCompleted':
      return {
        ...state,
        safetyCheckPending: false,
        safetyAlerts: action.alerts,
        hasCriticalAlerts: action.hasCriticalAlerts,
        safetyDialogOpen: action.openDialog,
      };
    case 'setSafetyDialogOpen':
      return {
        ...state,
        safetyDialogOpen: action.open,
      };
    default:
      return state;
  }
};

const buildPrescriptionPayload = ({
  patientId,
  encounterId,
  admissionCaseId,
  dischargeCaseId,
  formData,
  marGenerationAvailable,
  generateMAR,
  marDays,
  overrideReason,
  prnPolicyAvailable,
}) => {
  const data = {
    patient: patientId,
    medication_name: formData.medication_name.trim(),
    dosage: formData.dosage.trim(),
    route: formData.route,
    frequency: formData.frequency,
    start_date: formData.start_date,
  };

  if (formData.inventory_item_id) {
    data.inventory_item_id = formData.inventory_item_id;
    if (prnPolicyAvailable && formData.frequency !== 'prn') data.scheduled_stock_policy = scheduledStockPolicyPayload(formData);
  }

  if (encounterId) {
    data.encounter_id = encounterId;
  }

  if (admissionCaseId) {
    data.admission_case_id = admissionCaseId;
  }
  if (dischargeCaseId) {
    data.discharge_case_id = dischargeCaseId;
  }

  if (prnPolicyAvailable && formData.frequency === 'prn') {
    data.prn_policy = prnPolicyPayload(formData);
  } else if (marGenerationAvailable) {
    data.generate_mar = generateMAR ? 'yes' : 'no';
    data.mar_days = marDays;
  }

  if (formData.duration_days) {
    data.duration_days = Number(formData.duration_days);
  }

  if (formData.instructions.trim()) {
    data.instructions = formData.instructions.trim();
  }

  if (formData.reason.trim()) {
    data.reason = formData.reason.trim();
  }

  if (overrideReason) {
    data.safety_override_reason = overrideReason;
  }

  return data;
};

const AddPrescriptionSlideOver = (props) => {
  // Only callers without a Chronicle target (e.g. discharge supply) use the
  // patient fallback. An explicitly unlinked prescription stays unlinked.
  const admissionCaseId = props.encounter?.admission_id || props.encounter?.admission_case_id
    || (isRustV2ApiMode() && props.encounter !== undefined
      ? null
      : props.patient?.local_data?.current_admission_id || props.patient?.current_admission_id || null);
  return (
    <AddPrescriptionSlideOverContent
      key={JSON.stringify([props.open, props.patient?.local_data?.id || props.patient?.id,
        props.encounter?.id || props.encounter?.encounter_id, props.dischargeCaseId, admissionCaseId])}
      {...props}
      admissionCaseId={admissionCaseId}
    />
  );
};

const AddPrescriptionSlideOverContent = ({
  open,
  onClose,
  patient,
  admissionCaseId,
  encounter = null,
  dischargeCaseId = null,
  onPrescriptionCreated
}) => {
  // Get patient ID
  const patientId = patient?.local_data?.id || patient?.id;
  const rustV2Mode = isRustV2ApiMode();
  const encounterId = encounter?.id || encounter?.encounter_id || null;
  const takeHome = rustV2Mode && Boolean(dischargeCaseId);
  const marGenerationAvailable = !rustV2Mode || (Boolean(admissionCaseId) && !takeHome);
  const drugSafetyEnhancementsAvailable = !rustV2Mode;
  const creationInFlightRef = useRef(false);
  const savedPrescriptionRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const queryClient = useQueryClient();

  const [state, dispatch] = useReducer(
    prescriptionReducer,
    marGenerationAvailable,
    createPrescriptionState,
  );
  const {
    formData,
    generateMAR,
    marDays,
    selectedRxcui,
    errors,
    safetyCheckPending,
    safetyDialogOpen,
    safetyAlerts,
    hasCriticalAlerts,
    writeUnconfirmed,
  } = state;

  // Check if patient is admitted (for MAR generation hint)
  const isPatientAdmitted = patient?.local_data?.current_admission || patient?.is_admitted || false;

  // Hooks for drug safety - only fetch when slide-over is open
  const safetyCheck = useSafetyCheck();
  const { data: allergiesData, isError: allergiesUnavailable, isLoading: checkingAllergies } = usePatientAllergies(patientId, { enabled: open });

  // Fetch drug forms when medication is selected and slide-over is open
  const { data: drugFormsData, isLoading: isLoadingForms } = useDrugForms(selectedRxcui, {
    enabled: open && drugSafetyEnhancementsAvailable && !!selectedRxcui,
  });
  const drugForms = drugFormsData?.forms || [];

  // API mutation
  const createPrescriptionMutation = useMutation({
    retry: false,
    mutationFn: async (data) => {
      const response = await createPrescriptionRequest(data);
      return response;
    },
    onSuccess: (data) => {
      void invalidatePrescriptionMutationQueries(queryClient, {
        prescriptionId: data?.id,
        patientId,
      });
      queryClient.invalidateQueries({ queryKey: patientKeys.detail(patientId) });
    }
  });

  // Handle medication selection from autocomplete
  const handleMedicationSelect = (medication) => {
    dispatch({
      type: 'medicationSelected',
      name: medication.name,
      rxcui: drugSafetyEnhancementsAvailable ? medication.rxcui : null,
    });
  };

  // Handle drug form selection - auto-populate dosage and route
  const handleDrugFormSelect = (formRxcui) => {
    const selectedForm = drugForms.find(f => f.rxcui === formRxcui);
    if (selectedForm) {
      dispatch({
        type: 'drugFormSelected',
        dosage: selectedForm.strength,
        route: selectedForm.route,
      });
    }
  };

  // Handle input change
  const updatePrescriptionField = (field, value) => {
    dispatch({ type: 'fieldChanged', field, value });
  };

  // Validate form
  const validate = () => {
    const newErrors = {};

    if (!formData.medication_name.trim()) {
      newErrors.medication_name = 'Medication name is required';
    }

    if (!formData.dosage.trim()) {
      newErrors.dosage = 'Dosage is required';
    }

    if (!formData.route) {
      newErrors.route = 'Route is required';
    }

    if (!formData.frequency) {
      newErrors.frequency = 'Frequency is required';
    }
    if (formData.duration_days && (!Number.isInteger(Number(formData.duration_days)) || Number(formData.duration_days) < 1)) {
      newErrors.duration_days = 'Enter a whole number of at least one day.';
    }
    if (rustV2Mode && formData.frequency === 'prn') Object.assign(newErrors, validatePrnPolicyForm(formData));
    if (rustV2Mode && formData.frequency !== 'prn' && formData.inventory_item_id) Object.assign(newErrors, validateScheduledStockForm(formData));
    if (rustV2Mode && formData.frequency !== 'prn' && generateMAR && !formData.inventory_item_id) newErrors.scheduled_stock_units_per_dose = 'Choose a stock item and review its units per dose, or turn off MAR generation to save an unlinked prescription.';
    if (takeHome && (!formData.inventory_item_id || formData.inventory_item_controlled)) {
      newErrors.inventory_item_id = 'Choose an eligible pharmacy stock item.';
    }
    if ([...formData.instructions.trim()].length > 4000) newErrors.instructions = 'Use 4000 characters or fewer.';
    if ([...formData.reason.trim()].length > 2000) newErrors.reason = 'Use 2000 characters or fewer.';

    dispatch({ type: 'validationFailed', errors: newErrors });
    return Object.keys(newErrors).length === 0;
  };

  // Perform drug safety check
  const performSafetyCheck = async () => {
    if (!validate()) return false;

    if (!drugSafetyEnhancementsAvailable) {
      return true;
    }

    dispatch({ type: 'safetyCheckStarted' });

    try {
      const result = await safetyCheck.mutateAsync({
        patient_id: patientId,
        medication_name: formData.medication_name.trim(),
      });

      dispatch({
        type: 'safetyCheckCompleted',
        alerts: result.alerts || [],
        hasCriticalAlerts: result.has_critical_alerts || false,
        openDialog: Boolean(result.has_alerts),
      });

      // If there are alerts, show the safety dialog
      if (result.has_alerts) {
        return false;
      }

      // No alerts, proceed with prescription
      return true;
    } catch (error) {
      // Check for permission-related errors
      const errorMsg = error.message?.toLowerCase() || '';
      if (errorMsg.includes('practitioner') || errorMsg.includes('doctor') || errorMsg.includes('permission')) {
        toast.error('Only doctors can prescribe medications');
      } else {
        toast.error('Safety check failed. Please try again.');
      }
      dispatch({
        type: 'safetyCheckCompleted',
        alerts: [],
        hasCriticalAlerts: false,
        openDialog: false,
      });
      return false;
    }
  };

  // Handle submit
  const handleSubmit = async () => {
    if (creationInFlightRef.current || savedPrescriptionRef.current || writeUnconfirmed) return;
    // Perform safety check first
    const canProceed = await performSafetyCheck();
    if (!canProceed) return;

    await createPrescription();
  };

  // Create prescription (called after safety check passes)
  const createPrescription = async (overrideReason = '') => {
    if (creationInFlightRef.current || savedPrescriptionRef.current || writeUnconfirmed) return;
    creationInFlightRef.current = true;
    const data = buildPrescriptionPayload({
      patientId,
      encounterId,
      admissionCaseId,
      dischargeCaseId: takeHome ? dischargeCaseId : null,
      formData,
      marGenerationAvailable,
      generateMAR,
      marDays,
      overrideReason,
      prnPolicyAvailable: rustV2Mode,
    });

    try {
      const result = await createPrescriptionMutation.mutateAsync(data);
      savedPrescriptionRef.current = result;
      if (!mountedRef.current) return;
      emitOnboardingEvent('chronicle.prescription_created', {
        success: true,
        prescription_id: result?.id || null,
        patient_id: patientId || null,
      });

      if (result.mar_generation_status === 'skipped') {
        toast.success(result.mar_generation?.skipped_reason === 'prn'
          ? 'Prescription saved. As-needed doses are not automatically scheduled.'
          : 'Prescription saved. No scheduled MAR entries were created.');
      } else if (result.mar_generation_status === 'failed') {
        toast.warning('Prescription saved. MAR entries were not generated.', {
          description: 'Review the medication administration record before scheduling doses. Do not recreate the prescription.',
        });
      } else if (result.mar_generation_status === 'unconfirmed') {
        toast.warning('Prescription saved. MAR generation could not be confirmed.', {
          description: 'Check the medication administration record before scheduling doses. Do not recreate the prescription.',
        });
      } else if (result.mar_generated) {
        toast.success('Prescription created and MAR entries generated for nursing');
      } else {
        toast.success('Prescription created successfully');
      }
      // Also invalidate MAR/medication queries
      queryClient.invalidateQueries({ queryKey: nursingKeys.patientMarAll() });
      queryClient.invalidateQueries({ queryKey: nursingKeys.pendingDispensingAll() });
      queryClient.invalidateQueries({ queryKey: nursingKeys.medicationAdministrationsAll() });
      onPrescriptionCreated?.();
    } catch (err) {
      if (savedPrescriptionRef.current || !mountedRef.current) return;
      if (rustV2Mode && (err?.name === 'PrescriptionWriteUnconfirmedError' || err?.name === 'AbortError')) {
        dispatch({ type: 'writeUnconfirmed' });
        void invalidatePrescriptionMutationQueries(queryClient, { patientId });
        return;
      }
      if (err?.name === 'PrescriptionStockUnitChangedError') {
        dispatch({ type: 'stockSelected', item: null });
        toast.error('The stock unit changed. Choose the medication again and review the dose limits.');
        return;
      }
      const errorMsg = err.message?.toLowerCase() || '';
      if (errorMsg.includes('practitioner') || errorMsg.includes('doctor') || errorMsg.includes('permission')) {
        toast.error('Only doctors can prescribe medications');
      } else {
        toast.error(err.message || 'Failed to create prescription');
      }
    } finally {
      creationInFlightRef.current = false;
      if (savedPrescriptionRef.current && mountedRef.current) onClose();
    }
  };

  // Handle safety dialog proceed
  const handleSafetyProceed = (overrideReason) => {
    dispatch({ type: 'setSafetyDialogOpen', open: false });
    void createPrescription(overrideReason);
  };

  // Handle safety dialog cancel
  const handleSafetyCancel = () => {
    dispatch({ type: 'setSafetyDialogOpen', open: false });
    toast.info('Prescription cancelled due to safety alerts');
  };

  // Handle close
  const handleClose = () => {
    if (creationInFlightRef.current || safetyCheckPending || safetyDialogOpen) return;
    dispatch({ type: 'reset', marGenerationAvailable });
    onClose();
  };

  // Get patient display name
  const patientName = patient?.local_data?.user_details
    ? `${patient.local_data.user_details.first_name || ''} ${patient.local_data.user_details.last_name || ''}`.trim()
    : patient?.name || 'Patient';

  return (
    <SlideOver widthKey="prescription"
      open={open}
      onClose={handleClose}
      title="Prescribe Medication"
      data-chronicle-split=""
      data-chronicle-slideover="open"
      className="lg:max-w-none"
      bodyClassName="contents"
      header={<PrescriptionSlideOverHeader busy={createPrescriptionMutation.isPending || safetyCheckPending} patientName={patientName} onClose={handleClose} />}
    >
      <PatientAllergyWarning allergiesData={allergiesData} unavailable={allergiesUnavailable} loading={checkingAllergies} />
      {writeUnconfirmed ? <Alert role="alert" variant="destructive" className="mx-6 mt-4 w-auto"><AlertDescription>The prescription may have been saved. Close this panel and review the medication list before prescribing it again.</AlertDescription></Alert> : null}
      <PrescriptionFormContent
        formData={formData}
        errors={errors}
        selectedRxcui={selectedRxcui}
        drugForms={drugForms}
        isLoadingForms={isLoadingForms}
        drugSafetyEnhancementsAvailable={drugSafetyEnhancementsAvailable}
        clinicalTextFieldsAvailable
        medicationCatalogAvailable={rustV2Mode && open}
        prnPolicyAvailable={rustV2Mode}
        onStockSelect={(item) => dispatch({ type: 'stockSelected', item })}
        marGenerationAvailable={marGenerationAvailable}
        generateMAR={generateMAR}
        marDays={marDays}
        isPatientAdmitted={isPatientAdmitted}
        onMedicationSelect={handleMedicationSelect}
        onDrugFormSelect={handleDrugFormSelect}
        onFieldChange={updatePrescriptionField}
        onGenerateMARChange={(value) => dispatch({
          type: 'setGenerateMAR',
          value,
        })}
        onMarDaysChange={(value) => dispatch({
          type: 'setMarDays',
          value,
        })}
      />
      <PrescriptionSlideOverFooter
        isCreating={createPrescriptionMutation.isPending}
        safetyCheckPending={safetyCheckPending}
        submitBlocked={writeUnconfirmed}
        onCancel={handleClose}
        onSubmit={handleSubmit}
      />

      {/* Drug Safety Dialog */}
      <DrugSafetyDialog
        open={safetyDialogOpen}
        onOpenChange={(nextOpen) => dispatch({
          type: 'setSafetyDialogOpen',
          open: nextOpen,
        })}
        alerts={safetyAlerts}
        hasCriticalAlerts={hasCriticalAlerts}
        medicationName={formData.medication_name}
        onProceed={handleSafetyProceed}
        onCancel={handleSafetyCancel}
        allowOverride={true}
        loading={createPrescriptionMutation.isPending}
      />
    </SlideOver>
  );
};

export default AddPrescriptionSlideOver;
export { AddPrescriptionSlideOver };
