import { v2Api } from '@/lib/api/v2/client';
import { acknowledgeWriteResponse, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { systemApi } from '@/shared/api/system';
import { userHasCapability } from '@/shared/lib/access';
import { validId } from '../organization/model';
import { AppointmentUnconfirmedError, authorityAppointmentApi } from './api';
import { hasAppointmentAccess, utcInstant } from './authorityAppointment';

// Each choice grants exactly one permission. Visibility and the feature that
// accompanies it are reviewed together and expire with this assignment.
const choices = [
  ['View facility services', 'system.deployment_capabilities.view'],
  ['View patient demographics', 'patient.demographics.view', 'patients', 'demographics'],
  ['Register patients', 'patient.create', 'patients'],
  ['Update patient details', 'patient.update', 'patients'],
  ['View appointments and visits', 'appointment.view', 'appointments'],
  ['Manage appointments and intake', 'appointment.manage', 'appointments'],
  ['View encounters', 'encounter.view', 'encounters'],
  ['Manage encounters', 'encounter.manage', 'encounters'],
  ['View clinical summaries', 'clinical_documentation.view', 'encounters', 'clinical_summary'],
  ['View full clinical records', 'clinical_documentation.view', 'encounters', 'full_clinical'],
  ['Manage clinical notes', 'clinical_documentation.manage', 'encounters'],
  ['View wards', 'ward.view', 'wards'],
  ['Manage wards and beds', 'ward.manage_beds', 'wards'],
  ['Manage admissions', 'admission.manage', 'admissions'],
  ['Manage inpatient nursing tasks', 'nursing.task.manage', 'nursing'],
  ['Manage emergency triage', 'nursing.task.manage', 'emergency'],
  ['Manage inpatient nursing and emergency triage', 'nursing.task.manage', ['nursing', 'emergency']],
  ['Manage referrals', 'referral.manage', 'referrals'],
].map(([label, permission, feature, visibility = null]) => ({
  label, permission, visibility, features: [feature].flat().filter(Boolean),
  key: [permission, feature, visibility].flat().filter(Boolean).join('/'),
}));

export function canAssignServices(user) {
  return hasAppointmentAccess(user) && Boolean(user.accessContext.facility_id)
    && userHasCapability(user, 'admin.staff.manage')
    && userHasCapability(user, 'system.deployment_capabilities.view');
}

export function permissionChoices(user, profile) {
  if (!canAssignServices(user) || profile?.facility_id !== user.accessContext.facility_id
    || profile.features?.admin !== true || !Array.isArray(profile.permissions)) return [];
  return choices.filter(({ permission, features }) => profile.permissions.includes(permission)
    && features.every(feature => profile.features[feature] === true));
}

export function reviewPermission(user, profile, { staff, choice, reason, end }) {
  const option = permissionChoices(user, profile).find(row => row.key === choice);
  if (!option || !staff?.active || !validId(staff.userId) || staff.userId === user.id) {
    throw new Error('Select another active staff member and an available permission.');
  }
  const reasonCode = reason.trim();
  if (!reasonCode || new TextEncoder().encode(reasonCode).length > 48) throw new Error('Enter a reason code of up to 48 bytes.');
  return {
    staff, option, facility: profile.facility_code, body: {
      grantee_user_id: staff.userId, permission_code: option.permission, scope_type: 'facility', scope_id: null,
      starts_at: null, ends_at: utcInstant(end), reason_code: reasonCode,
      service_features: option.features, patient_visibility: option.visibility,
    },
  };
}

function matches(saved, { staff, body }) {
  return validId(saved?.id) && saved.status === 'active' && saved.grantee_user_id === staff.userId
    && saved.grantee_display_name === staff.label && saved.permission_code === body.permission_code
    && saved.scope_type === 'facility' && saved.scope_id === null && Number.isFinite(Date.parse(saved.starts_at))
    && (body.ends_at ? Date.parse(saved.ends_at) === Date.parse(body.ends_at) : saved.ends_at === null)
    && saved.patient_visibility === body.patient_visibility && Array.isArray(saved.service_features)
    && saved.service_features.length === body.service_features.length && body.service_features.every(feature => saved.service_features.includes(feature));
}

export const permissionAssignmentApi = {
  async confirmChoices({ staff, option, facility }, { user, signal }) {
    const [people, profile] = await Promise.all([
      authorityAppointmentApi.staff(null, staff.userId, { signal }),
      systemApi.getDeploymentCapabilities({ signal }),
    ]);
    if (people.next || people.rows.length !== 1 || people.rows[0].userId !== staff.userId
      || people.rows[0].label !== staff.label || staff.userId === user.id || profile.facility_code !== facility
      || !permissionChoices(user, profile).includes(option)) {
      throw new Error('The staff record or facility services changed. Review your choices again.');
    }
  },
  async create(review, { signal }) {
    let response;
    try {
      response = await v2Api.postAdminPermissionAssignments(review.body, { signal });
      if (!matches(response?.data, review)) throw new AppointmentUnconfirmedError('permission');
      acknowledgeWriteResponse(response);
      return response.data;
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.status >= 400 && error.status < 500 && error.data?.error?.code !== 'permission_assignment_create_write_unconfirmed') {
        throw new Error('Permission was refused. Check the staff profile, enabled service and your authorization.');
      }
      markWriteResponseUncertain(response || error);
      throw new AppointmentUnconfirmedError('permission');
    }
  },
};
