import { getStorageKey, safeStorage } from '../safe-storage'

// A random change signal, independent of any account or credential. A suspended
// tab can miss notifications, so compare against storage again before resuming.
const key = 'session_boundary'
export const currentBoundary = () => safeStorage.get(key)
let observed
let channel

export function announceSessionEnd() {
  const marker = crypto.randomUUID?.() ?? String(Date.now()) + Math.random()
  if (safeStorage.set(key, marker)) observed = marker
  else {
    try { channel?.postMessage('end') } catch { /* Local cleanup still runs. */ }
  }
}

export function watchSession(onEnd, onRestore) {
  safeStorage.remove('omni_recent_pages')
  safeStorage.remove('chronicle_reader_windows')
  observed = currentBoundary()
  const check = () => {
    const current = currentBoundary()
    if (observed === current) return false
    observed = current
    onEnd()
    return true
  }
  const storage = event => {
    if (event.key === null || event.key === getStorageKey(key)) check()
  }
  const resume = event => {
    if (!check() && event.persisted) onRestore()
  }
  try {
    if (window.BroadcastChannel) {
      channel = new window.BroadcastChannel('hms-session-boundary')
      channel.onmessage = onEnd
    }
  } catch { /* Storage events still work when channels are restricted. */ }
  window.addEventListener('storage', storage)
  window.addEventListener('pageshow', resume)
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', check)
  return () => {
    channel?.close()
    channel = null
    window.removeEventListener('storage', storage)
    window.removeEventListener('pageshow', resume)
    window.removeEventListener('focus', check)
    document.removeEventListener('visibilitychange', check)
  }
}
