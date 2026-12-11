import { userHasCapability } from '@/shared/lib/access'

export function canReviewNursingRelease(user) {
  const access = user?.accessContext
  return Boolean(user?.id && access?.facility_id && access.active_profile
    && access.features?.includes('nursing') && access.patient_visibility?.includes('full_clinical')
    && userHasCapability(user, 'nursing.task.manage'))
}
