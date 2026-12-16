import { subscribeServerClockDenials } from '@/shared/lib/serverClock'
import { getBuildInfo } from './build-info'
import { validStaticCatalogEntry } from './staticCatalogMetadata'

const DB_NAME = 'hms-cockpit-cache'
const DB_VERSION = 1
const STORE_NAME = 'entries'
const SCOPE_SEPARATOR = '|'

export const COCKPIT_CACHE_DEFAULT_TTL_MS = 6 * 60 * 60 * 1000
export const COCKPIT_CACHE_MAX_BYTES = 2 * 1024 * 1024

export const COCKPIT_CACHE_CATEGORIES = Object.freeze({
  COMMAND_REGISTRY: 'command_registry',
  ACTION_REGISTRY: 'action_registry',
  ROUTE_MANIFEST: 'route_manifest',
  FEATURE_METADATA: 'feature_metadata',
  CONFIG_METADATA: 'config_metadata',
  UI_PREFERENCES: 'ui_preferences',
  STATIC_CATALOG: 'static_catalog',
})

const ALLOWED_CATEGORIES = new Set(Object.values(COCKPIT_CACHE_CATEGORIES))
const FORBIDDEN_FIELD_KEYS = new Set([
  'admission',
  'admissionid',
  'address',
  'allergies',
  'allergy',
  'birthdate',
  'chartentry',
  'clinicalnote',
  'condition',
  'dateofbirth',
  'diagnosis',
  'diagnoses',
  'dob',
  'email',
  'encounter',
  'encounterid',
  'insuranceid',
  'labresult',
  'labresults',
  'medicalrecordnumber',
  'medication',
  'medications',
  'mrn',
  'nationalid',
  'note',
  'notes',
  'notetext',
  'observation',
  'patient',
  'patientid',
  'patientidentifier',
  'patientname',
  'patients',
  'phone',
  'prescription',
  'prescriptions',
  'telephone',
  'vital',
  'vitals',
])

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
const UUID_PATTERN = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i
const CLINICAL_IDENTIFIER_PATTERN = /\b(?:MRN|PAT|ENC|ADM|LAB|RX|INV)[-_ ]?[A-Z0-9]{4,}\b/i
const API_CLINICAL_PATH_PATTERN = /\/api\/v?\d*\/(?:patients|encounters|admissions|clinical|charts|laboratory|pharmacy|nursing|wards)\b/i
const FHIR_RESOURCE_TYPES = new Set([
  'allergyintolerance',
  'condition',
  'diagnosticreport',
  'encounter',
  'medicationrequest',
  'observation',
  'patient',
  'procedure',
])

// Reject pending static catalog work across logout, even if IndexedDB is
// still opening. A completed clear must never be followed by a stale write.
let catalogGeneration = 0
let catalogPurge = null
export const cockpitCatalogGeneration = () => catalogGeneration

// A transport denial can unmount a catalog before its query publishes an
// error. Retire all display hints at the denial, even without an observer.
subscribeServerClockDenials(() => {
  catalogGeneration += 1
  catalogPurge = deleteRecordsWhere(record => record.category === COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG)
    .catch(() => false)
})

let dbPromise = null
let testAdapter = null
let telemetryHook = null

export class CockpitCacheSecurityError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CockpitCacheSecurityError'
  }
}

function normalizeFieldKey(key) {
  return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function normalizeScopePart(value, fallback) {
  const text = value == null ? '' : String(value).trim()
  return text || fallback
}

function assertSafeScopePart(name, value) {
  if (EMAIL_PATTERN.test(String(value))) {
    throw new CockpitCacheSecurityError(`Cockpit cache ${name} must not contain email addresses`)
  }
}

function encodeScopePart(value) {
  return encodeURIComponent(String(value))
}

function currentDeploymentVersion() {
  const buildInfo = getBuildInfo()
  return buildInfo.commit || buildInfo.version || 'dev'
}

export function createCockpitCacheScope({
  deploymentVersion = currentDeploymentVersion(),
  userId = '_anonymous',
  facilityCode = '_unknown',
} = {}) {
  const scope = {
    deploymentVersion: normalizeScopePart(deploymentVersion, 'dev'),
    userId: normalizeScopePart(userId, '_anonymous'),
    facilityCode: normalizeScopePart(facilityCode, '_unknown').toUpperCase(),
  }

  assertSafeScopePart('userId', scope.userId)
  assertSafeScopePart('facilityCode', scope.facilityCode)

  return {
    ...scope,
    scopeKey: [
      scope.deploymentVersion,
      scope.userId,
      scope.facilityCode,
    ].map(encodeScopePart).join(SCOPE_SEPARATOR),
  }
}

function cacheEntryId(scope, category, key) {
  if (category === COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG
    && (!/^[a-f0-9]{64}$/.test(scope.userId) || scope.facilityCode !== '_UNKNOWN'
      || scope.deploymentVersion !== currentDeploymentVersion()
      || !/^(?:dev|[a-f0-9]{7,64}|\d+\.\d+\.\d+)$/.test(scope.deploymentVersion))) {
    throw new CockpitCacheSecurityError('Static catalog cache requires an opaque, deployment-bound scope')
  }
  return [
    scope.scopeKey,
    encodeScopePart(category),
    encodeScopePart(key),
  ].join(SCOPE_SEPARATOR)
}

function byteLength(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length
  }
  return text.length
}

