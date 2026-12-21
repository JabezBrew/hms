// Accept previously issued links too. Strip credentials before React Router,
// diagnostics, or the service worker can observe the document URL.
let pending
export function captureResetLink() {
  if (!/^\/reset-password\/confirm\/?$/i.test(window.location.pathname)) return
  const url = new URL(window.location.href)
  pending = new URLSearchParams(url.hash.slice(1)).get('token') || url.searchParams.get('token')
  if (pending) window.history.replaceState(null, '', url.pathname)
}
export const resetLinkToken = () => pending
export function forgetResetLink() { pending = null }
