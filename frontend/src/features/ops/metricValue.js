// Missing telemetry must remain unknown. An explicit numeric zero is a valid sample.
export function toNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}
