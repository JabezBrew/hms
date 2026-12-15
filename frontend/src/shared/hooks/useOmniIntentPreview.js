import { useMutation, useQuery } from '@tanstack/react-query'

import { aiAssistantApi } from '@/shared/api/aiAssistant'
import { omniSearchKeys } from '@/shared/lib/omniSearchKeys'

function normalizeQuery(query) {
  return String(query || '').trim()
}

export function buildOmniTargetHref(targetRoute) {
  const defaultPath = '/patients'
  const path = typeof targetRoute?.path === 'string' ? targetRoute.path.trim() : defaultPath
  const safePath = path.startsWith('/') && !path.startsWith('//') ? path : defaultPath

  const query = targetRoute?.query
  if (!query || typeof query !== 'object') {
    return safePath
  }

  const params = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value === null || value === undefined || value === '') return
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item !== null && item !== undefined && item !== '') {
          params.append(key, String(item))
        }
      })
      return
    }
    params.set(key, String(value))
  })

  const queryString = params.toString()
  return queryString ? `${safePath}?${queryString}` : safePath
}

export function formatIntentLabel(intentType) {
  const raw = String(intentType || '').trim()
  if (!raw) return 'Unknown Intent'

  return raw
    .split(/[._-]/g)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ')
}

export function useOmniIntentPreview({
  open,
  scope,
  query,
  mode = 'all',
  enabled = true,
} = {}) {
  const normalized = normalizeQuery(query)
  const shouldFetch =
    Boolean(enabled) &&
    Boolean(open) &&
    mode === 'all' &&
    normalized.length >= 2

  return useQuery({
    queryKey: omniSearchKeys.intent(scope, shouldFetch ? normalized : ''),
    queryFn: ({ signal }) => aiAssistantApi.parseOmniIntent({ text: normalized, signal }),
    enabled: shouldFetch,
    staleTime: 15_000,
    gcTime: 15_000,
  })
}

export function useOmniExecutePreview() {
  // No cache invalidation: preview execution is intentionally transient and does not commit an omni action.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  return useMutation({
    mutationFn: ({ text, intent, context } = {}) =>
      aiAssistantApi.executeOmniPreview({ text, intent, context }),
  })
}
