import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'

const TYPES = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}
const REVALIDATE = 'no-cache, must-revalidate'
const IMMUTABLE = 'public, max-age=31536000, immutable'

// Mirror start.sh's same-origin defaults. Never inherit a real deployment's
// endpoints or inject test configuration via Playwright routing (disables cache).
const CONFIG = {
  API_BASE_URL: '/api',
  HMS_API_MODE: 'rust-v2',
  V2_API_BASE_URL: '/api/v2',
  WS_URL: '',
  DEFAULT_FACILITY_CODE: '',
  MULTI_FACILITY_MODE: 'false',
  RUM_ENABLED: 'false',
  OPS_DASHBOARD_HOSTS: '',
  HMS_HOSPITAL_EDGE: '',
}

async function publicFiles(dist) {
  // Only advertise regular build outputs. Request strings never become paths.
  const files = new Map()
  for (const dir of ['', 'assets']) {
    const root = join(dist, dir)
    if (!(await lstat(root)).isDirectory()) throw new Error('Expected a local build directory')
    for (const file of await readdir(root, { withFileTypes: true })) {
      if (!file.isFile() || file.name.startsWith('.')) continue
      const path = join(root, file.name)
      files.set(dir ? '/assets/' + file.name : '/' + file.name, path)
    }
  }
  return files
}

async function loadShell(files) {
  const index = await readFile(files.get('/index.html'), 'utf8')
  const template = await readFile(files.get('/runtime-config.js'), 'utf8')
  const runtime = template.replace(/\$([A-Z_0-9]+)/g, (_, key) => {
    if (!Object.hasOwn(CONFIG, key)) throw new Error('Unexpected HMS configuration key')
    return CONFIG[key]
  })
  const marker = '<!--__HMS_RUNTIME_CONFIG__-->'
  if (index.split(marker).length !== 2 || !index.split('\n').some(line => line.trim() === marker)) {
    throw new Error('Expected a single inline HMS configuration marker')
  }
  const html = Buffer.from(index.replace(marker, () => `<script id="hms-runtime-config">${runtime}</script>`))
  return {
    html, gzip: gzipSync(html), runtime: Buffer.from(runtime),
    etag: `W/"${createHash('sha256').update(html).digest('hex')}"`,
  }
}

function acceptsGzip(header = '') {
  let wildcard = false
  for (const value of header.toLowerCase().split(',')) {
    const [encoding, quality = 'q=1'] = value.trim().split(/\s*;\s*/)
    const accepted = Number(quality.replace(/^q\s*=\s*/, '')) > 0
    if (encoding === 'gzip') return accepted
    if (encoding === '*') wildcard = accepted
  }
  return wildcard
}

// Chromium can remove the worker's CDP network profile when the new
// document commits. Keep a lower bound on every loopback response after
// cold activation, including validators. The page's own CDP profile stays on.
function responsePacer({ latency, downloadThroughput }) {
  if (!Number.isSafeInteger(latency) || latency < 1 || !Number.isSafeInteger(downloadThroughput)
      || downloadThroughput < 1) throw new Error('Invalid link profile')
  let available = 0
  async function waitUntil(deadline) {
    while (performance.now() < deadline) await delay(Math.ceil(deadline - performance.now()))
  }
  return {
    headers: () => waitUntil(performance.now() + latency),
    async body(res, bytes) {
      for (let offset = 0; offset < bytes.length; offset += 1500) {
        const chunk = bytes.subarray(offset, offset + 1500)
        available = Math.max(available, performance.now()) + chunk.length * 1000 / downloadThroughput
        await waitUntil(available)
        if (res.destroyed) return
        res.write(chunk)
      }
      res.end()
    },
  }
}

export async function startPerfServer(dist = join(process.cwd(), 'dist')) {
  const files = await publicFiles(dist)
  const shell = await loadShell(files)
  let probeSequence = 0
  let validations = 0
  let pacer
  const server = createServer(async (req, res) => {
    const link = pacer
    if (link) await link.headers()
    if (res.destroyed) return
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline'; object-src 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    // No API proxy. An increasing, bodyless response lets the browser prove
    // a new round trip after recovery and detect a cache hit while offline.
    if (req.headers.host === host && !req.headers.authorization && !req.headers.cookie
        && req.method === 'GET' && req.url === '/api/offline-probe') {
      res.writeHead(204, { 'Cache-Control': 'private, no-store', 'X-Hms-Probe': ++probeSequence }).end()
      return
    }
    const url = req.url === '/' || req.url === '/login' ? '/index.html' : req.url
    const allowed = /^\/(?:index\.html|runtime-config\.js|hms-static-sw\.js|build-info\.json|favicon[\w.-]*|assets\/[\w.-]+)$/
    const type = TYPES[extname(url)]
    if (req.headers.host !== host || req.headers.authorization || !['GET', 'HEAD'].includes(req.method)
        || !allowed.test(url) || !type || !files.has(url)) {
      res.writeHead(404).end()
      return
    }

    const html = url === '/index.html'
    const runtime = url === '/runtime-config.js'
    const gzip = acceptsGzip(req.headers['accept-encoding']) && (html || (!runtime && files.has(url + '.gz')))
    const cache = html || url === '/hms-static-sw.js' || url === '/build-info.json' ? REVALIDATE : IMMUTABLE
    res.setHeader('Vary', 'Accept-Encoding')
    if (html && req.headers['if-none-match'] === shell.etag) {
      validations++
      res.writeHead(304, { 'Cache-Control': cache, ETag: shell.etag }).end()
      return
    }
    try {
      let bytes
      if (html) bytes = gzip ? shell.gzip : shell.html
      else if (runtime) bytes = shell.runtime
      else bytes = await readFile(files.get(gzip ? url + '.gz' : url))
      res.setHeader('Cache-Control', runtime ? 'no-cache, no-store, must-revalidate' : cache)
      res.setHeader('Content-Type', type)
      res.setHeader('Content-Length', bytes.length)
      if (html) res.setHeader('ETag', shell.etag)
      if (gzip) res.setHeader('Content-Encoding', 'gzip')
      if (link && req.method !== 'HEAD') await link.body(res, bytes)
      else res.end(bytes)
    } catch {
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const host = '127.0.0.1:' + port
  const close = () => new Promise(resolve => {
    if (!server.listening) return resolve()
    server.close(resolve)
    server.closeAllConnections()
  })
  return {
    origin: 'http://' + host,
    validations: () => validations,
    paceResponses(profile) { pacer = responsePacer(profile) },
    disconnect: close,
    async reconnect() {
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
    },
    close,
  }
}
