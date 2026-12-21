// Tab-only data is discarded synchronously, before another workspace can mount.
const cleanups = new Set()
export function onSessionEnd(cleanup) {
  cleanups.add(cleanup)
  return () => cleanups.delete(cleanup)
}
export function clearSessionData() {
  for (const cleanup of cleanups) {
    try { cleanup() } catch { /* A restricted history API must not block sign-out. */ }
  }
}

export const signOutWarning = 'Signed out locally. Server sign-out could not be confirmed. Close the browser before leaving this workstation.'
