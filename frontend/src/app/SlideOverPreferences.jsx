import { useEffect, useState } from 'react'
import { SlideOverWidthOwner } from '@/components/ui/slideOverWidth'
import { useAuth } from '@/lib/auth'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'

// Keep stable account identifiers out of localStorage. Token rotation, the
// selected patient and changes of role must not change the clinician's layout.
async function preferenceOwner(identity) {
  try {
    const bytes = new TextEncoder().encode(identity)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    // An older browser can retain a separate in-memory layout per account.
    return 'tab:' + hashQueryValue(identity)
  }
}

export function SlideOverPreferences({ children }) {
  const { user, isAuthenticated, sessionReady } = useAuth()
  const facility = user?.accessContext?.facility_id ?? user?.facilityCode
  const identity = isAuthenticated && sessionReady && user?.id && facility
    ? JSON.stringify(['slide-over-width', facility, user.id])
    : null
  const [resolved, setResolved] = useState(null)

  useEffect(() => {
    if (!identity) return
    let current = true
    preferenceOwner(identity).then(owner => {
      if (current) setResolved({ identity, owner })
    })
    return () => { current = false }
  }, [identity])

  // Never expose the previous clinician's scope during a switch, even for
  // the first render before the effect runs. The app can render immediately.
  const owner = resolved?.identity === identity ? resolved.owner : null
  return <SlideOverWidthOwner.Provider value={owner}>{children}</SlideOverWidthOwner.Provider>
}
