import { keyWith } from '@/shared/lib/queryKeys'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'

export const omniSearchKeys = {
  all: ['omniSearch'],
  results: ({ scope, q, types, limit, enabled = true }) =>
    keyWith('omniSearch', 'results', {
      scope,
      q_hash: enabled ? hashQueryValue(q) : null,
      types: types?.length ? [...types].sort().join(',') : null,
      limit,
    }),
  intent: (scope, q) => keyWith('ai', 'omni', 'parse', { scope, q_hash: hashQueryValue(q) }),
}
