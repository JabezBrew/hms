import { onSessionEnd } from '@/lib/sessionPrivacy'

// Browser history can survive closing the browser. Give React Router its usual
// state, but keep form filters, handoffs and return locations in this tab only.
const entries = new Map()
const privateParam = /^(?:(patient|admission|appointment|referral|visit|encounter|consultation|staff|invoice|case|order|note|claim|discharge|waitlist)(?:_?id)?|summary_case|advisory|title|comment|description|overbook_?reason|search|query|q|mrn|email|phone|token)$/i
const recordPath = /^\/(?:patients|appointments|admissions|encounters|staff|billing\/invoices)\/(?!create(?:\/|$)|find-or-register(?:\/|$)|my-patients(?:\/|$))[^/]+/i
onSessionEnd(() => {
  entries.clear()
  if (recordPath.test(window.location.pathname)) {
    window.history.replaceState({ idx: window.history.state?.idx }, '', '/login')
  }
})

function cleanURL(url) {
  const visible = new URL(url)
  for (const key of [...visible.searchParams.keys()]) {
    if (privateParam.test(key)) visible.searchParams.delete(key)
  }
  return visible.pathname + visible.search + visible.hash
}

function write(method, state, title, href) {
  const { history, location } = window
  const url = new URL(href ?? location.href, location.href)
  if (url.origin !== location.origin) throw new DOMException('Invalid route', 'SecurityError')
  const { idx, key = 'default' } = state
  const visible = cleanURL(url)
  const previous = history.state
  // Keep the active canonical record path reloadable. Retire it when pushing
  // the next page, retaining Back navigation only in this authenticated tab.
  if (method === 'pushState' && recordPath.test(location.pathname)) {
    history.replaceState({ idx: previous?.idx, key: previous?.key }, '', '/')
  }
  history[method]({ idx, key }, title, visible)
  if (method === 'replaceState') entries.delete(previous?.key)
  entries.set(key, { state, url, visible })
  if (entries.size > 128) entries.delete(entries.keys().next().value)
}

export function prepareHistory() {
  const { history, location } = window
  const state = history.state
  if (state?.usr || state?.masked || cleanURL(new URL(location.href)) !== location.pathname + location.search + location.hash || recordPath.test(location.pathname)) {
    write('replaceState', { idx: state?.idx ?? 0, key: state?.key }, '', location.href)
  }
}

function pop(listener, event) {
  const entry = entries.get(window.history.state?.key)
  if (!entry && recordPath.test(window.location.pathname)) {
    window.history.replaceState({ idx: window.history.state?.idx }, '', '/')
  } else if (entry && window.location.pathname === '/' && recordPath.test(entry.url.pathname)) {
    window.history.replaceState(window.history.state, '', entry.visible)
  }
  listener(event)
}

const listeners = new WeakMap()
export const routerWindow = {
  get location() { return entries.get(window.history.state?.key)?.url ?? window.location },
  history: {
    get state() {
      const state = window.history.state
      return entries.get(state?.key)?.state ?? { idx: state?.idx, key: state?.key }
    },
    pushState: (...args) => write('pushState', ...args),
    replaceState: (...args) => write('replaceState', ...args),
    go: delta => window.history.go(delta),
  },
  addEventListener(name, listener) {
    const handle = event => pop(listener, event)
    listeners.set(listener, handle)
    window.addEventListener(name, handle)
  },
  removeEventListener(name, listener) {
    window.removeEventListener(name, listeners.get(listener))
    listeners.delete(listener)
  },
}
