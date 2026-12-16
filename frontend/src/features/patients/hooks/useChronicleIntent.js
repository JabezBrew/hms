import { useCallback, useContext } from 'react';
import { NoteDraftSession } from '@/features/clinical-notes/noteDraftSession';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { AuthContext } from '@/lib/auth/AuthContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useIntentPrefetch } from '@/shared/hooks/useIntentPrefetch';
import { chronicleIntentOptions } from './chronicleIntentTransport';
import { patientAliasOpensChronicle } from '../chronicleAccess';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function canRequestChronicle(user) {
  const { features, patient_visibility: visibility } = user?.accessContext || {};
  const capabilities = user?.adminAccess?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes('clinical_documentation.view')
    && Array.isArray(features) && features.includes('patients') && features.includes('encounters')
    && Array.isArray(visibility) && (visibility.includes('full_clinical') || visibility.includes('clinical_summary'));
}

export function useChronicleIntent(patientId, enabled, { patientAlias = false } = {}) {
  const auth = useContext(AuthContext);
  const drafts = useContext(NoteDraftSession);
  const eligible = enabled && typeof patientId === 'string' && UUID.test(patientId)
    && isRustV2ApiMode() && canRequestChronicle(auth?.user)
    && (!patientAlias || patientAliasOpensChronicle(auth.user));
  const queryOptions = useCallback(() => {
    // A current denial must revoke drafts. Check at the end of the dwell
    // without subscribing each row or putting the draft store in a query.
    if (drafts?.hasPatientDraft(patientId)) return null;
    return chronicleIntentOptions(patientId, requestAuthorizationScope(auth.user, getV2ClientScopeKey()));
  }, [auth, drafts, patientId]);
  return useIntentPrefetch({
    routePath: eligible ? `/patients/${patientId}/chronicle` : null,
    queryOptions,
  });
}
