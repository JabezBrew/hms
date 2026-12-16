import { useContext, useLayoutEffect, useMemo } from 'react'
import { onlineManager, QueryClientContext } from '@tanstack/react-query'
import { preloadCriticalRouteForPath } from '@/app/preloadCriticalRoute'
import { AuthContext } from '@/lib/auth/AuthContext'
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client'
import {
  currentConfirmedNetworkDecision, currentNetworkReadOwnerValue, subscribeNetworkOwner,
} from '@/lib/api/v2/networkAccessGuard'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { markSpeculativeRead } from '@/lib/api/v2/speculativeRead'
import { authorizationIdentity } from '@/shared/lib/authorizationScope'

// Fast traversal of many rows must not queue a backlog of clinical reads.
const inFlight = new WeakMap()
const speculativeRequests = new WeakMap()
const MAX_INTENT_READS = 2

function allowsPrefetch() {
  const link = navigator.connection
  return !document.hidden && navigator.onLine !== false && onlineManager.isOnline()
    && !link?.saveData && link?.effectiveType !== '2g' && link?.effectiveType !== 'slow-2g'
}

// A row can outlive its rendered access scope. Check the live owner and clocks
// at both ends of the dwell, subscribing only while there is actual intent.
function captureAccess(auth) {
  if (!auth?.isAuthenticated || !auth.sessionReady || !auth.user?.id
    || !isRustV2ApiMode() || !auth.getAccessToken?.()) return null
  const transport = getV2ClientScopeKey()
  const authority = authorizationIdentity(auth.user)
  const owner = currentNetworkReadOwnerValue()
  const decision = currentConfirmedNetworkDecision(transport, authority)
  if (!owner || !decision) return null
  return () => Boolean(auth.getAccessToken?.()) && transport === getV2ClientScopeKey()
    && owner === currentNetworkReadOwnerValue()
    && decision === currentConfirmedNetworkDecision(transport, authority)
}

function speculativeQuery(queryFn) {
  return context => {
    markSpeculativeRead(context.signal)
    return queryFn(context)
  }
}

// Distinct rows can target the same query. Only the final abandoned intent
// may stop the exact work we started, and never while an observer needs it.
function retainIntent(query, request) {
  request.intents++
  return () => {
    request.intents--
    if (!request.intents && !query.getObserversCount() && query.promise === request.pending
      && query.state.fetchStatus !== 'idle') void query.cancel({ revert: true })
  }
}

function warmQuery(client, options, current) {
  const { queryKey, queryFn, enabled = true } = options ?? {}
  if (enabled !== true || !Array.isArray(queryKey) || !queryKey.length || typeof queryFn !== 'function') return
  const find = () => client.getQueryCache().find({ queryKey, exact: true })
  const previous = find()
  if (previous && previous.state.fetchStatus !== 'idle') {
    const request = speculativeRequests.get(previous)
    if (request && request.pending === previous.promise) return retainIntent(previous, request)
    return
  }
  const active = inFlight.get(client) ?? 0
  if (previous?.getObserversCount() || active >= MAX_INTENT_READS) return

  const work = client.prefetchQuery({
    ...options, queryFn: speculativeQuery(queryFn), staleTime: 30_000, retry: false,
  })
  const query = find()
  const pending = query?.promise
  if (!pending || query.state.fetchStatus === 'idle') return
  // Revoke this exact request on an authority change, even if an observer
  // joined it. A later fetch for the same key has its own promise.
  const request = { pending, intents: 0 }
  speculativeRequests.set(query, request)
  inFlight.set(client, active + 1)
  const cancel = () => {
    if (query.promise === pending) void query.cancel({ revert: true })
  }
  const check = () => { if (!current()) cancel() }
  const offOwner = subscribeNetworkOwner(check)
  const offClient = subscribeV2ClientScope(cancel)
  check()
  void work.finally(() => {
    offOwner()
    offClient()
    if (speculativeRequests.get(query) === request) speculativeRequests.delete(query)
    inFlight.set(client, inFlight.get(client) - 1)
  })
  return retainIntent(query, request)
}

function scheduleIntent(auth, client, routePath, queryOptions, delayMs) {
  if (!routePath || !client || !allowsPrefetch()) return
  const current = captureAccess(auth)
  if (!current) return
  let abandon
  const link = navigator.connection
  const cancel = () => {
    clearTimeout(timer)
    offOwner()
    offClient()
    window.removeEventListener('offline', cancel)
    document.removeEventListener('visibilitychange', check)
    link?.removeEventListener?.('change', check)
  }
  const check = () => { if (!allowsPrefetch() || !current()) cancel() }
  const offOwner = subscribeNetworkOwner(check)
  const offClient = subscribeV2ClientScope(cancel)
  window.addEventListener('offline', cancel)
  document.addEventListener('visibilitychange', check)
  link?.addEventListener?.('change', check)
  const timer = setTimeout(() => {
    cancel()
    if (!allowsPrefetch() || !current()) return
    void preloadCriticalRouteForPath(routePath)
    abandon = warmQuery(client, typeof queryOptions === 'function' ? queryOptions() : queryOptions, current)
  }, delayMs)
  return abandoned => {
    cancel()
    // Navigation unmounts the row without abandoning its destination.
    if (abandoned) abandon?.()
  }
}

function makeIntent(auth, client, routePath, queryOptions, delayMs) {
  let cancel
  let mounted = false
  const sources = new Set()
  const enter = source => {
    if (!mounted) return
    if (!sources.size) cancel = scheduleIntent(auth, client, routePath, queryOptions, delayMs)
    sources.add(source)
  }
  const leave = source => {
    if (sources.delete(source) && !sources.size) cancel?.(true)
  }
  return {
    handlers: {
      onPointerEnter: () => enter('pointer'),
      onPointerLeave: () => leave('pointer'),
      onFocus: () => enter('focus'),
      onBlur: event => {
        const next = event.relatedTarget
        if (!next?.nodeType || !event.currentTarget.contains(next)) leave('focus')
      },
    },
    attach: () => {
      mounted = true
      return () => {
        mounted = false
        cancel?.()
        sources.clear()
      }
    },
  }
}

// Callers supply the destination's scoped, abortable query options (or a
// stable factory), never a second cache key derived from the route string.
export function useIntentPrefetch({ routePath, queryOptions, delayMs = 65 }) {
  const auth = useContext(AuthContext)
  const client = useContext(QueryClientContext)
  const intent = useMemo(() => makeIntent(auth, client, routePath, queryOptions, delayMs),
    [auth, client, routePath, queryOptions, delayMs])
  useLayoutEffect(() => intent.attach(), [intent])
  return intent.handlers
}
