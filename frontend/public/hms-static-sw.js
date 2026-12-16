/* oxlint-disable deslop/unused-file -- Runtime entry point: this file is discovered outside static import traversal. */
// Vite embeds a build-specific manifest. An unbuilt worker is inert.
const manifest = self.__HMS_PRECACHE__
const prefix = 'hms-static-assets-'
const cacheName = prefix + manifest?.version
const shell = '/index.html'
// Keep most of the 200 ms repeat-visit budget for parsing and rendering.
// Revalidation continues in waitUntil even when the cached shell wins.
const validationBudgetMs = 60
const assets = new Set([...(manifest?.assets ?? []), ...(manifest?.chunks ?? [])])
const excluded = /^\/(?:auth|metrics|prometheus|system\/ops|health|cdn-cgi|reset-password)(?:\/|$)/i

function isApiPath(pathname) {
  return /^\/api(?:\/|$)/i.test(pathname)
}

// Never cache the original Request. Its referrer or query may contain PHI.
// Set-Cookie can be hidden by Fetch, so also omit credentials and refuse redirects.
function loadPublicFile(path) {
  return fetch(path, {
    credentials: 'omit',
    redirect: 'manual',
    referrerPolicy: 'no-referrer',
    cache: path === shell ? 'no-cache' : 'default',
  })
}

function isPublicFile(response, path) {
  const headers = response.headers
  if (response.status !== 200 || response.redirected || headers.has('Set-Cookie') ||
      headers.has('Authorization') || /private|no-store/i.test(headers.get('Cache-Control')) ||
      /cookie|authorization|\*/i.test(headers.get('Vary'))) return false

  const type = headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (path === shell) return type === 'text/html'
  if (path.endsWith('.js')) return type === 'application/javascript' || type === 'text/javascript'
  if (path.endsWith('.css')) return type === 'text/css'
  return path.endsWith('.woff2') && type === 'font/woff2'
}

async function refreshShell(cache, request) {
  const response = await loadPublicFile(shell)
  if (!isPublicFile(response, shell)) {
    // An access gateway may require cookies or redirect to its own sign-in.
    // Let the original navigation proceed without storing its response.
    if (request) return fetch(request)
    throw new Error('Shell unavailable')
  }
  const html = await response.clone().text()
  // Only the standard same-origin deployment may supply an offline shell.
  // Stale absolute endpoints could send credentials to a previous API origin.
  const config = html.match(/<script id="hms-runtime-config">([\s\S]*?)<\/script>/)?.[1]
  if (!config?.includes('apiBaseUrl: "/api",') || !config.includes('v2ApiBaseUrl: "/api/v2",') ||
      !config.includes('wsUrl: "",')) {
    if (request) {
      await cache.delete(shell)
      return fetch(request)
    }
    throw new Error('No same-origin HMS shell')
  }
  if (!html.includes('src="' + manifest.entry + '"')) {
    // A new worker installs the matching shell and chunks as a set.
    if (request) {
      void self.registration.update().catch(() => {})
      return response
    }
    throw new Error('HMS build changed')
  }
  const write = cache.put(shell, response.clone())
  if (request) await write.catch(() => {})
  else await write
  return response
}

async function install() {
  const cache = await caches.open(cacheName)
  await refreshShell(cache)
  const results = await Promise.allSettled(manifest.assets.map(async path => {
    const response = await loadPublicFile(path)
    if (!isPublicFile(response, path)) throw new Error('Invalid boot asset')
    await cache.put(path, response)
  }))
  if (results.some(result => result.status === 'rejected')) {
    await caches.delete(cacheName)
    throw new Error('Incomplete HMS shell')
  }
  await self.skipWaiting()
}

async function activate() {
  const old = (await caches.keys()).filter(key => key.startsWith(prefix) && key !== cacheName)
  await Promise.all(old.map(key => caches.delete(key)))
  await self.clients.claim()
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    client.postMessage({ type: 'hms-build-ready', commit: manifest.commit, builtAt: manifest.builtAt })
  }
}

async function serveAsset(path, request) {
  const cache = await caches.open(cacheName).catch(() => null)
  const cached = await cache?.match(path).catch(() => null)
  if (cached) return cached
  const response = await loadPublicFile(path)
  if (!isPublicFile(response, path)) return fetch(request)
  if (cache) {
    await cache.put(path, response.clone()).catch(() => {})
  }
  return response
}

self.addEventListener('install', event => {
  if (manifest) event.waitUntil(install())
})
self.addEventListener('activate', event => {
  if (manifest) event.waitUntil(activate())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (isApiPath(url.pathname)) return
  if (!manifest || request.method !== 'GET' || url.origin !== self.location.origin ||
      request.headers.has('Authorization') || request.headers.has('Range') ||
      excluded.test(url.pathname) || /%|\/\//.test(url.pathname)) return

  if (request.mode === 'navigate') {
    if (url.pathname !== shell && /\.[^/]+$/.test(url.pathname)) return
    // Prefer the current deployment settings. The only fallback is the
    // canonical shell, never a stored patient URL or a session response.
    const cache = caches.open(cacheName)
    const fresh = cache.then(store => refreshShell(store, request))
    event.waitUntil(fresh.catch(() => {}))
    event.respondWith((async () => {
      let timer
      try {
        const timeout = new Promise(resolve => { timer = setTimeout(resolve, validationBudgetMs) })
        const response = await Promise.race([fresh.catch(() => null), timeout])
        if (response) return response
        const cached = await cache.then(store => store.match(shell)).catch(() => null)
        return cached || fetch(request)
      } finally {
        clearTimeout(timer)
      }
    })())
  } else if (!url.search && assets.has(url.pathname)) {
    event.respondWith(serveAsset(url.pathname, request))
  }
})
