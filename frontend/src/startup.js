import './workspace.css'
import { prepareHistory } from './app/privateHistory'
import { startSessionBoot } from './app/sessionBoot.js'
import { isOpsDashboardHost } from './features/ops/host.js'
export { default } from './App.jsx'

const RUM_TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])

prepareHistory()
startSessionBoot(window.location.pathname)

function runAfterStartup(callback, delay = 12000) {
  if (typeof window === 'undefined') {
    return
  }
  window.setTimeout(callback, delay)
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
