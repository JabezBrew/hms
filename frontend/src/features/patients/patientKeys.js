import { createKeyFactory } from '@/shared/lib/queryKeys';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

// Query keys
const baseKeys = createKeyFactory('patients');

export const patientKeys = {
  ...baseKeys,
  history: (id) => [...patientKeys.all, 'history', id],
  recent: () => [...patientKeys.all, 'recent'],
  validation: () => [...patientKeys.all, 'validation'],
  context: (params) => [...patientKeys.all, 'context', params],
  identityLookup: (lookupId) => [...patientKeys.all, 'identity-lookup', lookupId],
  demographics: (id, scope) => [...patientKeys.detail(id), 'demographics', scope],
  profileVisits: (id, scope, billing) => [...patientKeys.currentContexts(id), scope, billing ? 'dates' : 'location'],
  profileAppointments: (id, scope) => [...patientKeys.detail(id), 'scheduled-appointments', scope],
  currentContexts: (id) => [...patientKeys.detail(id), 'current-contexts'],
  chronicle: (id) => [...patientKeys.detail(id), 'chronicle'],
  chronicleStartup: (id, params = {}) => [...patientKeys.chronicle(id), 'startup', chronicleKeyParams(params)],
  chronicleTimeline: (id, params = {}) => [...patientKeys.chronicle(id), 'timeline', chronicleKeyParams(params)],
};

function chronicleKeyParams(params) {
  const { search, ...rest } = params;
  return search ? { ...rest, search_hash: hashQueryValue(search) } : rest;
}
