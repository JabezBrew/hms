import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/lib/auth'
import { getV2ClientScopeKey } from '@/lib/api/v2/client'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { validId } from '../catalog/model'
import { procurementKeys } from './model'

export const MAX_LINES = 100

// Reuse the selected, already loaded rows across navigation. Do not persist
// labels in history or issue one network request per selected item.
export function useRequisitionSelection() {
  const cache = useQueryClient()
  const { user } = useAuth()
  const scope = requestAuthorizationScope(user, getV2ClientScopeKey())
  return useCallback(rows => {
    if (!rows.length || rows.length > MAX_LINES || !rows.every(row => validId(row.id))) return
    const items = rows.map(({ id, name, sku, unit, item_type, controlled, is_controlled }) =>
      ({ id, name, sku, unit, item_type, controlled, is_controlled }))
    cache.setQueryData(procurementKeys.selection(scope, items.map(item => item.id)), items)
  }, [cache, scope])
}
