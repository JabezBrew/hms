import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  registerOnLoad,
  registerStaticAssetServiceWorker,
  canRegisterStaticAssetServiceWorker,
} from '../service-worker-registration'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
  vi.unstubAllGlobals()
})

const origin = 'https://hms.test'
const entry = '/assets/index-abcdefgh.js'
const lazyChunk = '/assets/AuthenticatedApp-iv8zwIyq.js'
const shellPath = '/index.html'
const manifest = {
  version: 'a'.repeat(40) + '-1234567890abcdef',
  commit: 'a'.repeat(40),
  builtAt: '2026-12-16T00:00:00Z',
  entry,
  chunks: [lazyChunk],
  assets: [entry, '/assets/index-abcdefgh.css', '/assets/TimelessSans-GroteskRegular.woff2'],
}
const shell = `<!doctype html><html><head><script id="hms-runtime-config">
  window.__HMS_RUNTIME_CONFIG__ = Object.freeze({apiBaseUrl: "/api", v2ApiBaseUrl: "/api/v2", wsUrl: "",})
  </script>
  <script type="module" crossorigin src="${entry}"></script></head><body><div id="root"></div></body></html>`

function absoluteUrl(input) {
  return new URL(input.url ?? input, origin).href
}

function navigation(url, headers) {
  // Request's constructor reserves navigate mode for browser-created requests.
  const request = new Request(new URL(url, origin), { headers })
  return Object.defineProperties(request, {
    mode: { value: 'navigate' },
    destination: { value: 'document' },
  })
}

function asset(contentType = 'application/javascript', headers = {}) {
  return new Response('asset', { headers: {
    'Content-Type': contentType,
    'Cache-Control': 'public, immutable',
    ...headers,
  } })
}

