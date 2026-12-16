import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  COCKPIT_CACHE_CATEGORIES,
  CockpitCacheSecurityError,
  __resetCockpitCacheForTests,
  __setCockpitCacheAdapterForTests,
  clearAllCockpitCaches,
  createCockpitCacheScope,
  assertNonPhiCockpitCacheValue,
  estimateCockpitStorage,
  getCockpitCacheEntry,
  putCockpitCacheEntry,
  setCockpitCacheTelemetryHook,
} from '../cockpit-cache'

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value))
}

function createMemoryAdapter() {
  const records = new Map()

  return {
    async getRecord(id) {
      return clone(records.get(id) || null)
    },
    async putRecord(record) {
      records.set(record.id, clone(record))
    },
    async deleteRecord(id) {
      records.delete(id)
    },
    async listRecords() {
      return Array.from(records.values()).map(clone)
    },
    async clearRecords() {
      records.clear()
    },
  }
}

const scope = {
  deploymentVersion: 'test-build',
  userId: 'user-123',
  facilityCode: 'hms',
}

describe('cockpit cache', () => {
  beforeEach(() => {
    __setCockpitCacheAdapterForTests(createMemoryAdapter())
    Object.defineProperty(globalThis.navigator, 'storage', {
      configurable: true,
      value: {
        estimate: vi.fn().mockResolvedValue({ usage: 512, quota: 4096 }),
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    __resetCockpitCacheForTests()
  })

  it('stores and reads explicitly non-PHI cockpit metadata by deployment, user, and facility scope', async () => {
    const cacheScope = createCockpitCacheScope(scope)

    await putCockpitCacheEntry(
      cacheScope,
      COCKPIT_CACHE_CATEGORIES.COMMAND_REGISTRY,
      'global-actions',
      {
        commands: [
          { id: 'open-ward-board', label: 'Open ward board', route: '/ward-board' },
        ],
      },
      { nonPhi: true }
    )

    await expect(
      getCockpitCacheEntry(
        { ...scope, facilityCode: 'satellite' },
        COCKPIT_CACHE_CATEGORIES.COMMAND_REGISTRY,
        'global-actions'
      )
    ).resolves.toBeNull()

    await expect(
      getCockpitCacheEntry(
        scope,
        COCKPIT_CACHE_CATEGORIES.COMMAND_REGISTRY,
        'global-actions'
      )
    ).resolves.toEqual({
      commands: [
        { id: 'open-ward-board', label: 'Open ward board', route: '/ward-board' },
      ],
    })
  })

  it('rejects PHI-like clinical fixtures before they reach IndexedDB', async () => {
    await expect(
      putCockpitCacheEntry(
        scope,
        COCKPIT_CACHE_CATEGORIES.ROUTE_MANIFEST,
        'patient-fixture',
        {
          patientId: 'PAT-2026-0001',
          mrn: 'MRN-12345',
          diagnosis: 'malaria',
        },
        { nonPhi: true }
      )
    ).rejects.toBeInstanceOf(CockpitCacheSecurityError)
  })

  it('requires safe static catalogs to be explicitly marked non-PHI', async () => {
    await expect(
      putCockpitCacheEntry(
        scope,
        COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG,
        'departments',
        {
          entries: [{ code: 'front-desk', label: 'Front desk' }],
        },
        { nonPhi: true }
      )
    ).rejects.toThrow(/non-PHI marker/)

    await expect(
      putCockpitCacheEntry(
        { userId: 'a'.repeat(64) },
        COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG,
        'catalog:v1:services:25',
        { nonPhi: true, metadata: { pageSize: 25, rows: 3 } },
        { nonPhi: true }
      )
    ).resolves.toBe(true)
  })

  it('evicts least recently used entries when the storage budget is exceeded', async () => {
    vi.useFakeTimers()
    const options = { nonPhi: true, ttlMs: 60_000, maxBytes: 420 }

    vi.setSystemTime(1_000)
    await putCockpitCacheEntry(
      scope,
      COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES,
      'first',
      { density: 'compact', marker: 'A'.repeat(90) },
      options
    )

    vi.setSystemTime(2_000)
    await putCockpitCacheEntry(
      scope,
      COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES,
      'second',
      { density: 'comfortable', marker: 'B'.repeat(90) },
      options
    )

    vi.setSystemTime(3_000)
    await putCockpitCacheEntry(
      scope,
      COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES,
      'third',
      { density: 'dense', marker: 'C'.repeat(90) },
      options
    )

    await expect(
      getCockpitCacheEntry(scope, COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES, 'first')
    ).resolves.toBeNull()
    await expect(
      getCockpitCacheEntry(scope, COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES, 'second')
    ).resolves.toMatchObject({ density: 'comfortable' })
    await expect(
      getCockpitCacheEntry(scope, COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES, 'third')
    ).resolves.toMatchObject({ density: 'dense' })
  })

  it('emits storage estimate telemetry without user identifiers', async () => {
    const telemetry = vi.fn()
    const cacheScope = createCockpitCacheScope(scope)
    setCockpitCacheTelemetryHook(telemetry)

    const event = await estimateCockpitStorage('write', cacheScope)

    expect(event).toMatchObject({
      name: 'cockpit_cache.storage_estimate',
      reason: 'write',
      usageBytes: 512,
      quotaBytes: 4096,
      facilitySafe: 'HMS',
      userScoped: true,
    })
    expect(event).not.toHaveProperty('userId')
    expect(telemetry).toHaveBeenCalledWith(event)
  })

  it('clears all cockpit records on auth lifecycle cleanup', async () => {
    await putCockpitCacheEntry(
      scope,
      COCKPIT_CACHE_CATEGORIES.FEATURE_METADATA,
      'features',
      { enabled: ['wards'] },
      { nonPhi: true }
    )

    await clearAllCockpitCaches({ reason: 'logout' })

    await expect(
      getCockpitCacheEntry(scope, COCKPIT_CACHE_CATEGORIES.FEATURE_METADATA, 'features')
    ).resolves.toBeNull()
  })
})

const category = COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG
const key = 'catalog:v1:services:25'
const metadata = { pageSize: 25, rows: 3 }
const entry = { nonPhi: true, metadata }
const owner = { userId: 'c'.repeat(64) }
const intent = { nonPhi: true }

describe('bounded catalog storage', () => {
  afterEach(__resetCockpitCacheForTests)

  it.each([
    { ...metadata, patient: '' }, { ...metadata, mrn: 'MRN-1000' },
    { ...metadata, structuralId: '12345678-1234-7012-9999-123456789012' },
    { ...metadata, label: 'unreviewed free text' }, { ...metadata, rows: -1 },
    { ...metadata, rows: 26 }, { ...metadata, rows: 1.2 }, { ...metadata, rows: '2' },
    { ...metadata, pageSize: 100 }, { ...metadata, rows: NaN }, { rows: 5 },
  ])('rejects inadmissible catalog metadata before storage (%#)', (record) => {
    expect(() => assertNonPhiCockpitCacheValue(category, key, { nonPhi: true, metadata: record }, intent))
      .toThrow(CockpitCacheSecurityError)
  })

  it('rejects unrecognized keys and arbitrary labels even with a non-PHI marker', () => {
    for (const descriptor of ['departments', 'catalog:v1:services:026', 'catalog:v1:patients:25', key + ':extra']) {
      expect(() => assertNonPhiCockpitCacheValue(category, descriptor, entry, intent)).toThrow(CockpitCacheSecurityError)
    }
    const capability = 'catalog:v1:capabilities:1'
    expect(() => assertNonPhiCockpitCacheValue(category, capability,
      { nonPhi: true, metadata: { profileLabel: 'not an approved profile' } }, intent)).toThrow(CockpitCacheSecurityError)
  })

  it.each([
    { userId: '12345678-1234-7012-9999-123456789012' }, { userId: 'MRN-1000' },
    { ...owner, facilityCode: 'unreviewed' }, { ...owner, deploymentVersion: 'unreviewed' },
  ])('does not permit raw values in persistent scope fields (%#)', async (unsafeScope) => {
    __setCockpitCacheAdapterForTests(createMemoryAdapter())
    await expect(putCockpitCacheEntry(unsafeScope, category, key, entry, intent)).rejects.toThrow(CockpitCacheSecurityError)
  })

  it('rejects unsupported UUID versions in generic values and JSON substitutions', async () => {
    const preferences = COCKPIT_CACHE_CATEGORIES.UI_PREFERENCES
    const opaque = '00000000-0000-0000-0000-000000000000'
    for (const id of [opaque, '12345678-1234-7012-9999-123456789012']) {
      for (const [name, data] of [[`prefs_${id}`, {}], ['ui', { nested: [{ text: id }] }], ['ui', { [id]: true }]]) {
        expect(() => assertNonPhiCockpitCacheValue(preferences, name, data, intent)).toThrow(CockpitCacheSecurityError)
      }
    }
    const value = { text: 'compact', toJSON: () => ({ text: opaque }) }
    await expect(putCockpitCacheEntry(scope, preferences, 'ui', value, intent)).rejects.toThrow(CockpitCacheSecurityError)
  })

  it('validates the exact record owner, TTL and schema on read and never writes the snapshot back', async () => {
    const adapter = createMemoryAdapter()
    __setCockpitCacheAdapterForTests(adapter)
    await putCockpitCacheEntry(owner, category, key, entry, intent)
    const [stored] = await adapter.listRecords()
    const put = vi.spyOn(adapter, 'putRecord')
    await expect(getCockpitCacheEntry(owner, category, key)).resolves.toEqual(entry)
    for (const change of [{ id: 'x' }, { key: 'other' }, { category: 'config_metadata' },
      { scopeKey: 'other' }, { deploymentVersion: 'other' }, { userId: 'other' }, { facilityCode: 'other' },
      { nonPhi: false }, { createdAt: null }, { expiresAt: NaN }, { expiresAt: Date.now() - 1 },
      { expiresAt: Date.now() + 8 * 60 * 60 * 1000 }]) {
      vi.spyOn(adapter, 'getRecord').mockResolvedValueOnce({ ...stored, ...change })
      await expect(getCockpitCacheEntry(owner, category, key)).resolves.toBeNull()
    }
    vi.spyOn(adapter, 'getRecord').mockResolvedValueOnce({ ...stored, value: { ...entry, metadata: { ...metadata, patient: 'rejected' } } })
    await expect(getCockpitCacheEntry(owner, category, key)).rejects.toThrow(CockpitCacheSecurityError)
    expect(put).not.toHaveBeenCalled()
  })
})
