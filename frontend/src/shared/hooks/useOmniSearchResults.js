import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { omniSearchApi } from '@/shared/api/omniSearch'
import { omniSearchKeys } from '@/shared/lib/omniSearchKeys'

async function fetchSearchResults({ q, types, limit, signal }) {
  const response = await omniSearchApi.search({ q, types, limit, signal })
  if (!types?.length || !response?.groups) return response
  // Strip unexpected groups before React Query retains the response.
  const groups = {}
  for (const type of types) {
    const key = !q && type === 'patients' ? 'recent_patients' : type
    groups[key] = response.groups[key]
  }
  return { ...response, groups }
}

export function useOmniSearchResults({ enabled, scope, q, types, limit, delay }) {
  // Detach the previous observer immediately. Debounce only the new dispatch,
  // so Enter can never act on a row from the previous input.
  const client = useQueryClient()
  // A → B → A must wait again when the first A was already aborted.
  const term = useMemo(() => ({ q }), [q])
  const [settled, setSettled] = useState(null)
  const ready = enabled && (!q || settled === term)
  useEffect(() => {
    if (!enabled || !term.q) {
      setSettled(null)
      return
    }
    const timer = window.setTimeout(() => setSettled(term), delay)
    return () => window.clearTimeout(timer)
  }, [term, enabled, delay])

  const query = useQuery({
    queryKey: omniSearchKeys.results({ scope, q, types, limit, enabled: ready }),
    queryFn: ({ signal }) => fetchSearchResults({ q, types, limit, signal }),
    enabled: ready,
    retry: false,
    staleTime: 15_000,
    gcTime: Math.min(15_000, client.getDefaultOptions().queries?.gcTime ?? Infinity),
  })
  const visible = ready && query.isSuccess && !query.isPlaceholderData && !query.isFetching
  return {
    data: visible ? query.data : undefined,
    isLoading: enabled && !visible && (!ready || query.isPending || query.isFetching),
    isError: ready && query.isError,
    retry: query.refetch,
    ready,
  }
}
