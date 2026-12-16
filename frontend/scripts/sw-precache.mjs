import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const MAX_BYTES = 500_000
const SHELL_FONT = /^\/assets\/(?:TimelessSans-Grotesk(?:Regular|Medium)|TimelessSerif-Regular)\.woff2$/
const FONT_CSS = /^\/assets\/hms-fonts-\d{8}\.css$/
const HASHED_OUTPUT = /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css)$/

// Parse the generated document, without fetching resources or executing scripts.
// Load jsdom only for builds and budget checks, never during dev server startup.
export function parseEntryAssets(html) {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const doc = JSDOM.fragment(html)
  const urls = (selector, attr = 'href') =>
    Array.from(doc.querySelectorAll(selector), tag => tag.getAttribute(attr))
  return {
    scripts: urls('script[src]', 'src'),
    modulePreloads: urls('link[rel~="modulepreload"][href]'),
    styles: urls('link[rel~="stylesheet"][href]'),
    fonts: urls('link[rel~="preload"][as="font"][href]'),
  }
}

// Read only the generated manifest. Never run downloaded service-worker code.
// A warm shell requires both the login controls and the full session runtime.
export function readStartupAssets(workerSource) {
  const line = /^self\.__HMS_PRECACHE__ = (.+);\r?\n/.exec(workerSource)
  if (!line) throw new Error('Missing HMS shell manifest')
  let manifest
  try {
    manifest = JSON.parse(line[1])
  } catch {
    throw new Error('Invalid HMS shell manifest')
  }
  const { assets, entry } = manifest ?? {}
  if (typeof entry !== 'string' || !entry.endsWith('.js') || !HASHED_OUTPUT.test(entry)
      || !Array.isArray(assets) || !assets.includes(entry)
      || !assets.every(path => typeof path === 'string'
        && (HASHED_OUTPUT.test(path) || FONT_CSS.test(path) || SHELL_FONT.test(path)))) {
    throw new Error('Invalid HMS shell assets')
  }
  return [...new Set(assets.filter(path => !SHELL_FONT.test(path)))]
}

function shellAssets(html, bundle, startup) {
  const { scripts, modulePreloads, styles, fonts } = parseEntryAssets(html)
  const entry = scripts.find(url => bundle[url.slice(1)]?.isEntry)
  if (!entry) throw new Error('Missing HMS shell entry')
  const assets = new Set()
  function add(url) {
    if (assets.has(url)) return
    const output = bundle[url.slice(1)]
    if (!(HASHED_OUTPUT.test(url) && output) && !SHELL_FONT.test(url) && !FONT_CSS.test(url)) {
      throw new Error('Unexpected asset in HMS shell precache')
    }
    assets.add(url)
    if (output?.type === 'chunk') {
      // Follow static imports only. Optional workflows stay lazy.
      for (const file of output.imports) add('/' + file)
      for (const file of output.viteMetadata?.importedCss ?? []) add('/' + file)
    }
  }
  for (const url of [...scripts, ...modulePreloads, ...styles, ...fonts]) add(url)
  if (startup) {
    // The full session provider and existing shell fonts are still available
    // offline. Require a real direct import of the configured startup module.
    const deferred = bundle[entry.slice(1)].dynamicImports?.find(
      file => bundle[file]?.moduleIds?.includes(startup.module),
    )
    if (!deferred) throw new Error('Missing deferred HMS startup entry')
    add('/' + deferred)
    for (const font of startup.fonts) add(font)
  }
  return { entry, assets }
}

export function swPrecache({ commit, builtAt }, startup) {
  return {
    name: 'hms-sw-precache-manifest',
    apply: 'build',
    writeBundle: {
      order: 'post',
      sequential: true,
      handler({ dir }, bundle) {
        const html = readFileSync(join(dir, 'index.html'), 'utf8')
        const workerPath = join(dir, 'hms-static-sw.js')
        const worker = readFileSync(workerPath, 'utf8')
        const { entry, assets } = shellAssets(html, bundle, startup)
        const hash = createHash('sha256').update(worker).update(html)
        let bytes = gzipSync(html).length
        for (const url of assets) {
          const data = readFileSync(join(dir, url))
          hash.update(url).update(data)
          bytes += url.endsWith('.woff2') ? data.length : gzipSync(data, { level: 9 }).length
        }
        if (bytes >= MAX_BYTES) throw new Error(`HMS shell precache must be under ${MAX_BYTES} bytes (got ${bytes})`)
        // Rebuilds of the same commit may have different chunk names or public files.
        const digest = hash.digest('hex').slice(0, 16)
        const version = commit ? `${commit}-${digest}` : digest
        // Lazy caching is limited to files Vite actually emitted. A path that
        // happens to look hashed is insufficient evidence that it is public.
        const chunks = Object.keys(bundle).map(name => '/' + name)
          .filter(url => HASHED_OUTPUT.test(url) && !assets.has(url))
        const manifest = { version, entry, assets: [...assets], chunks, commit, builtAt }
        writeFileSync(workerPath, `self.__HMS_PRECACHE__ = ${JSON.stringify(manifest)};\n${worker}`)
        this.info(`HMS shell precache: ${assets.size} assets, ${bytes} bytes including HTML (gzip + raw fonts)`)
      },
    },
  }
}
