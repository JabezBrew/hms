import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

const formats = [
  ['gz', promisify(zlib.gzip), { level: 9 }],
  ['br', promisify(zlib.brotliCompress), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }],
]
if (zlib.zstdCompress) formats.push(['zst', promisify(zlib.zstdCompress), {}])

export function precompress() {
  let output
  return {
    name: 'hms-precompress',
    apply: 'build',
    writeBundle({ dir }) {
      output = dir
    },
    // The precache plugin finishes injecting the worker in writeBundle.
    async closeBundle(error) {
      if (error || !output) return
      const files = await readdir(output, { recursive: true, withFileTypes: true })
      const pending = files.filter(file => file.isFile() && /\.(js|css|json|svg)$/.test(file.name))
      async function compressNext() {
        while (pending.length) {
          const file = pending.pop()
          const path = join(file.parentPath, file.name)
          // Container startup replaces the template. Never serve a stale variant.
          if (file.name === 'runtime-config.js') {
            for (const ext of ['gz', 'br', 'zst']) await rm(path + '.' + ext, { force: true })
            continue
          }
          const bytes = await readFile(path)
          for (const [ext, compress, options] of formats) {
            await writeFile(path + '.' + ext, await compress(bytes, options))
          }
        }
      }
      // Bound peak memory for Brotli quality 11 on small builders.
      await Promise.all([compressNext(), compressNext()])
    },
  }
}
