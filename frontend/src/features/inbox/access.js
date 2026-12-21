import { canUseAdmissionAdvisories } from '@/features/admissions/advisory/access';
import { userHasCapability } from '@/shared/lib/access';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';

export function canReadInboxTasks(user) {
  return optionalReadAccess(user).notifications || (
    canUseAdmissionAdvisories(user, true)
    && userHasCapability(user, 'clinical_documentation.view')
    && userHasCapability(user, 'patient.demographics.view')
    && user.accessContext.patient_visibility.includes('demographics')
  );
}
