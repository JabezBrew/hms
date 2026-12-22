import { canReadStock } from '../stockAccess'
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { userHasCapability } from '@/shared/lib/access'

export const procurementRouteAccess = () => ({
  roles: [],
  capabilities: ['inventory.view'],
  features: ['inventory'],
})

export const canReadProcurement = canReadStock

export function canManageProcurement(user, network) {
  return canReadProcurement(user) && userHasCapability(user, 'inventory.manage')
    && network?.networkConfirmed === true && network.canRead === true
    && network.isReadOnly === false && network.networkDecision?.classification === 'onsite'
    && networkClockCurrent(network.networkDecision)
}
