import { afterEach, expect, it } from 'vitest';
import { canMountChronicleWorkspace } from '@/features/patients/chronicle/workspaceRegistry';
import { chronicleClinicalPermissions } from '../clinicalPermissions';
const runtime = window.__HMS_RUNTIME_CONFIG__;
afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = runtime; });
it('requires authoritative Full proof for hosted full workflows and exact action grants for note/vitals/prescription', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const full = { clinicalPermissions: { can_view_full_clinical: true } };
  for (const id of ['note', 'vitals', 'prescription', 'handover', 'fluids', 'wardRound', 'treatmentSheet', 'medicationHistory', 'consultation', 'discharge', 'labs', 'referral', 'receiveRecord', 'copilot', 'crossFacility', 'noteTemplatePreview']) { expect(canMountChronicleWorkspace(id, {})).toBe(false); expect(canMountChronicleWorkspace(id, { clinicalPermissions: { can_view_full_clinical: false } })).toBe(false); }
  for (const [id, flag] of [['note', 'can_add_note'], ['vitals', 'can_record_vitals'], ['prescription', 'can_prescribe']]) { expect(canMountChronicleWorkspace(id, full)).toBe(false); expect(canMountChronicleWorkspace(id, { clinicalPermissions: { ...full.clinicalPermissions, [flag]: true } })).toBe(true); }
  expect(canMountChronicleWorkspace('handover', full)).toBe(false);
});
it('preserves demographic insurance and scalar vital trends but denies fluid trends without Full proof', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  expect(canMountChronicleWorkspace('insurance', {})).toBe(true); expect(canMountChronicleWorkspace('trends', { initialTrendTab: 'vitals' })).toBe(true); expect(canMountChronicleWorkspace('trends', {})).toBe(true); expect(canMountChronicleWorkspace('trends', { initialTrendTab: 'fluids' })).toBe(false); expect(canMountChronicleWorkspace('trends', { initialTrendTab: 'fluids', canViewNursingClinical: true, clinicalPermissions: { can_view_full_clinical: true } })).toBe(true);
});

it('keeps the lab workspace mounted only while current Rust clinical proof permits ordering', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const admits = permissions => canMountChronicleWorkspace('labs', {
    clinicalPermissions: chronicleClinicalPermissions({ permissions }, true),
  });
  expect(admits({ can_view_full_clinical: true, can_order_labs: true })).toBe(true);
  expect(admits({ can_view_full_clinical: true, can_order_labs: false })).toBe(false);
  expect(admits({ can_view_full_clinical: true })).toBe(false);
  expect(admits({ can_view_full_clinical: false, can_order_labs: true })).toBe(false);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
  expect(canMountChronicleWorkspace('labs', {})).toBe(true);
});

it('does not grant the retired Ward Round mode under any clinical proof', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  expect(canMountChronicleWorkspace('wardRound', {
    clinicalPermissions: { can_view_full_clinical: true, can_add_note: true, can_order_labs: true },
  })).toBe(false);
});

it('allows preview under authoritative Full read proof without an Add note grant', () => { window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; expect(canMountChronicleWorkspace('noteTemplatePreview', { clinicalPermissions: { can_view_full_clinical: true, can_add_note: false } })).toBe(true); });

it.each(['crossFacility', 'receiveRecord'])('allows %s only on the legacy transport', (id) => {
  const context = { clinicalPermissions: { can_view_full_clinical: true } };
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  expect(canMountChronicleWorkspace(id, context)).toBe(false);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
  expect(canMountChronicleWorkspace(id, context)).toBe(true);
});

it('requires current consent authority independently of full clinical access', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  expect(canMountChronicleWorkspace('patientConsent', { clinicalPermissions: { can_view_full_clinical: true } })).toBe(false);
  expect(canMountChronicleWorkspace('patientConsent', { canUsePatientConsent: true })).toBe(true);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
  expect(canMountChronicleWorkspace('patientConsent', { canUsePatientConsent: true })).toBe(false);
});

it.each(['fluids', 'handover', 'medicationHistory', 'treatmentSheet', 'trends'])('rechecks nursing proof before each %s mount', workspace => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const context = {
    clinicalPermissions: { can_view_full_clinical: true }, initialTrendTab: 'fluids',
    requestedTreatmentSheetAdmissionId: 'active', writableAdmissionId: 'active',
  };
  expect(canMountChronicleWorkspace(workspace, context)).toBe(false);
  expect(canMountChronicleWorkspace(workspace, { ...context, canViewNursingClinical: true })).toBe(true);
  expect(canMountChronicleWorkspace(workspace, { ...context, canViewNursingClinical: false })).toBe(false);
  expect(canMountChronicleWorkspace(workspace, { ...context, canViewNursingClinical: true, clinicalPermissions: {} })).toBe(false);
});

it('limits MAR to current admission or a matching internal course handoff', () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const context = {
    clinicalPermissions: { can_view_full_clinical: true }, canViewNursingClinical: true,
    requestedTreatmentSheetAdmissionId: 'earlier', writableAdmissionId: 'active',
    selectedAdmissionId: 'earlier', patientId: 'one',
    selectedEncounter: { patient_id: 'one', admission_id: 'earlier' },
  };
  const admits = overrides => canMountChronicleWorkspace('treatmentSheet', { ...context, ...overrides });
  expect(admits({})).toBe(false);
  expect(admits({ requestedTreatmentSheetAdmissionId: null })).toBe(false);
  expect(admits({ courseAdmissionId: 'earlier' })).toBe(true);
  expect(admits({ courseAdmissionId: 'earlier', selectedAdmissionId: 'different' })).toBe(false);
  expect(admits({ courseAdmissionId: 'earlier', patientId: 'two' })).toBe(false);
  expect(admits({ courseAdmissionId: 'earlier', chronicleAllHistory: true })).toBe(false);
});
