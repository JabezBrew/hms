import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { expect, it } from 'vitest'
import { precompress } from '../scripts/precompress.mjs'

it('compresses final build assets without publishing a stale runtime config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hms-precompress-'))
  try {
    const plugin = precompress()
    expect(plugin.apply).toBe('build')
    await mkdir(join(dir, 'assets'))
    const assets = ['assets/app.js', 'assets/app.css', 'icon.svg', 'build-info.json', 'hms-static-sw.js']
    for (const file of [...assets, 'index.html', 'runtime-config.js', 'runtime-config.js.gz']) {
      await writeFile(join(dir, file), file)
    }
    plugin.writeBundle({ dir })
    await writeFile(join(dir, 'hms-static-sw.js'), 'final worker')
    await plugin.closeBundle()

    for (const file of assets) {
      const path = join(dir, file)
      const bytes = await readFile(path)
      expect(zlib.gunzipSync(await readFile(path + '.gz'))).toEqual(bytes)
      expect(zlib.brotliDecompressSync(await readFile(path + '.br'))).toEqual(bytes)
      if (zlib.zstdDecompressSync) {
        expect(zlib.zstdDecompressSync(await readFile(path + '.zst'))).toEqual(bytes)
      }
    }
    expect((await readdir(dir)).filter(name => /^(runtime-config\.js|index\.html)\./.test(name))).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
