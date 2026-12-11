/**
 * Canonical z-index layer scale for Chronicle & UI overlay surfaces.
 * Enforced by overlayZIndex.test.jsx and scripts/check_architecture.py so
 * popovers/dropdowns opened inside slide-overs always stack above the panel.
 */
export const UI_Z_INDEX = Object.freeze({
  BASE: 'z-10',
  STICKY: 'z-40',
  SLIDE_OVER: 'z-[100]',
  POPOVER_OVERLAY: 'z-[200]',
  MODAL: 'z-[300]',
  TOAST: 'z-[400]',
})
