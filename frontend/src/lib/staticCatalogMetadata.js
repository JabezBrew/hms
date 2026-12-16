// Only canonical first-page shapes cross the storage boundary. References,
// operator-authored strings, workflow values and entitlement flags stay live.
const variants = {
  wards: [100],
  services: [25, 100],
  capabilities: [1],
  tests: [24],
  templates: [15, 25],
  formulary: [25],
}

const profileLabels = new Set([
  'CHPS Compound', 'Health Center', 'Clinic', 'Hospital', 'District Hospital',
  'Regional Hospital', 'Teaching Hospital', 'Hospital Network',
])

export const isCatalogProfileLabel = (value) => profileLabels.has(value)

export function staticCatalogKey(catalog, variant) {
  return typeof catalog === 'string' && Object.hasOwn(variants, catalog) && variants[catalog].includes(variant)
    ? `catalog:v1:${catalog}:${variant}` : null
}

function exactFields(value, fields) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype
    || Reflect.ownKeys(value).length !== fields.length) return false
  return fields.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
  })
}

const count = (value, max) => Number.isInteger(value) && value >= 0 && value <= max

export function validStaticCatalogEntry(key, value) {
  if (typeof key !== 'string' || !exactFields(value, ['nonPhi', 'metadata']) || value.nonPhi !== true) return false
  const [, , catalog, pageSize] = key.split(':')
  if (key !== staticCatalogKey(catalog, Number(pageSize))) return false
  const { metadata } = value
  if (catalog === 'capabilities') {
    return exactFields(metadata, ['profileLabel']) && isCatalogProfileLabel(metadata.profileLabel)
  }
  const ward = catalog === 'wards'
  return exactFields(metadata, ward ? ['pageSize', 'rows', 'beds'] : ['pageSize', 'rows'])
    && metadata.pageSize === Number(pageSize) && count(metadata.rows, metadata.pageSize)
    && (!ward || count(metadata.beds, 100000))
}