function assertJsonSerializable(value) {
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) {
      throw new Error('Value is not JSON serializable')
    }
    return serialized
  } catch (error) {
    throw new CockpitCacheSecurityError(`Cockpit cache value must be JSON serializable: ${error.message}`)
  }
}

function findPhiRisk(value, path = '$', seen = new WeakSet()) {
  if (value == null) {
    return null
  }

  if (typeof value === 'string') {
    if (EMAIL_PATTERN.test(value)) {
      return `${path} contains an email address`
    }
    if (UUID_PATTERN.test(value)) {
      return `${path} contains a UUID-like identifier`
    }
    if (CLINICAL_IDENTIFIER_PATTERN.test(value)) {
      return `${path} contains a clinical identifier`
    }
    if (API_CLINICAL_PATH_PATTERN.test(value)) {
      return `${path} contains a clinical API path`
    }
    return null
  }

  if (typeof value !== 'object') {
    return null
  }

  if (seen.has(value)) {
    return null
  }
  seen.add(value)

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const risk = findPhiRisk(value[index], `${path}[${index}]`, seen)
      if (risk) {
        return risk
      }
    }
    return null
  }

  const resourceType = value.resourceType == null ? null : String(value.resourceType).toLowerCase()
  if (resourceType && FHIR_RESOURCE_TYPES.has(resourceType)) {
    return `${path}.resourceType contains a FHIR clinical resource`
  }

  for (const [key, childValue] of Object.entries(value)) {
    if (findPhiRisk(key, '$.field')) return 'A field name contains a sensitive identifier'
    const normalizedKey = normalizeFieldKey(key)
    const childPath = `${path}.${key}`
    if (FORBIDDEN_FIELD_KEYS.has(normalizedKey)) {
      return `${childPath} uses a PHI-bearing field name`
    }

    const risk = findPhiRisk(childValue, childPath, seen)
    if (risk) {
      return risk
    }
  }

  return null
}

export function assertNonPhiCockpitCacheValue(category, key, value, { nonPhi = false } = {}) {
  if (!ALLOWED_CATEGORIES.has(category)) {
    throw new CockpitCacheSecurityError(`Unsupported cockpit cache category: ${category}`)
  }
  if (nonPhi !== true) {
    throw new CockpitCacheSecurityError('Cockpit cache writes must be explicitly marked non-PHI')
  }
  if (category === COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG && !validStaticCatalogEntry(key, value)) {
    throw new CockpitCacheSecurityError('Static catalogs require an explicit non-PHI marker and approved metadata')
  }

  const keyRisk = findPhiRisk(String(key), '$.key')
  if (keyRisk) {
    throw new CockpitCacheSecurityError(keyRisk)
  }

  const valueRisk = findPhiRisk(value)
  if (valueRisk) {
    throw new CockpitCacheSecurityError(valueRisk)
  }
}

function createIndexedDbAdapter() {
  return {
    async getRecord(id) {
      const db = await openCockpitDb()
      return requestToPromise(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id))
    },
    async putRecord(record, current = () => true) {
      const db = await openCockpitDb()
      if (!current()) return false
      await requestToPromise(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(record))
    },
    async deleteRecord(id) {
      const db = await openCockpitDb()
      await requestToPromise(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(id))
    },
    async listRecords() {
      const db = await openCockpitDb()
      return requestToPromise(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll())
    },
    async clearRecords() {
      const db = await openCockpitDb()
      await requestToPromise(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).clear())
    },
  }
}

const indexedDbAdapter = createIndexedDbAdapter()

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'))
  })
}

function ensureIndex(store, name, keyPath) {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath)
  }
}

