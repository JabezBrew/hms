import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { startPerfServer } from '../perf-server.mjs'

const marker = '<!--__HMS_RUNTIME_CONFIG__-->'
const js = 'export const sample = true;\n'.repeat(100)
const gzip = gzipSync(js, { level: 9 })

async function build(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hms-perf-server-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'))
  await copyFile(new URL('../../public/runtime-config.js', import.meta.url), join(dir, 'runtime-config.js'))
  await writeFile(join(dir, 'index.html'), '<head>\n  ' + marker + '\n</head>')
  await writeFile(join(dir, 'hms-static-sw.js'), '/* test worker */')
  await writeFile(join(dir, 'assets', 'entry.js'), js)
  await writeFile(join(dir, 'assets', 'entry.js.gz'), gzip)
  await writeFile(join(dir, 'assets', 'entry.css'), 'body {}')
  await writeFile(join(dir, 'assets', 'font.woff2'), 'font')
  await symlink(join(dir, 'runtime-config.js'), join(dir, 'assets', 'link.js'))
  return dir
}

async function serve(t) {
  const { origin, close } = await startPerfServer(await build(t))
  t.after(close)
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  return (path, options) => fetch(origin + path, options)
}

test('the sign-in shell and canonical SW document share the inline deployment config and validator', async t => {
  const request = await serve(t)
  const config = await request('/runtime-config.js')
  assert.match(config.headers.get('cache-control'), /no-store/)
  const script = await config.text()
  assert.match(script, /Object\.freeze/)
  for (const value of ['apiBaseUrl: "/api",', 'v2ApiBaseUrl: "/api/v2",', 'wsUrl: "",', 'rumEnabled: "false",']) {
    assert.ok(script.includes(value))
  }
  assert.doesNotMatch(script, /\$[A-Z_]+/)
  const response = await request('/login')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/html')
  assert.equal(response.headers.get('content-encoding'), 'gzip')
  assert.equal(response.headers.get('cache-control'), 'no-cache, must-revalidate')
  const html = await response.text()
  assert.ok(html.includes('<script id="hms-runtime-config">' + script + '</script>'))
  assert.equal(await (await request('/')).text(), html)
  assert.equal(await (await request('/index.html')).text(), html)
  const etag = response.headers.get('etag')
  assert.ok(etag)
  const validated = await request('/index.html', { headers: { 'If-None-Match': etag } })
  assert.equal(validated.status, 304)
  assert.equal(validated.headers.get('etag'), etag)
  assert.equal(await validated.text(), '')
})

test('both pre-Edge builds and Edge-aware templates serve the ordinary deployment profile', async t => {
  for (const edge of [false, true]) {
    const dir = await build(t)
    const template = edge ? 'hospitalEdge: "$HMS_HOSPITAL_EDGE",' : 'apiMode: "$HMS_API_MODE",'
    await writeFile(join(dir, 'runtime-config.js'), template)
    const { origin, close } = await startPerfServer(dir)
    t.after(close)
    const html = await (await fetch(origin + '/login')).text()
    assert.ok(html.includes(edge ? 'hospitalEdge: "",' : 'apiMode: "rust-v2",'))
  }
})

test('the production gzip artifact, declared wire length and cache policy follow the request', async t => {
  const request = await serve(t)
  for (const [encoding, compressed] of [['br, gzip', true], ['gzip; q=0.5', true], ['*,gzip;q=0', false], ['identity', false]]) {
    const response = await request('/assets/entry.js', { headers: { 'Accept-Encoding': encoding } })
    assert.equal(response.headers.get('content-type'), 'application/javascript')
    assert.equal(response.headers.get('content-encoding'), compressed ? 'gzip' : null)
    assert.equal(response.headers.get('vary'), 'Accept-Encoding')
    assert.match(response.headers.get('cache-control'), /immutable/)
    assert.equal(Number(response.headers.get('content-length')), compressed ? gzip.length : js.length)
    assert.equal(await response.text(), js)
  }
  for (const [path, type, policy] of [
    ['/hms-static-sw.js', 'application/javascript', 'no-cache, must-revalidate'],
    ['/assets/entry.css', 'text/css', 'public, max-age=31536000, immutable'],
    ['/assets/font.woff2', 'font/woff2', 'public, max-age=31536000, immutable'],
  ]) {
    const response = await request(path, { method: 'HEAD' })
    assert.equal(response.headers.get('content-type'), type)
    assert.equal(response.headers.get('cache-control'), policy)
    assert.equal(await response.text(), '')
  }
})

test('the loopback server has no API proxy, authenticated, arbitrary SPA or symlink fallback', async t => {
  const request = await serve(t)
  for (const [path, options] of [
    ['/api/v2/health/ready'], ['/api/v2/auth/refresh', { method: 'POST' }], ['/dashboard'],
    ['/login?probe=1'], ['/index.html', { headers: { Authorization: 'test' } }],
    ['/assets/link.js'], ['/assets/entry.js.gz'], ['/assets/%2fentry.js'], ['/assets/missing.js'],
  ]) {
    const response = await request(path, options)
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(await response.text(), '')
  }
})

test('a build with a missing, misplaced or repeated deployment marker fails before listen', async t => {
  const dir = await build(t)
  for (const html of ['', '<head>' + marker + '</head>', marker + '\n' + marker]) {
    await writeFile(join(dir, 'index.html'), html)
    await assert.rejects(startPerfServer(dir), /single inline HMS configuration marker/)
  }
})
