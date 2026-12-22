import { ROLES } from '@/shared/constants/roles';

// Optional previews use current authorization facts; a compatibility role is
// navigation metadata and cannot grant a protected Rust read.
export function optionalReadAccess(user) {
  // Stock has no patient-facing previews, even while older grants are being revoked.
  const stockOnly = (user?.role || user?.user_type) === ROLES.STORE_KEEPER;
  const capabilities = Array.isArray(user?.adminAccess?.capabilities) ? user.adminAccess.capabilities : [];
  const features = Array.isArray(user?.accessContext?.features) ? user.accessContext.features : [];
  const visibility = Array.isArray(user?.accessContext?.patient_visibility) ? user.accessContext.patient_visibility : [];
  const allows = (permissions, requiredFeatures, demographics = false) => Boolean(user) && !stockOnly
    && permissions.every((permission) => capabilities.includes(permission))
    && requiredFeatures.every((feature) => features.includes(feature))
    && (!demographics || (capabilities.includes('patient.demographics.view') && visibility.includes('demographics')));

  return {
    notifications: allows(['notification.view'], ['dashboards']),
    dashboardSnapshot: allows(['dashboard.view'], ['dashboards']),
    appointmentPreview: allows(['appointment.view'], ['appointments'], true),
    wardWork: allows(['ward.view'], ['wards'], true),
  };
}