function openCockpitDb() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('IndexedDB is unavailable'))
  }
  if (dbPromise) {
    return dbPromise
  }

  dbPromise = new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      const store = db.objectStoreNames.contains(STORE_NAME)
        ? request.transaction.objectStore(STORE_NAME)
        : db.createObjectStore(STORE_NAME, { keyPath: 'id' })

      ensureIndex(store, 'scopeKey', 'scopeKey')
      ensureIndex(store, 'deploymentVersion', 'deploymentVersion')
      ensureIndex(store, 'userId', 'userId')
      ensureIndex(store, 'facilityCode', 'facilityCode')
      ensureIndex(store, 'accessedAt', 'accessedAt')
      ensureIndex(store, 'expiresAt', 'expiresAt')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      dbPromise = null
      reject(request.error || new Error('Failed to open cockpit cache IndexedDB'))
    }
    request.onblocked = () => {
      dbPromise = null
      reject(new Error('Cockpit cache IndexedDB upgrade is blocked'))
    }
  })

  return dbPromise
}

function getActiveAdapter() {
  if (testAdapter) {
    return testAdapter
  }
  if (!globalThis.indexedDB) {
    return null
  }
  return indexedDbAdapter
}

async function deleteRecordsWhere(predicate) {
  const adapter = getActiveAdapter()
  if (!adapter) {
    return false
  }

  const records = await adapter.listRecords()
  const deletePromises = records.reduce((promises, record) => {
    if (predicate(record)) {
      promises.push(adapter.deleteRecord(record.id))
    }
    return promises
  }, [])
  await Promise.all(deletePromises)
  return true
}

async function enforceStorageBudget(adapter, budgetBytes, now) {
  const records = await adapter.listRecords()
  let totalBytes = 0
  const activeRecords = []

  const expiredRecords = []
  for (const record of records) {
    if (record.expiresAt <= now) {
      expiredRecords.push(record)
    } else {
      totalBytes += record.sizeBytes || 0
      activeRecords.push(record)
    }
  }
  const recordsToDelete = [...expiredRecords]

  if (totalBytes > budgetBytes) {
    activeRecords.sort((left, right) => (left.accessedAt || 0) - (right.accessedAt || 0))
    for (const record of activeRecords) {
      recordsToDelete.push(record)
      totalBytes -= record.sizeBytes || 0
      if (totalBytes <= budgetBytes) {
        break
      }
    }
  }

  await Promise.all(recordsToDelete.map((record) => adapter.deleteRecord(record.id)))
}

function safeReason(reason) {
  return String(reason || 'unknown').toLowerCase().replace(/[^a-z0-9:_-]/g, '_').slice(0, 60)
}

export function setCockpitCacheTelemetryHook(handler) {
  telemetryHook = typeof handler === 'function' ? handler : null
}

export async function estimateCockpitStorage(reason = 'manual', scope = null) {
  if (!telemetryHook || !globalThis.navigator?.storage?.estimate) {
    return null
  }

  try {
    const estimate = await globalThis.navigator.storage.estimate()
    const usageBytes = Number.isFinite(estimate?.usage) ? estimate.usage : 0
    const quotaBytes = Number.isFinite(estimate?.quota) ? estimate.quota : 0
    const event = {
      name: 'cockpit_cache.storage_estimate',
      reason: safeReason(reason),
      usageBytes,
      quotaBytes,
      usageRatio: quotaBytes > 0 ? usageBytes / quotaBytes : 0,
      deploymentVersion: scope?.deploymentVersion || '_unknown',
      facilitySafe: scope?.facilityCode || '_unknown',
      userScoped: Boolean(scope?.userId && scope.userId !== '_anonymous'),
    }
    telemetryHook(event)
    return event
  } catch {
    return null
  }
}

export async function putCockpitCacheEntry(scopeInput, category, key, value, options = {}) {
  const scope = createCockpitCacheScope(scopeInput)
  const nonPhi = options.nonPhi === true
  assertNonPhiCockpitCacheValue(category, key, value, { nonPhi })

  const serialized = assertJsonSerializable(value)
  const snapshot = JSON.parse(serialized)
  // A getter or toJSON can change the value when it is serialized.
  assertNonPhiCockpitCacheValue(category, key, snapshot, { nonPhi })
  const sizeBytes = byteLength(serialized) + byteLength(String(key)) + byteLength(category)
  const maxBytes = options.maxBytes || COCKPIT_CACHE_MAX_BYTES

  if (sizeBytes > maxBytes) {
    throw new Error('Cockpit cache entry exceeds the configured storage budget')
  }

  const adapter = getActiveAdapter()
  if (!adapter) {
    return false
  }

  const generation = catalogGeneration
  const catalog = category === COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG
  const current = () => !catalog || (generation === catalogGeneration && (!options.current || options.current()))
  const now = Date.now()
  const ttlMs = Number.isFinite(options.ttlMs) ? Math.max(1, options.ttlMs) : COCKPIT_CACHE_DEFAULT_TTL_MS
  const record = {
    id: cacheEntryId(scope, category, key),
    scopeKey: scope.scopeKey,
    deploymentVersion: scope.deploymentVersion,
    userId: scope.userId,
    facilityCode: scope.facilityCode,
    category,
    key: String(key),
    value: snapshot,
    createdAt: now,
    accessedAt: now,
    expiresAt: now + (catalog ? Math.min(ttlMs, COCKPIT_CACHE_DEFAULT_TTL_MS) : ttlMs),
    sizeBytes,
    nonPhi: true,
  }

  if (catalog && catalogPurge && !await catalogPurge) return false
  if (!current() || await adapter.putRecord(record, current) === false) return false
  await enforceStorageBudget(adapter, maxBytes, now)
  void estimateCockpitStorage('write', scope)
  return true
}

