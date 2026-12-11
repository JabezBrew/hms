import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { userHasCapability } from '@/shared/lib/access'

export const procurementRouteAccess = () => ({
  roles: [],
  capabilities: ['inventory.view'],
  features: ['inventory'],
})

export function canReadProcurement(user) {
  const access = user?.accessContext
  return Boolean(user?.id && access?.facility_id
    && userHasCapability(user, 'inventory.view')
    && userHasCapability(user, 'patient.demographics.view')
    && access.features?.includes('inventory')
    && access.patient_visibility?.includes('demographics'))
}

export function canManageProcurement(user, network) {
  return canReadProcurement(user) && userHasCapability(user, 'inventory.manage')
    && network?.networkConfirmed === true && network.canRead === true
    && network.isReadOnly === false && network.networkDecision?.classification === 'onsite'
    && networkClockCurrent(network.networkDecision)
}
