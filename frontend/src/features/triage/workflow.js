import { userHasCapability } from '@/shared/lib/access';

export function triageEntryStatus(entry, isRustV2) {
  return isRustV2 ? entry?.v2_status : entry?.status;
}

export function canHandOffTriageToClinic(user) {
  const features = user?.accessContext?.features;
  return Array.isArray(features) && ['emergency', 'appointments', 'encounters'].every((feature) => features.includes(feature))
    && ['nursing.task.manage', 'appointment.manage', 'appointment.view', 'patient.demographics.view']
      .every((permission) => userHasCapability(user, permission))
    && user?.accessContext?.patient_visibility?.includes('demographics');
}

export function triageActionsFor(entry, isRustV2) {
  const status = triageEntryStatus(entry, isRustV2);
  const waiting = status === 'waiting';
  const assigned = status === 'assigned';
  return {
    assess: waiting || (isRustV2 && assigned),
    assign: isRustV2 ? waiting || assigned : status === 'triaged',
    cancel: waiting || (!isRustV2 && status === 'triaged'),
  };
}
