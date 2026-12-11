import { useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/lib/auth'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api } from '@/lib/api/v2/client'
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { userHasCapability } from '@/shared/lib/access'
import { canReadTransferList } from '../transfers/access'

export const DASHBOARD_DAYS = 30
export const nativeInventoryKey = scope => ['inventory', 'native-signals', scope]

export function useInventorySignalAccess() {
  const { user } = useAuth()
  const network = useReadOnlyMode({ optional: true })
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const ready = canReadTransferList(user) && network?.networkConfirmed === true
    && network.canRead === true && networkClockCurrent(network.networkDecision)
  return { user, scope: ready ? requestAuthorizationScope(user, transport) : null }
}

export function useNativeInventorySummary(scope) {
  return useQuery({
    queryKey: [...nativeInventoryKey(scope), 'dashboard', DASHBOARD_DAYS],
    queryFn: ({ signal }) => v2Api.getInventoryDashboardSummary({ query: { expiring_within_days: DASHBOARD_DAYS }, signal }),
    retry: false,
  })
}

export function useExpiryPage(scope, window, limit, cursor) {
  const filters = window === 'expired' ? { expired: true } : { expiring_within_days: Number(window) }
  return useQuery({
    queryKey: [...nativeInventoryKey(scope), 'expiry', window, limit, cursor],
    queryFn: ({ signal }) => v2Api.getStockBatches({ query: { ...filters, limit, ...(cursor ? { cursor } : {}) }, signal }),
    retry: false,
  })
}

export function canReadPostedDispensing(user) {
  const access = user?.accessContext
  return Boolean(user?.id && access?.facility_id
    && userHasCapability(user, 'inventory.view')
    && userHasCapability(user, 'patient.demographics.view')
    && access.features?.includes('inventory')
    && access.patient_visibility?.includes('demographics'))
}

export function usePostedDispensingPage(scope, { startAt, endAt }, cursor) {
  const limit = 25
  return useQuery({
    queryKey: [...nativeInventoryKey(scope), 'posted-dispensing', startAt, endAt, limit, cursor],
    queryFn: ({ signal }) => v2Api.getInventoryPostedDispensing({
      query: { start_at: startAt, end_at: endAt, limit, ...(cursor ? { cursor } : {}) },
      signal,
    }),
    retry: false,
  })
}
