import { userHasCapability } from '@/shared/lib/access'

export function canReviewDischargeCancellation(user) {
  const access = user?.accessContext
  return Boolean(user?.id && access?.facility_id && access.active_profile
    && access.features?.includes('admissions') && access.patient_visibility?.includes('demographics')
    && userHasCapability(user, 'admission.manage') && userHasCapability(user, 'patient.demographics.view'))
}
