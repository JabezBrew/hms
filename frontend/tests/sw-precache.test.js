import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { swPrecache, readStartupAssets } from '../scripts/sw-precache.mjs'

const font = 'assets/TimelessSans-GroteskRegular.woff2'
const entry = 'assets/index-12345678.js'
const style = 'assets/index-12345678.css'
const vendor = 'assets/vendor-core-a_bcd-12.js'
const auth = 'assets/session-abcdefgh.js'
const shared = 'assets/shared-abcdefgh.js'
const route = 'assets/optional-abcdefgh.js'
const commit = 'a'.repeat(40)
let dir
afterEach(() => rmSync(dir, { force: true, recursive: true }))

function fixture(startup, direct = true) {
  dir = mkdtempSync(join(tmpdir(), 'hms-shell-'))
  mkdirSync(join(dir, 'assets'))
  const bundle = {}
  for (const fileName of [entry, vendor, auth, shared, route]) {
    bundle[fileName] = { fileName, type: 'chunk', imports: [] }
  }
  bundle[style] = { type: 'asset', fileName: style }
  bundle[entry].isEntry = true
  bundle[entry].imports = startup ? [vendor] : [vendor, auth]
  bundle[entry].dynamicImports = direct ? [auth] : []
  bundle[auth].moduleIds = ['/app/src/startup.js']
  bundle[auth].imports = [shared, entry]
  bundle[auth].dynamicImports = [route]
  // A source filename alone must never promote a lazy import to a shell asset.
  bundle[route].facadeModuleId = '/app/src/lib/auth/AuthSessionProvider.jsx'
  for (const file of [...Object.keys(bundle), font]) writeFileSync(join(dir, file), 'fixture')
  const html = `<script src="/${entry}" type="module"></script>
    <link href='/${vendor}' rel="modulepreload"><link href="/${style}" rel="stylesheet">
    ${startup ? '' : `<link rel="preload" as="font" href="/${font}">`}`
  return (sha = commit, extra = '') => {
    const worker = join(dir, 'hms-static-sw.js')
    writeFileSync(worker, '// worker')
    writeFileSync(join(dir, 'index.html'), html + extra)
    const plugin = swPrecache({ commit: sha, builtAt: 'test' }, startup)
    plugin.writeBundle.handler.call({ info: vi.fn() }, { dir }, bundle)
    const source = readFileSync(worker, 'utf8')
    return JSON.parse(source.match(/^self\.__HMS_PRECACHE__ = (.*);\n\/\/ worker$/)[1])
  }
}

it('includes the shell and static session dependencies once, excluding lazy routes', () => {
  const generate = fixture()
  const manifest = generate()
  expect(manifest).toMatchObject({ entry: '/' + entry, commit, builtAt: 'test' })
  expect(manifest.version).toMatch(new RegExp('^' + commit + '-[a-f0-9]{16}$'))
  expect(manifest.assets.sort()).toEqual([entry, vendor, style, font, auth, shared].map(f => '/' + f).sort())
  expect(manifest.chunks).toEqual(['/' + route])
  expect(generate(null).version).toMatch(/^[a-f0-9]{16}$/)
  writeFileSync(join(dir, font), 'changed font')
  expect(generate().version).not.toBe(manifest.version)
})

it.each(['/api/v2/session', '/auth/login', '/runtime-config.js', '/assets/fake-abcdefgh.js', '/assets/index-12345678.js?q'])(
  'rejects unexpected preload %s', url => {
    const generate = fixture()
    expect(() => generate(commit, `<link rel="modulepreload" href="${url}">`)).toThrow('Unexpected asset')
  },
)

it('counts already compressed fonts at their full wire size', () => {
  const generate = fixture()
  writeFileSync(join(dir, font), 'x'.repeat(500_000))
  expect(() => generate()).toThrow('under 500000 bytes')
})

it('precaches deferred session startup, its static imports and the designated unpreloaded font', () => {
  const manifest = fixture({ module: '/app/src/startup.js', fonts: ['/' + font] })()
  expect(manifest.assets.sort()).toEqual([entry, vendor, style, font, auth, shared].map(f => '/' + f).sort())
  expect(manifest.chunks).toEqual(['/' + route])
})

it('refuses to assume a deferred startup module exists merely from its name', () => {
  const generate = fixture({ module: '/app/src/startup.js', fonts: ['/' + font] }, false)
  expect(() => generate()).toThrow('Missing deferred HMS startup entry')
})

it('reads only trusted paths in the generated static graph and omits fonts and optional workflows', () => {
  const generate = fixture({ module: '/app/src/startup.js', fonts: ['/' + font] })
  generate()
  const worker = readFileSync(join(dir, 'hms-static-sw.js'), 'utf8')
  expect(readStartupAssets(worker).sort()).toEqual([entry, vendor, style, auth, shared].map(f => '/' + f).sort())
  expect(() => readStartupAssets(worker.replace('/' + auth, '/api/invalid'))).toThrow('Invalid HMS shell assets')
  expect(() => readStartupAssets('// Missing manifest')).toThrow('Missing HMS shell manifest')
})
