import { createKeyFactory } from '@/shared/lib/queryKeys';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

const root = createKeyFactory('ward-round-history');
export const historyKeys = {
  all: root.all,
  detail: (scope, patientId, roundId) => [...root.all, scope, hashQueryValue(patientId), hashQueryValue(roundId)],
};
