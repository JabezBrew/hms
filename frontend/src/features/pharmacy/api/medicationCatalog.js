import { v2Api, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { createKeyFactory } from '@/shared/lib/queryKeys';

const baseKeys = createKeyFactory('medication-catalog');
export const medicationCatalogKeys = {
  ...baseKeys,
  search: (nonce, scope) => [...baseKeys.all, scope ?? getV2ClientScopeKey(), nonce],
};

export async function getMedicationCatalog({ search, cursor, signal } = {}) {
  return v2Api.getClinicalMedicationCatalog({
    query: { search: search?.trim() || undefined, cursor, limit: 25 },
    signal,
  });
}
