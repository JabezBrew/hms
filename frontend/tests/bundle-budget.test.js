import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { describe, expect, it } from 'vitest'

const script = path.resolve('scripts/check-bundle-budget.mjs')
const js = 'export const ready = true'
const css = 'body { margin: 0 }'
const dependency = `export default [${Array.from({ length: 512 }, (_, i) => i)}]`
const initial = [js, css, dependency]
const gzip = initial.reduce((sum, source) => sum + zlib.gzipSync(source, { level: 9 }).length, 0)
const brotli = initial.reduce((sum, source) => sum + zlib.brotliCompressSync(source, {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
}).length, 0)

function runBudget(overrides = {}, chunk = 'vendor-core-12345678.js', extraSession = false) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'hms-budget-'))
  try {
    const assets = path.join(cwd, 'dist/assets')
    mkdirSync(assets, { recursive: true })
    writeFileSync(path.join(assets, 'index-12345678.js'), js)
    writeFileSync(path.join(assets, 'index-12345678.css'), css)
    writeFileSync(path.join(assets, chunk), dependency)
    const entry = '/assets/index-12345678.js'
    const preloaded = [entry, '/assets/index-12345678.css', `/assets/${chunk}`]
    if (extraSession) {
      writeFileSync(path.join(assets, 'startup-12345678.js'), js)
      preloaded.push('/assets/startup-12345678.js')
    }
    const manifest = { entry, assets: preloaded }
    writeFileSync(path.join(cwd, 'dist/hms-static-sw.js'), `self.__HMS_PRECACHE__ = ${JSON.stringify(manifest)};\n`)
    writeFileSync(path.join(cwd, 'dist/index.html'), `
      <script src="/assets/index-12345678.js" crossorigin type="module"></script>
      <link href='/assets/index-12345678.css' rel='stylesheet'>
      <link href="/assets/${chunk}" crossorigin rel="modulepreload">
      <link rel="modulepreload" href="/assets/${chunk}">
      <link rel="modulepreload" href="/assets/index-12345678.js">
    `)
    return spawnSync(process.execPath, [script], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        BUDGET_INITIAL_GZIP_KB: String(gzip / 1024),
        BUDGET_INITIAL_BROTLI_KB: String(brotli / 1024),
        ...overrides,
      },
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

describe('startup bundle budget', () => {
  it('counts duplicate modulepreloads and script links only once', () => {
    const result = runBudget()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Initial modulepreloads: 2')
  })

  it.each([['gzip', gzip], ['brotli', brotli]])(
    'refuses a modulepreload exceeding the total %s budget by one byte', (format, bytes) => {
      const result = runBudget({ [`BUDGET_INITIAL_${format.toUpperCase()}_KB`]: String((bytes - 1) / 1024) })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`Total initial transfer including modulepreloads (${format}) exceeded`)
    },
  )

  it('counts the session import even when absent from modulepreload links', () => {
    const result = runBudget({}, undefined, true)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Total initial transfer including modulepreloads (gzip) exceeded')
    expect(result.stderr).toContain('Total initial transfer including modulepreloads (brotli) exceeded')
    expect(result.stdout).toContain('Additional session assets in total: 1')
  })

  it('keeps charting code out of initial preloads even within the byte budget', () => {
    const result = runBudget({}, 'vendor-echarts-12345678.js')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Charting chunk must stay lazy')
  })
})
