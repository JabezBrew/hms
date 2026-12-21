import { createContext } from "react"

/**
 * Canonical z-index layer scale for Chronicle & UI overlay surfaces.
 * Enforced by overlayZIndex.test.jsx and scripts/check_architecture.py so
 * popovers/dropdowns opened inside slide-overs always stack above the panel.
 */
export const UI_Z_INDEX = Object.freeze({
  BASE: 'z-10',
  STICKY: 'z-40',
  SLIDE_OVER: 'z-[100]',
  FLOATING_REFERENCE: 'z-[150]',
  ACTIVE_REFERENCE: 'z-[151]',
  POPOVER_OVERLAY: 'z-[200]',
  MODAL: 'z-[300]',
  // Sonner injects its own unlayered z-index after the app's styles.
  TOAST: 'z-[400]!',
})

// Radix portals preserve React context, but leave the parent's CSS stacking
// context. Menus inside a modal share its layer and mount after its content.
// A later confirmation still covers both, and toasts stay above the stack.
export const ModalLayer = createContext(false)
