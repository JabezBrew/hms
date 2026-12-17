import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { AuthContext } from '@/lib/auth/AuthContext'
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { userHasCapability } from '@/shared/lib/access'
import { ADMIN_CAPABILITIES } from '@/shared/constants/roles'
import { immutableMetadataQueryOptions } from '@/lib/react-query'
import { systemApi } from '@/shared/api/system'
import { keyWith } from '@/shared/lib/queryKeys'
import { useStaticCatalogMetadata } from '@/shared/hooks/useStaticCatalogQuery'
import { isCatalogProfileLabel } from '@/lib/staticCatalogMetadata'

const systemKeys = {
  deploymentCapabilities: () => keyWith('system', 'deployment-capabilities'),
  featureEntitlements: (params = {}) => keyWith('system', 'feature-entitlements', params),
}

export function useSystemCapabilities(options = {}) {
  const auth = useContext(AuthContext), user = auth?.user, rust = isRustV2ApiMode()
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const admitted = !rust || Boolean(auth?.isAuthenticated !== false && auth?.sessionReady !== false && user?.id && user?.accessContext?.facility_id && user?.accessContext?.active_profile && userHasCapability(user, 'system.deployment_capabilities.view'))
  const scope = rust ? requestAuthorizationScope(user, transport) : null, live = useRef(null)
  useLayoutEffect(() => {
    const lease = { scope, active: admitted, transport }; live.current = lease
    return () => { lease.active = false }
  }, [scope, admitted, transport])
  const queryOptions = {
    queryKey: systemKeys.deploymentCapabilities(),
    queryFn: ({ signal }) => systemApi.getDeploymentCapabilities({ signal }),
    ...immutableMetadataQueryOptions(),
    // Facility services can change during a shift. Revalidate on return
    // without polling or blocking navigation between work areas.
    ...(rust ? { staleTime: 30_000, refetchOnWindowFocus: true, refetchOnReconnect: true } : {}),
    ...options,
  }
  const callerEnabled = options.enabled
  const query = useQuery(rust ? {
    ...queryOptions,
    // One endpoint has one admission rule across sidebar, switcher, search and
    // route consumers. Caller options cannot replace its identity or authority.
    queryKey: [...systemKeys.deploymentCapabilities(), scope],
    enabled: typeof callerEnabled === 'function' ? value => admitted && callerEnabled(value) : admitted && callerEnabled !== false,
    initialData: undefined, placeholderData: undefined,
    queryFn: async ({ signal }) => {
      const lease = live.current
      const current = () => lease?.active && live.current === lease && lease.scope === scope && lease.transport === getV2ClientScopeKey() && !signal.aborted
      if (!current()) throw new DOMException('Aborted', 'AbortError')
      const value = await systemApi.getDeploymentCapabilities({ signal })
      if (!current()) throw new DOMException('Aborted', 'AbortError')
      return value
    },
  } : queryOptions)
  if (rust && !admitted) return { ...query, data: undefined, error: null, isError: false, isSuccess: false, admissionDenied: true }
  return { ...query, admissionDenied: false }
}

function profileMetadata(data) {
  return isCatalogProfileLabel(data?.profile_label) ? { profileLabel: data.profile_label } : null
}

// The settings panel alone can preview the fixed profile label. Sidebar,
// routing and entitlement decisions use the unmodified live query above.
export function useDeploymentProfile() {
  // The sidebar may have completed an immutable read before settings mounted.
  // Revalidate in settings so only a just-observed result can populate storage.
  const rust = isRustV2ApiMode()
  const query = useSystemCapabilities(rust ? { staleTime: 0, refetchOnMount: 'always' } : {})
  const catalogMetadata = useStaticCatalogMetadata(query, {
    catalog: 'capabilities',
    variant: 1,
    eligible: rust && !query.admissionDenied,
    project: profileMetadata,
  })
  if (rust && (!query.isFetchedAfterMount || query.isError)) {
    return { ...query, data: undefined, isSuccess: false, isLoading: query.isFetching, catalogMetadata }
  }
  return { ...query, catalogMetadata }
}

export function useFeatureEntitlements(params = {}, options = {}) {
  const auth = useContext(AuthContext)
  const user = auth?.user
  const rust = isRustV2ApiMode()
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const admitted = !rust || Boolean(
    auth?.isAuthenticated !== false && auth?.sessionReady !== false && user?.id
    && user.accessContext?.facility_id && user.accessContext?.active_profile
    && userHasCapability(user, ADMIN_CAPABILITIES.FEATURE_ENTITLEMENTS_MANAGE)
  )
  const settings = {
    queryKey: systemKeys.featureEntitlements(params),
    queryFn: ({ signal }) => systemApi.getFeatureEntitlements(params, { signal }),
    staleTime: 30 * 1000,
    ...options,
  }
  const query = useQuery(rust ? {
    ...settings,
    queryKey: [...systemKeys.featureEntitlements(params), requestAuthorizationScope(user, transport)],
    enabled: admitted && (options.enabled ?? true),
    initialData: undefined,
    placeholderData: undefined,
    queryFn: async ({ signal }) => {
      const current = () => admitted && !signal.aborted && transport === getV2ClientScopeKey()
      if (!current()) throw new DOMException('Aborted', 'AbortError')
      const result = await systemApi.getFeatureEntitlements(params, { signal })
      if (!current()) throw new DOMException('Aborted', 'AbortError')
      return result
    },
  } : settings)
  // Do not expose a cached result or a manual refetch handle after access loss.
  return admitted ? query : { data: undefined, isSuccess: false, isLoading: false, admissionDenied: true }
}

function useEntitlementMutation(mutationFn) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn,
    // A queued administrative change must never replay in another session.
    retry: false,
    networkMode: 'always',
    // Wait for the authoritative service map, including dependent services.
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: systemKeys.deploymentCapabilities() }),
      queryClient.invalidateQueries({ queryKey: keyWith('system', 'feature-entitlements') }),
    ]),
  })
}

export function useCreateFeatureEntitlement() {
  return useEntitlementMutation(systemApi.createFeatureEntitlement)
}

export function useUpdateFeatureEntitlement() {
  return useEntitlementMutation(({ id, data }) => systemApi.updateFeatureEntitlement(id, data))
}

export function useDeleteFeatureEntitlement() {
  return useEntitlementMutation(systemApi.deleteFeatureEntitlement)
}
