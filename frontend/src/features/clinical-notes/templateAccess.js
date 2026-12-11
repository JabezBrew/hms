import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ROLES } from '@/shared/constants/roles';
import { userCanAccess, userHasCapability } from '@/shared/lib/access';
import { areFeaturesEnabled } from '@/shared/lib/features';

export const NOTE_TEMPLATE_CATALOG_PATH = '/clinical-notes/templates';

const VIEW_DOCUMENTATION = 'clinical_documentation.view';
const legacyAccess = {
  roles: [ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE],
  features: ['clinical_notes'],
};

export function noteTemplateCatalogRouteAccess() {
  return isRustV2ApiMode()
    ? { roles: [], capabilities: [VIEW_DOCUMENTATION], features: [] }
    : legacyAccess;
}

export function canReadNoteTemplateCatalog(user) {
  const context = user?.accessContext;
  return Boolean(user?.id && context?.facility_id && context.active_profile
    && context.features?.includes('encounters')
    && context.patient_visibility?.includes('demographics')
    && userHasCapability(user, 'patient.demographics.view')
    && userHasCapability(user, VIEW_DOCUMENTATION));
}

export function canOpenNoteTemplateCatalog(user, deploymentFeatures) {
  return isRustV2ApiMode()
    ? canReadNoteTemplateCatalog(user)
    : userCanAccess(user, legacyAccess) && areFeaturesEnabled(legacyAccess.features, deploymentFeatures);
}
