import { describe, expect, it, vi } from 'vitest';

import { labKeys } from '@/features/laboratory/hooks';
import { laboratoryApi } from '@/features/laboratory/api';
import { drugSafetyKeys } from '@/hooks/useDrugSafetyQueries';
import { drugSafetyApi } from '@/shared/api/drugSafety';
import { IMMUTABLE_METADATA_GC_TIME } from '@/lib/react-query';
import {
  buildChronicleWorkspaceProps,
  canMountChronicleWorkspace,
  chronicleWorkspaceIds,
  chronicleWorkspaceLoaders,
  getChronicleAdmissionReference,
  prefetchChronicleWorkspaceResources,
} from '@/features/patients/chronicle/workspaceRegistry';

describe('chronicle workspace registry', () => {
  it.each(['patientConsent', 'configuredCharts'])('binds %s identity to the selected patient', (id) => {
    const patient = {
      id: 'patient-1', name: 'Synthetic patient',
      local_data: { id: 'patient-1', medical_record_number: 'TEST-001' },
    };
    const build = (selected) => buildChronicleWorkspaceProps(id, { patientId: 'patient-1', patient: selected });
    expect(build(patient)).toMatchObject({ patientName: patient.name, patientCode: 'TEST-001' });
    for (const mismatch of [
      { ...patient, id: 'patient-2' },
      { ...patient, local_data: { ...patient.local_data, id: 'patient-2' } },
    ]) {
      expect(build(mismatch)).not.toHaveProperty('patientName');
      expect(build(mismatch)).not.toHaveProperty('patientCode');
    }
  });

  it('exposes the expected workspace ids in a stable order', () => {
    expect(chronicleWorkspaceIds).toEqual([
      'copilot',
      'note',
      'noteTemplatePreview',
      'vitals',
      'configuredCharts',
      'prescription',
      'labs',
      'referral',
      'referralResponse',
      'patientConsent',
      'crossFacility',
      'receiveRecord',
      'medicationHistory',
      'treatmentSheet',
      'medicationCourses',
      'fluids',
      'handover',
      'admissionAdvisory',
      'admissionMove',
      'trends',
      'insurance',
      'consultation',
      'discharge',
    ]);
  });

  it('rejects retired and unknown workspaces before import even with full access', () => {
    const loaders = { wardRound: vi.fn(), unknown: vi.fn() };
    for (const id of Object.keys(loaders)) {
      const context = { clinicalPermissions: { can_view_full_clinical: true } };
      expect(canMountChronicleWorkspace(id, context)).toBe(false);
      expect(buildChronicleWorkspaceProps(id, context)).toBeNull();
      expect(chronicleWorkspaceLoaders[id]).toBeUndefined();
      prefetchChronicleWorkspaceResources(id, { loaders });
      expect(loaders[id]).not.toHaveBeenCalled();
    }
  });

  it('builds note workspace props with edit data taking precedence over copy-forward data', () => {
    const props = buildChronicleWorkspaceProps('note', {
      patient: { id: 'patient-1' },
      activeEncounter: { id: 'enc-1' },
      editNoteData: {
        noteId: 'note-1',
        template: { id: 'template-edit' },
        data: { title: 'Edited' },
      },
      copyForwardData: {
        template: { id: 'template-copy' },
        data: { title: 'Copied' },
      },
      onClose: vi.fn(),
      onNoteCreated: vi.fn(),
    });

    expect(props).toMatchObject({
      open: true,
      editNoteId: 'note-1',
      initialTemplate: { id: 'template-edit' },
      initialData: { title: 'Edited' },
    });
  });

  it('passes routed note draft overrides to the note workspace', () => {
    const props = buildChronicleWorkspaceProps('note', {
      patient: { id: 'patient-1' },
      noteDraft: {
        noteType: 'doctor_note',
        title: 'Discharge summary',
      },
      onClose: vi.fn(),
      onNoteCreated: vi.fn(),
    });

    expect(props).toMatchObject({
      open: true,
      noteDraftOverrides: {
        noteType: 'doctor_note',
        title: 'Discharge summary',
      },
    });
  });

  it('prefers the requested discharge admission when building admission-scoped workspace props', () => {
    const props = buildChronicleWorkspaceProps('discharge', {
      patient: {
        local_data: { current_admission_id: 'admission-current' },
      },
      requestedDischargeAdmissionId: 'admission-requested',
      onClose: vi.fn(),
      onDischargeCompleted: vi.fn(),
    });

    expect(props.admission).toEqual({ id: 'admission-requested' });
  });

  it('binds handover to the selected Chronicle admission before falling back to current admission',()=>{
    const context={patient:{current_admission_id:'current-admission'},selectedAdmissionId:'selected-admission',clinicalPermissions:{can_view_full_clinical:true}};
    expect(buildChronicleWorkspaceProps('handover',context)).toMatchObject({admission:{id:'selected-admission'},clinicalPermissions:{can_view_full_clinical:true}});
    expect(buildChronicleWorkspaceProps('handover',{...context,selectedAdmissionId:null}).admission).toEqual({id:'current-admission'});
  });

  it('binds outpatient handover to the explicitly selected encounter and its recorded visit', () => {
    const context = {
      patient: { current_admission_id: 'another-admission' },
      selectedEncounterId: 'selected-encounter',
      selectedEncounter: { id: 'selected-encounter', visit_id: 'recorded-visit', encounter_type: 'outpatient', status: 'in-progress' },
    };
    expect(buildChronicleWorkspaceProps('handover', context)).toMatchObject({
      admission: null,
      outpatient: { encounterId: 'selected-encounter', visitId: 'recorded-visit', active: true },
    });
    const closed = { ...context, selectedEncounter: { ...context.selectedEncounter, status: 'completed' } };
    expect(buildChronicleWorkspaceProps('handover', closed).outpatient.active).toBe(false);
    expect(buildChronicleWorkspaceProps('handover', { ...context, selectedEncounterId: 'other' }).outpatient).toBeNull();
    expect(buildChronicleWorkspaceProps('handover', { ...context, selectedEncounter: { ...context.selectedEncounter, visit_id: null } })).toMatchObject({ outpatientUnavailable: true, outpatient: null, admission: null });
    expect(buildChronicleWorkspaceProps('handover', { ...context, chronicleAllHistory: true }).outpatient).toBeNull();
    expect(buildChronicleWorkspaceProps('handover', { ...context, selectedAdmissionId: 'reviewed-admission' }).admission.id).toBe('reviewed-admission');
  });

  it('builds historical medication workspace props without requiring an admission', () => {
    const props = buildChronicleWorkspaceProps('medicationHistory', {
      patient: { id: 'patient-1' },
      onClose: vi.fn(),
    });

    expect(props).toMatchObject({
      open: true,
      patient: { id: 'patient-1' },
    });
  });

  it('builds treatment sheet workspace props with the requested admission', () => {
    const props = buildChronicleWorkspaceProps('treatmentSheet', {
      patient: {
        local_data: { current_admission_id: 'admission-current' },
      },
      requestedTreatmentSheetAdmissionId: 'admission-requested',
      onClose: vi.fn(),
    });

    expect(props).toMatchObject({
      open: true,
      admission: { id: 'admission-requested' },
    });
  });

  it('builds fluid workspace props as history-only when no active admission or encounter exists', () => {
    const props = buildChronicleWorkspaceProps('fluids', {
      patient: { id: 'patient-1' },
      activeEncounter: null,
      onClose: vi.fn(),
      onFluidRecorded: vi.fn(),
    });

    expect(props.allowEntry).toBe(false);
    expect(props.admission).toBeNull();
  });

  it('passes scoped visit context into the trend review workspace', () => {
    const props = buildChronicleWorkspaceProps('trends', {
      patient: { id: 'patient-1' },
      selectedEncounterId: 'enc-1',
      selectedAdmissionId: 'adm-1',
      chronicleAllHistory: false,
      initialTrendTab: 'fluids',
      onClose: vi.fn(),
    });

    expect(props).toMatchObject({
      open: true,
      encounterId: 'enc-1',
      admissionId: 'adm-1',
      allHistory: false,
      initialTab: 'fluids',
    });
  });

  it('prefetches prescription workspace dependencies with patient-scoped allergy data', async () => {
    const loaders = {
      prescription: vi.fn(),
    };
    const queryClient = {
      prefetchQuery: vi.fn(),
    };

    prefetchChronicleWorkspaceResources('prescription', {
      patientLocalId: 'patient-1',
      queryClient,
      loaders,
    });

    expect(loaders.prescription).toHaveBeenCalledTimes(1);
    expect(queryClient.prefetchQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: drugSafetyKeys.patientAllergies('patient-1'),
      }),
    );

    const [{ queryFn }] = queryClient.prefetchQuery.mock.calls[0];
    const allergySpy = vi
      .spyOn(drugSafetyApi, 'getPatientAllergies')
      .mockResolvedValueOnce({ count: 0, allergies: [] });
    const signal = new AbortController().signal;

    await queryFn({ signal });

    expect(allergySpy).toHaveBeenCalledWith('patient-1', { signal });
    allergySpy.mockRestore();
  });

  it('loads the trend review workspace without extra metadata prefetches', () => {
    const loaders = {
      trends: vi.fn(),
    };
    const queryClient = {
      prefetchQuery: vi.fn(),
    };

    prefetchChronicleWorkspaceResources('trends', {
      patientLocalId: 'patient-1',
      queryClient,
      loaders,
    });

    expect(loaders.trends).toHaveBeenCalledTimes(1);
    expect(queryClient.prefetchQuery).not.toHaveBeenCalled();
  });

  it('normalizes admission references to the current patient admission when no override is provided', () => {
    expect(
      getChronicleAdmissionReference({
        local_data: { current_admission_id: 'admission-1' },
      }),
    ).toEqual({ id: 'admission-1' });
    expect(getChronicleAdmissionReference({ current_admission_id: 'admission-2' })).toEqual({
      id: 'admission-2',
    });
    expect(getChronicleAdmissionReference({})).toBeNull();
  });

  it('prefetches lab workspace metadata queries together', async () => {
    const loaders = {
      labs: vi.fn(),
    };
    const queryClient = {
      prefetchQuery: vi.fn(),
    };

    prefetchChronicleWorkspaceResources('labs', {
      queryClient,
      loaders,
    });

    expect(loaders.labs).toHaveBeenCalledTimes(1);
    expect(queryClient.prefetchQuery).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        queryKey: labKeys.testsList({}),
        staleTime: Infinity,
        gcTime: IMMUTABLE_METADATA_GC_TIME,
      }),
    );
    expect(queryClient.prefetchQuery).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        queryKey: labKeys.panelsList({}),
        staleTime: Infinity,
        gcTime: IMMUTABLE_METADATA_GC_TIME,
      }),
    );

    const labTestsSpy = vi.spyOn(laboratoryApi, 'getLabTests').mockResolvedValueOnce([]);
    const labPanelsSpy = vi.spyOn(laboratoryApi, 'getLabPanels').mockResolvedValueOnce([]);
    const signal = new AbortController().signal;

    await queryClient.prefetchQuery.mock.calls[0][0].queryFn({ signal });
    await queryClient.prefetchQuery.mock.calls[1][0].queryFn({ signal });

    expect(labTestsSpy).toHaveBeenCalledWith({}, { signal });
    expect(labPanelsSpy).toHaveBeenCalledWith({}, { signal });

    labTestsSpy.mockRestore();
    labPanelsSpy.mockRestore();
  });
});

it('binds template preview to explicit selected encounter, including all-history null, without active fallback', () => {
  expect(buildChronicleWorkspaceProps('noteTemplatePreview', { patient: { id: 'synthetic' }, activeEncounter: { id: 'active' }, selectedEncounter: null }).encounter).toBeNull();
  expect(buildChronicleWorkspaceProps('noteTemplatePreview', { selectedEncounter: { id: 'selected' }, activeEncounter: { id: 'active' } }).encounter.id).toBe('selected');
});
