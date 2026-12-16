import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { publishBuildInfo } from './lib/build-info.js'
import { registerOnLoad } from './lib/service-worker-registration.js'
import { isPublicAuthPath, loadAuthenticatedApp, startSessionBoot } from './app/sessionBoot.js'
import UpdateNotice from './app/UpdateNotice.jsx'
import { isStandaloneOpsDashboardHost, isOpsDashboardHost } from './features/ops/host.js'

const RUM_TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])

const build = publishBuildInfo()
startSessionBoot(window.location.pathname)
const root = createRoot(document.getElementById('root'))
function renderShell(updateReady = false) {
  root.render(
    <StrictMode>
      <App />
      {updateReady && <UpdateNotice />}
    </StrictMode>,
  )
}

renderShell()
if (!isStandaloneOpsDashboardHost()) {
  registerOnLoad(build, () => runAfterBoot(() => renderShell(true)))
}

function runAfterBoot(callback, timeout = 1500) {
  if (typeof window === 'undefined') {
    return
  }
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(callback, { timeout })
    return
  }
  window.setTimeout(callback, Math.min(timeout, 1000))
}

function runAfterStartup(callback, delay = 12000) {
  if (typeof window === 'undefined') {
    return
  }
  window.setTimeout(callback, delay)
}

function preloadLikelyPostLoginShell() {
  const pathname = window.location?.pathname || '/'
  const isPublicAuthRoute = isPublicAuthPath(pathname)
  if (isPublicAuthRoute && navigator.onLine !== false) {
    // A speculative download must not replace a working offline shell with an error.
    void loadAuthenticatedApp().catch(() => {})
  }
}

function isBrowserRumEnabled() {
  const runtimeConfig = window.__HMS_RUNTIME_CONFIG__
  if (runtimeConfig && typeof runtimeConfig === 'object' && 'rumEnabled' in runtimeConfig) {
    if (runtimeConfig.rumEnabled === true) {
      return true
    }
    if (runtimeConfig.rumEnabled === false || runtimeConfig.rumEnabled == null) {
      return false
    }
    return RUM_TRUE_VALUES.has(String(runtimeConfig.rumEnabled).trim().toLowerCase())
  }
  return RUM_TRUE_VALUES.has(String(import.meta.env?.VITE_RUM_ENABLED || '').trim().toLowerCase())
}

async function startPostBootServices() {
  const { setCockpitCacheTelemetryHook } = await import('./lib/cockpit-cache.js')
  setCockpitCacheTelemetryHook((event) => {
    window.dispatchEvent(new CustomEvent('hms:cockpit-cache-storage', { detail: event }))
  })

  if (!isOpsDashboardHost() && isBrowserRumEnabled()) {
    const { initBrowserRum } = await import('./lib/observability/rum.js')
    initBrowserRum()
  }
}

runAfterStartup(() => {
  // Optional telemetry must never interrupt an offline session.
  if (navigator.onLine !== false) void startPostBootServices().catch(() => {})
})

runAfterBoot(() => {
  preloadLikelyPostLoginShell()
})
