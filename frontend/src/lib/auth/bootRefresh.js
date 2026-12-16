import { getAuthValue } from '../auth-storage'
import { getDefaultFacilityCode } from '../runtime-config'
import { isRustV2ApiMode } from '../api/v2/runtime'
import { beginV2BootRefresh, hasV2RefreshSessionHint } from '../api/v2/session'

export function parseStoredUser(stored) {
  const hint = JSON.parse(stored)
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)
    || (hint.facilityCode != null && typeof hint.facilityCode !== 'string')) {
    throw new Error('Invalid stored sign-in metadata')
  }
  return hint
}

// A previous sign-out may have cleared local identity while offline, leaving
// its cookie behind. Preserve the provider's local restore gate on shared devices.
export function beginBootRefresh() {
  const stored = getAuthValue('user')
  if (!stored || !isRustV2ApiMode()) return false
  let facility
  try {
    if (!hasV2RefreshSessionHint()) return false
    facility = parseStoredUser(stored).facilityCode || getDefaultFacilityCode()
  } catch {
    // Malformed metadata is handled by the provider's normal cleanup path.
    return false
  }
  // Another tab can sign out or replace the saved account before we mount.
  return beginV2BootRefresh(facility, () => getAuthValue('user') === stored)
}
