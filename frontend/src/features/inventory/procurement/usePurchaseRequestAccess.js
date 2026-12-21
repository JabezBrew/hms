import { useAuth } from '@/lib/auth'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { canManageProcurement } from './access'

export function usePurchaseRequestAccess() {
  const { user } = useAuth()
  const network = useReadOnlyMode({ optional: true })
  return canManageProcurement(user, network)
}
