import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'
import { scrubRouteLabel } from '@/lib/observability/rum'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const SRC_ROOT = path.resolve(THIS_DIR, '..', '..')

describe('HMS frontend architecture contracts', () => {
  it('keeps src/pages restricted to compatibility denied/unavailable wrappers', () => {
    const pagesDir = path.join(SRC_ROOT, 'pages')
    const jsFiles = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
          jsFiles.push(path.relative(pagesDir, full))
        }
      }
    }
    walk(pagesDir)
    expect(jsFiles.sort()).toEqual([
      'FeatureUnavailablePage.jsx',
      'UnauthorizedPage.jsx',
    ])
  })

  it('hashes private query key values opaquely without leaking raw PHI', () => {
    const rawMrn = 'MRN-2026-998877'
    const rawName = 'Kwame Mensah'
    const h1 = hashQueryValue(rawMrn)
    const h2 = hashQueryValue(rawName)
    expect(h1).toBeTruthy()
    expect(h1).not.toContain('998877')
    expect(h1).not.toContain('MRN')
    expect(h2).not.toContain('Kwame')
    expect(h1).not.toEqual(h2)
    expect(hashQueryValue(rawMrn)).toEqual(h1)
  })

  it('normalizes dynamic patient identifiers out of RUM route patterns', () => {
    const normalized = scrubRouteLabel('/patients/550e8400-e29b-41d4-a716-446655440000/chronicle?search=Kwame')
    expect(normalized).toBe('/patients/:id/chronicle')
    expect(normalized).not.toContain('550e8400')
    expect(normalized).not.toContain('Kwame')
  })
})
