import { isStandaloneOpsDashboardHost } from '../features/ops/host'
import { beginBootRefresh } from '../lib/auth/bootRefresh'
import { preloadV2Client } from '../lib/api/v2/client'
import { getNetworkProfile } from '../shared/lib/networkProfile'
import { preloadCriticalRouteForPath } from './preloadCriticalRoute'

export function isPublicAuthPath(pathname) {
  return /^\/(login|reset-password)(\/|$)/i.test(pathname)
}

export const loadAuthenticatedApp = () => import('./AuthenticatedApp')

// An idle sign-in page should not compete with session startup, a worker
// install or an actual credential request for the authenticated route graph.
export function preloadOnLoginFocus() {
  if (getNetworkProfile() !== 'fast') return
  void loadAuthenticatedApp().catch(() => {})
}

export function preloadProtectedShell(pathname) {
  // These imports contain code only. A failed speculative download should
  // leave the normal route loader free to retry it.
  void loadAuthenticatedApp().catch(() => {})
  void preloadCriticalRouteForPath(pathname)
}

export function startSessionBoot(pathname) {
  if (isStandaloneOpsDashboardHost() || isPublicAuthPath(pathname) || navigator.onLine === false) return
  if (!beginBootRefresh()) return
  void preloadV2Client().catch(() => {})
  preloadProtectedShell(pathname)
}
