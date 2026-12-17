// A fresh synthetic facility per run, on loopback only. The origin matches
// the WebAuthn RP, including the port. No browser request is mocked.
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { startPerfServer } from './perf-server.mjs'

function canProxy(req, origin) {
  return req.headers.host === origin.host && req.url.startsWith('/') && !req.url.startsWith('//')
    && (!req.headers.origin || req.headers.origin === origin.origin)
    && (!req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
}

function serveApi(req, res, port) {
  const headers = { ...req.headers }
  for (const key of Object.keys(headers)) {
    if (/^(forwarded|x-forwarded-|x-real-ip|cf-connecting-ip)/i.test(key)) delete headers[key]
  }
  const upstream = request({ hostname: '127.0.0.1', port, path: req.url, method: req.method, headers }, response => {
    res.writeHead(response.statusCode, response.headers)
    response.on('error', () => res.destroy()).pipe(res)
  })
  upstream.on('error', () => res.destroy())
  req.pipe(upstream)
}

function serveSocket(req, socket, head, port, sockets) {
  const upstream = request({ hostname: '127.0.0.1', port, path: req.url, headers: req.headers })
  upstream.on('error', () => socket.destroy())
  upstream.on('response', response => { response.resume(); socket.destroy() })
  upstream.on('upgrade', (response, remote, remaining) => {
    sockets.add(remote)
    remote.on('close', () => { sockets.delete(remote); socket.destroy() })
    remote.on('error', () => socket.destroy())
    socket.on('close', () => remote.destroy())
    const headers = Object.entries(response.headers).map(([key, value]) => key + ': ' + value)
    socket.write(['HTTP/1.1 101 Switching Protocols', ...headers, '', ''].join('\r\n'))
    if (head.length) remote.write(head)
    if (remaining.length) socket.write(remaining)
    socket.pipe(remote).pipe(socket)
  })
  upstream.end()
}

export async function startJourneyServer(apiPort, webPort) {
  const origin = new URL('http://localhost:' + webPort)
  const ready = await fetch('http://127.0.0.1:' + apiPort + '/api/v2/health/ready', {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  const status = (await ready.json()).data
  if (!ready.ok || status?.service !== 'hms-api' || status.status !== 'ready') throw new Error('Unready local API')

  // Reuse the production build, inline config and static asset allowlist.
  const assets = await startPerfServer()
  const sockets = new Set()
  const server = createServer((req, res) => {
    if (!canProxy(req, origin)) return res.writeHead(403).end()
    if (req.url.startsWith('/api/v2/')) return serveApi(req, res, apiPort)
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end()
    const path = req.headers['sec-fetch-dest'] === 'document' ? '/index.html' : req.url.split('?')[0]
    const upstream = request(assets.origin + path, {
      method: req.method, headers: { 'accept-encoding': req.headers['accept-encoding'] || '' },
    }, response => {
      res.writeHead(response.statusCode, response.headers)
      response.on('error', () => res.destroy()).pipe(res)
    })
    upstream.on('error', () => res.destroy()).end()
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => {
    if (!canProxy(req, origin) || req.url !== '/api/v2/realtime/ws' || req.headers.origin !== origin.origin) return socket.destroy()
    serveSocket(req, socket, head, apiPort, sockets)
  })
  const close = async () => {
    for (const socket of sockets) socket.destroy()
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await assets.close()
  }
  try {
    server.listen(webPort, '127.0.0.1')
    await once(server, 'listening')
    return { origin: origin.origin, close }
  } catch (error) {
    await close()
    throw error
  }
}
