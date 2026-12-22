import { userHasCapability } from '@/shared/lib/access'

// Stock directories and movement reports never require patient visibility.
// Controlled registers and shared pharmacy reads have separate access checks.
export function canReadStock(user) {
  const access = user?.accessContext
  return Boolean(user?.id && access?.facility_id && Array.isArray(access.features)
    && access.features.includes('inventory') && userHasCapability(user, 'inventory.view'))
}
