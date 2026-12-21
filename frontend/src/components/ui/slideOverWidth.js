import { createContext } from 'react'
import { safeStorage } from '@/lib/safe-storage'

// Only registered workspace names and static panel keys belong here. Titles
// and route parameters can contain patient data and must never be used.
export const SlideOverWidthKey = createContext(null)
export const SlideOverWidthOwner = createContext(null)
export const MIN_WIDTH = 320
const temporary = new Map()

export function readPanelWidth(key) {
  if (!key) return null
  // Older browser-wide values have no verifiable owner. Never inherit them.
  const saved = temporary.has(key) || key.startsWith('tab:')
    ? temporary.get(key)
    : safeStorage.getJSON('panel_width_' + key)
  return Number.isInteger(saved) && saved >= MIN_WIDTH && saved <= 65536 ? saved : null
}

export function savePanelWidth(key, width) {
  if (!key) return
  if (key.startsWith('tab:')) {
    if (width == null) temporary.delete(key)
    else temporary.set(key, width)
    return
  }
  const preference = 'panel_width_' + key
  if (width == null) {
    safeStorage.remove(preference)
    // Remember a reset even if browser storage has become read-only.
    if (safeStorage.get(preference) !== null) temporary.set(key, null)
    else temporary.delete(key)
  } else if (safeStorage.setJSON(preference, width)) {
    temporary.delete(key)
  } else {
    temporary.set(key, width)
  }
}
