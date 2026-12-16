import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { parseEntryAssets, readStartupAssets } from './sw-precache.mjs'

const DIST_DIR = path.resolve(process.cwd(), 'dist')
const INDEX_HTML = path.join(DIST_DIR, 'index.html')
const ASSETS_DIR = path.join(DIST_DIR, 'assets')

const KB = 1024

const BUDGETS = {
  startupGzipKb: Number(process.env.BUDGET_STARTUP_GZIP_KB || 90),
  startupRawKb: Number(process.env.BUDGET_STARTUP_RAW_KB || 350),
  initialGzipKb: Number(process.env.BUDGET_INITIAL_GZIP_KB || 175),
  initialBrotliKb: Number(process.env.BUDGET_INITIAL_BROTLI_KB || 150),
  entryJsGzipKb: Number(process.env.BUDGET_ENTRY_JS_GZIP_KB || 40),
  entryCssGzipKb: Number(process.env.BUDGET_ENTRY_CSS_GZIP_KB || 45),
  largestChunkGzipKb: Number(process.env.BUDGET_LARGEST_CHUNK_GZIP_KB || 120),
}

function toKb(bytes) {
  return Number((bytes / KB).toFixed(2))
}

function getFileStats(asset) {
  if (!/^\/assets\/[\w.-]+\.(?:js|css)$/.test(asset)) {
    fail('Expected a local Vite entry asset.', [])
  }
  const raw = fs.readFileSync(path.join(DIST_DIR, asset))
  return {
    rawBytes: raw.length,
    gzipBytes: zlib.gzipSync(raw, { level: 9 }).length,
    brotliBytes: zlib.brotliCompressSync(raw, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  }
}

function fail(message, errors) {
  console.error(`\n[perf-budget] ${message}`)
  errors.forEach((line) => console.error(`  - ${line}`))
  process.exit(1)
}

if (!fs.existsSync(INDEX_HTML)) {
  fail('dist/index.html not found. Run "npm run build" first.', [])
}

const indexHtml = fs.readFileSync(INDEX_HTML, 'utf8')
const { scripts, modulePreloads, styles } = parseEntryAssets(indexHtml)
if (!scripts.length) fail('No entry scripts found in dist/index.html.', [])

// A module may be both preloaded and referenced by a script. Count its bytes once.
const entryAssets = new Set([...scripts, ...styles])
const declaredAssets = new Set([...entryAssets, ...modulePreloads])
// Include the session startup import even when the interactive form wins
// the race. A split that merely shifts bytes past first paint must not pass.
const startup = readStartupAssets(fs.readFileSync(path.join(DIST_DIR, 'hms-static-sw.js'), 'utf8'))
if (![...declaredAssets].every(asset => startup.includes(asset))) fail('Incomplete shell manifest.', [])
const initialAssets = new Set([...declaredAssets, ...startup])
const stats = new Map([...initialAssets].map((asset) => [asset, getFileStats(asset)]))

function total(assets, field) {
  let bytes = 0
  for (const asset of assets) bytes += stats.get(asset)[field]
  return bytes
}

const jsChunks = fs.existsSync(ASSETS_DIR)
  ? fs.readdirSync(ASSETS_DIR).filter((name) => name.endsWith('.js'))
  : []

let largestJsChunk = { name: null, gzipBytes: 0 }
for (const chunk of jsChunks) {
  // Keep Brotli work limited to startup files, even on builds with many lazy routes.
  const gzipBytes = stats.get(`/assets/${chunk}`)?.gzipBytes
    ?? zlib.gzipSync(fs.readFileSync(path.join(ASSETS_DIR, chunk)), { level: 9 }).length
  if (gzipBytes > largestJsChunk.gzipBytes) {
    largestJsChunk = { name: chunk, gzipBytes }
  }
}

const checks = [
  {
    label: 'Entry JS + CSS (gzip)',
    bytes: total(entryAssets, 'gzipBytes'),
    max: BUDGETS.startupGzipKb,
  },
  {
    label: 'Entry JS + CSS (raw)',
    bytes: total(entryAssets, 'rawBytes'),
    max: BUDGETS.startupRawKb,
  },
  {
    label: 'Total initial transfer including modulepreloads (gzip)',
    bytes: total(initialAssets, 'gzipBytes'),
    max: BUDGETS.initialGzipKb,
  },
  {
    label: 'Total initial transfer including modulepreloads (brotli)',
    bytes: total(initialAssets, 'brotliBytes'),
    max: BUDGETS.initialBrotliKb,
  },
  {
    label: 'Entry JS (gzip)',
    bytes: total(new Set(scripts), 'gzipBytes'),
    max: BUDGETS.entryJsGzipKb,
  },
  {
    label: 'Entry CSS (gzip)',
    bytes: total(new Set(styles), 'gzipBytes'),
    max: BUDGETS.entryCssGzipKb,
  },
  {
    label: 'Largest JS chunk (gzip)',
    bytes: largestJsChunk.gzipBytes,
    max: BUDGETS.largestChunkGzipKb,
  },
]

console.log('\n[perf-budget] Frontend bundle budget report')
checks.forEach((check) => {
  console.log(
    `  - ${check.label}: ${toKb(check.bytes)} KiB (budget ${check.max} KiB)`
  )
})

if (largestJsChunk.name) {
  console.log(`  - Largest JS chunk: ${largestJsChunk.name}`)
}

const initialJsAssets = [...initialAssets].filter(asset => asset.endsWith('.js'))
const forbiddenInitialChunks = [/\/vendor-echarts-[^/]+\.js$/, /\/vendor-zrender-[^/]+\.js$/]
const forbiddenInitialAssets = initialJsAssets.filter((asset) =>
  forbiddenInitialChunks.some((pattern) => pattern.test(asset))
)

console.log(`  - Login entry with modulepreloads: ${toKb(total(declaredAssets, 'gzipBytes'))} KiB gzip`)
console.log(`  - Additional session assets in total: ${initialAssets.size - declaredAssets.size}`)
console.log(`  - Initial modulepreloads: ${new Set(modulePreloads).size}`)
console.log(
  `  - Initial chart chunks: ${forbiddenInitialAssets.length === 0 ? 'none' : forbiddenInitialAssets.join(', ')}`
)

const failures = checks
  .filter((check) => !Number.isFinite(check.max) || check.bytes > check.max * KB)
  .map((check) => `${check.label} exceeded: ${check.bytes} bytes vs ${check.max} KiB`)

forbiddenInitialAssets.forEach((asset) => {
  failures.push(`Charting chunk must stay lazy, but ${asset} is in the initial script/preload set`)
})

if (failures.length > 0) {
  fail('Bundle budget check failed.', failures)
}

console.log('[perf-budget] All budgets passed.\n')