export async function getCockpitCacheEntry(scopeInput, category, key) {
  if (!ALLOWED_CATEGORIES.has(category)) {
    throw new CockpitCacheSecurityError(`Unsupported cockpit cache category: ${category}`)
  }

  const adapter = getActiveAdapter()
  if (!adapter) {
    return null
  }

  const scope = createCockpitCacheScope(scopeInput)
  const id = cacheEntryId(scope, category, key)
  const generation = catalogGeneration
  if (category === COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG && catalogPurge && !await catalogPurge) return null
  const record = await adapter.getRecord(id)
  if (!record) {
    return null
  }

  const now = Date.now()
  if (category === COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG) {
    // Never rewrite a disk snapshot on read. A concurrent clear, replacement
    // or permission change may already have retired it.
    if (generation !== catalogGeneration || record.id !== id || record.key !== key
      || record.category !== category || record.scopeKey !== scope.scopeKey
      || record.deploymentVersion !== scope.deploymentVersion || record.userId !== scope.userId
      || record.facilityCode !== scope.facilityCode || record.nonPhi !== true
      || !Number.isSafeInteger(record.createdAt) || record.createdAt > now
      || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now
      || record.expiresAt - record.createdAt > COCKPIT_CACHE_DEFAULT_TTL_MS) return null
    assertNonPhiCockpitCacheValue(category, key, record.value, { nonPhi: true })
    return record.value
  }
  if (record.expiresAt <= now) {
    await adapter.deleteRecord(id)
    return null
  }

  await adapter.putRecord({ ...record, accessedAt: now })
  return record.value
}

export async function deleteCockpitCacheEntry(scopeInput, category, key) {
  const adapter = getActiveAdapter()
  if (!adapter) {
    return false
  }
  const scope = createCockpitCacheScope(scopeInput)
  await adapter.deleteRecord(cacheEntryId(scope, category, key))
  return true
}

export async function clearCockpitCacheScope(scopeInput) {
  catalogGeneration += 1
  const scope = createCockpitCacheScope(scopeInput)
  const cleared = await deleteRecordsWhere((record) => record.scopeKey === scope.scopeKey)
  void estimateCockpitStorage('clear_scope', scope)
  return cleared
}

export async function clearCockpitCacheForUser({ userId, facilityCode } = {}) {
  catalogGeneration += 1
  const normalizedUserId = userId == null ? null : String(userId)
  const normalizedFacilityCode = facilityCode == null ? null : String(facilityCode).toUpperCase()

  const cleared = await deleteRecordsWhere((record) => {
    if (normalizedUserId && record.userId !== normalizedUserId) {
      return false
    }
    if (normalizedFacilityCode && record.facilityCode !== normalizedFacilityCode) {
      return false
    }
    return true
  })
  void estimateCockpitStorage('clear_user')
  return cleared
}

export async function clearAllCockpitCaches({ reason = 'clear_all' } = {}) {
  catalogGeneration += 1
  const adapter = getActiveAdapter()
  if (!adapter) {
    return false
  }
  // A new session can authenticate before an old IndexedDB clear finishes.
  // Keep previews disabled if the underlying store rejected the clear.
  const clearing = adapter.clearRecords()
  catalogPurge = clearing.then(() => true, () => false)
  await clearing
  void estimateCockpitStorage(reason)
  return true
}

export function __setCockpitCacheAdapterForTests(adapter) {
  testAdapter = adapter || null
}

export function __resetCockpitCacheForTests() {
  catalogGeneration += 1
  catalogPurge = null
  testAdapter = null
  telemetryHook = null
  dbPromise = null
}
