import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { userHasCapability } from '@/shared/lib/access';

export const schedulingPaths = {
  list: '/appointments',
  create: '/appointments/create',
  createAlias: '/appointments/new',
  series: '/appointments/series/:id',
  detail: '/appointments/:id',
  edit: '/appointments/:id/edit',
};

export function usesAppointmentSessionFeature(path) {
  return isRustV2ApiMode() && Object.values(schedulingPaths).includes(path);
}

export function canReadAppointments(user) {
  return Boolean(userHasCapability(user, 'appointment.view')
    && userHasCapability(user, 'patient.demographics.view')
    && user?.accessContext?.features?.includes('appointments')
    && user?.accessContext?.patient_visibility?.includes('demographics'));
}

export function canManageAppointments(user) {
  return canReadAppointments(user) && userHasCapability(user, 'appointment.manage');
}