async function loadStaticServiceWorker() {
  const listeners = {}
  const entries = new Map()
  const cache = {
    delete: vi.fn(async key => entries.delete(absoluteUrl(key))),
    match: vi.fn(async key => entries.get(absoluteUrl(key))?.clone()),
    put: vi.fn(async (key, value) => entries.set(absoluteUrl(key), value.clone())),
  }
  const cachesApi = {
    keys: vi.fn().mockResolvedValue([]),
    delete: vi.fn().mockResolvedValue(true),
    open: vi.fn().mockResolvedValue(cache),
  }
  const fetchApi = vi.fn(async input => {
    const url = absoluteUrl(input)
    if (url === origin + shellPath) {
      return new Response(shell, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    }
    if (url.endsWith('.css')) return asset('text/css')
    if (url.endsWith('.woff2')) return asset('font/woff2')
    return asset()
  })
  const selfObject = {
    location: { origin },
    __HMS_PRECACHE__: manifest,
    clients: {
      claim: vi.fn().mockResolvedValue(undefined),
      matchAll: vi.fn().mockResolvedValue([]),
    },
    skipWaiting: vi.fn().mockResolvedValue(undefined),
    addEventListener(type, callback) { listeners[type] = callback },
  }

  vi.stubGlobal('self', selfObject)
  vi.stubGlobal('caches', cachesApi)
  vi.stubGlobal('fetch', fetchApi)
  const workerUrl = pathToFileURL(path.resolve(process.cwd(), 'public/hms-static-sw.js'))
  await import(`${workerUrl.href}?test=${crypto.randomUUID()}`)

  async function dispatch(type, request) {
    const pending = []
    const respondWith = vi.fn()
    listeners[type]({ request, respondWith, waitUntil: task => pending.push(task) })
    const response = await respondWith.mock.calls[0]?.[0]
    await Promise.all(pending)
    return response
  }
  return { cache, cachesApi, entries, fetchApi, dispatch, listeners }
}

describe('static asset service worker', () => {
  it('does not intercept API, auth, administrative or authenticated requests', async () => {
    const { listeners, cachesApi, fetchApi } = await loadStaticServiceWorker()
    const respondWith = vi.fn()
    const authorization = { Authorization: 'Bearer test' }
    for (const request of [
      new Request(origin + '/api/v2/patients'),
      navigation('/api%2Fv2'), navigation('/auth'), navigation('/reset-password'),
      new Request(origin + '/assets/unlisted-12345678.js'),
      navigation('/api'), navigation('/api/v2/patients'), navigation('/auth/refresh'),
      navigation('/metrics'), navigation('/system/ops'), navigation('/prometheus/graph'),
      navigation('/', authorization),
      new Request(origin + entry, { headers: authorization }),
      new Request(origin + entry + '?query=ignored'),
      new Request(origin + entry, { method: 'POST' }),
      new Request('https://other.test' + entry),
      new Request(origin + '/src/main.jsx'),
      new Request(origin + '/runtime-config.js'),
    ]) {
      listeners.fetch({ request, respondWith })
    }
    expect(respondWith).not.toHaveBeenCalled()
    expect(cachesApi.open).not.toHaveBeenCalled()
    expect(fetchApi).not.toHaveBeenCalled()
  })

  it('installs only the configured boot set and canonical shell without credentials', async () => {
    const { cachesApi, dispatch, entries, fetchApi } = await loadStaticServiceWorker()
    await dispatch('install')
    expect(cachesApi.open).toHaveBeenCalledWith(`hms-static-assets-${manifest.version}`)
    expect([...entries.keys()].sort()).toEqual([shellPath, ...manifest.assets].map(p => origin + p).sort())
    for (const [input, init] of fetchApi.mock.calls) {
      expect(init?.credentials ?? input.credentials).toBe('omit')
    }
  })

  it('deletes stale HMS caches only on activation', async () => {
    const { cachesApi, dispatch } = await loadStaticServiceWorker()
    cachesApi.keys.mockResolvedValue(['hms-static-assets-v1', `hms-static-assets-${manifest.version}`, 'other'])
    await dispatch('activate')
    expect(cachesApi.delete).toHaveBeenCalledTimes(1)
    expect(cachesApi.delete).toHaveBeenCalledWith('hms-static-assets-v1')
  })

  it('serves a same-origin hashed lazy chunk from cache on repeat requests', async () => {
    const { dispatch, fetchApi, entries } = await loadStaticServiceWorker()
    const request = new Request(origin + lazyChunk)
    await dispatch('fetch', request)
    expect(entries.has(request.url)).toBe(true)
    const repeat = await dispatch('fetch', request)
    expect(await repeat.text()).toBe('asset')
    expect(fetchApi).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Set-Cookie', 'example=1'],
    ['Authorization', 'test'],
    ['Cache-Control', 'private, no-cache'],
    ['Cache-Control', 'no-store'],
    ['Content-Type', 'text/html'],
    ['redirected', true],
  ])('does not store a hashed response with %s=%s', async (name, value) => {
    const { dispatch, fetchApi, cache } = await loadStaticServiceWorker()
    const response = asset()
    if (name === 'redirected') Object.defineProperty(response, name, { value })
    else response.headers.set(name, value)
    fetchApi.mockResolvedValueOnce(response)
    await dispatch('fetch', new Request(origin + lazyChunk))
    expect(fetchApi).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('uses the canonical offline shell without storing a navigation URL or query', async () => {
    const { cache, fetchApi, dispatch, entries } = await loadStaticServiceWorker()
    await dispatch('install')
    fetchApi.mockRejectedValue(new TypeError('offline'))
    const response = await dispatch('fetch', navigation('/ward-board?tab=tasks'))
    expect(await response.text()).toBe(shell)
    expect(cache.match.mock.calls.map(([key]) => absoluteUrl(key))).toContain(origin + shellPath)
    expect([...entries.keys()].every(url => !url.includes('/ward-board') && !url.includes('?'))).toBe(true)
  })

  it('uses new runtime settings immediately and passes through gateway denials', async () => {
    const { dispatch, fetchApi } = await loadStaticServiceWorker()
    await dispatch('install')
    const updated = shell.replace('apiBaseUrl:', 'hospitalEdge: "true", apiMode: "rust-v2", apiBaseUrl:')
    fetchApi.mockResolvedValueOnce(new Response(updated, { headers: { 'Content-Type': 'text/html' } }))
    expect(await (await dispatch('fetch', navigation('/'))).text()).toBe(updated)
    fetchApi.mockRejectedValueOnce(new TypeError('offline'))
    expect(await (await dispatch('fetch', navigation('/'))).text()).toBe(updated)
    fetchApi.mockResolvedValue(new Response(null, { status: 403 }))
    expect((await dispatch('fetch', navigation('/'))).status).toBe(403)
  })

  it('refuses to persist a shell pointing to a different API origin', async () => {
    const { dispatch, fetchApi, entries } = await loadStaticServiceWorker()
    fetchApi.mockResolvedValueOnce(new Response(shell.replace('/api/v2', 'https://other.test/api/v2'),
      { headers: { 'Content-Type': 'text/html' } }))
    await expect(dispatch('install')).rejects.toThrow('same-origin')
    expect(entries.size).toBe(0)
  })

  it('never replaces the shell with an unrelated HTML response during navigation', async () => {
    const { dispatch, fetchApi, entries } = await loadStaticServiceWorker()
    await dispatch('install')
    fetchApi.mockImplementation(async () => new Response('<html>unrelated</html>', {
      headers: { 'Content-Type': 'text/html' },
    }))
    await dispatch('fetch', navigation('/'))
    expect(entries.has(origin + shellPath)).toBe(false)
    expect(entries.has(origin + '/')).toBe(false)
  })
})

describe('service worker registration', () => {
  it('registers once on load and only reports a changed controlling build', () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
    const worker = new EventTarget()
    worker.register = vi.fn()
    worker.controller = {}
    const notify = vi.fn()
    registerOnLoad(manifest, notify, {
      force: true, navigatorObject: { serviceWorker: worker },
      locationObject: { protocol: 'https:', hostname: 'hms.test' },
    })
    expect(worker.register).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('load'))
    window.dispatchEvent(new Event('load'))
    expect(worker.register).toHaveBeenCalledTimes(1)
    function announce(source, builtAt) {
      const event = new Event('message')
      worker.dispatchEvent(Object.assign(event, { source, data: {
        type: 'hms-build-ready', commit: manifest.commit, builtAt,
      } }))
    }
    announce({}, 'different')
    announce(worker.controller, manifest.builtAt)
    expect(notify).not.toHaveBeenCalled()
    announce(worker.controller, 'different')
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('does not register when service workers are unsupported', async () => {
    const navigatorObject = {}
    const locationObject = { protocol: 'https:', hostname: 'hms.test' }

    expect(canRegisterStaticAssetServiceWorker({ navigatorObject, locationObject, force: true })).toBe(false)
    await expect(
      registerStaticAssetServiceWorker({ navigatorObject, locationObject, force: true })
    ).resolves.toBe(false)
  })

  it('registers the static asset worker on secure origins when forced or in production', async () => {
    const register = vi.fn().mockResolvedValue({ scope: '/' })
    const navigatorObject = { serviceWorker: { register } }
    const locationObject = { protocol: 'https:', hostname: 'hms.test' }

    await expect(
      registerStaticAssetServiceWorker({ navigatorObject, locationObject, force: true })
    ).resolves.toEqual({ scope: '/' })

    expect(register).toHaveBeenCalledWith('/hms-static-sw.js', {
      scope: '/',
      updateViaCache: 'none',
    })
  })

  it('does not register on insecure non-local origins', async () => {
    const register = vi.fn()
    const navigatorObject = { serviceWorker: { register } }
    const locationObject = { protocol: 'http:', hostname: 'hospital.example' }

    await expect(
      registerStaticAssetServiceWorker({ navigatorObject, locationObject, force: true })
    ).resolves.toBe(false)
    expect(register).not.toHaveBeenCalled()
  })
})
