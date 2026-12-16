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
  currentContexts: (id) => [...patientKeys.detail(id), 'current-contexts'],
  chronicle: (id) => [...patientKeys.detail(id), 'chronicle'],
  chronicleStartup: (id, params = {}) => [...patientKeys.chronicle(id), 'startup', chronicleKeyParams(params)],
  chronicleTimeline: (id, params = {}) => [...patientKeys.chronicle(id), 'timeline', chronicleKeyParams(params)],
};

function chronicleKeyParams(params) {
  const { search, ...rest } = params;
  return search ? { ...rest, search_hash: hashQueryValue(search) } : rest;
}
