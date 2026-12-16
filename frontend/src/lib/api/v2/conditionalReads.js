// Only the GET representations with an explicit private revalidation contract
// are eligible. Auth, policy and receipt reads must always supply their own body.
const PRIVATE_GET_PATHS = new Set([
  '/api/v2/patients', '/api/v2/wards/board', '/api/v2/dashboards/snapshot',
  '/api/v2/pharmacy/dispenses', '/api/v2/system/deployment-capabilities',
  '/api/v2/clinical/medication-catalog', '/api/v2/clinical/note-templates',
  '/api/v2/laboratory/test-catalog', '/api/v2/inventory/items', '/api/v2/wards',
]);
export const CHRONICLE_STARTUP = /^\/api\/v2\/patients\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/chronicle$/i;
export const supportsRevalidation = path => PRIVATE_GET_PATHS.has(path) || CHRONICLE_STARTUP.test(path);

function privateValidator(response) {
  const tag = response.headers.get('etag');
  const policy = response.headers.get('cache-control')?.toLowerCase().split(',').map(s => s.trim());
  return !response.redirected && /^W\/"[0-9a-f]{16}"$/.test(tag)
    && policy?.includes('private') && policy.includes('no-cache') && !policy.includes('no-store') && !policy.includes('public')
    ? tag : null;
}

async function digest(url) {
  const canonical = new URL(url, globalThis.location?.href || 'http://localhost');
  canonical.searchParams.sort();
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical.href));
  return String.fromCharCode(...new Uint8Array(bytes));
}

// The transport alone holds this instance. Neither callers nor the HTTP cache
// receive a reference to its private snapshots. Recovery leases retain only
// opaque identities and counters, so invalidation releases the bodies.
export function createConditionalReads() {
  const entries = new Map();
  let generation = 0;
  let sequence = 0;
  let network = null;
  function clear() {
    generation++;
    entries.clear();
  }
  function observeNetwork(decision) {
    // Observation time changes on every poll, even for an identical policy.
    const next = decision && JSON.stringify([decision.classification, decision.provenance,
      decision.policy_version, decision.mode, decision.access_allowed, decision.read_only,
      decision.reauth_required, decision.reauth_expires_at, decision.reason]);
    if (next !== network) {
      network = next;
      clear();
    }
  }
  async function prepare(url) {
    if (typeof structuredClone !== 'function') return null;
    const admitted = generation;
    let key;
    try { key = await digest(url); } catch { return null; } // No Web Crypto: ordinary uncached GET.
    if (admitted !== generation) throw new DOMException('The response context changed.', 'AbortError');
    // Include pending first reads in the same bounded LRU. A recreated key
    // has a different slot, even when its representation repeats.
    if (!entries.has(key)) {
      entries.set(key, { slot: Symbol(), revision: 0, order: 0, tag: null });
      if (entries.size > 200) entries.delete(entries.keys().next().value);
    }
    const { slot, tag, revision } = entries.get(key);
    const order = ++sequence;
    let confirmed = null;
    function current() {
      const entry = entries.get(key);
      return admitted === generation && entry?.slot === slot
        && (confirmed === null || entry.revision === confirmed);
    }
    return {
      current,
      tag,
      reuse(response) {
        const entry = entries.get(key);
        if (!current() || !tag || entry.revision !== revision || privateValidator(response) !== tag) {
          if (current() && entry.revision === revision && entry.order < order) entries.delete(key);
          throw new DOMException('The response could not be revalidated.', 'AbortError');
        }
        confirmed = revision;
        // A separate object is essential for transport-owned recovery leases.
        return structuredClone(entry.body);
      },
      accept(response, data) {
        const entry = entries.get(key);
        const next = response.status === 304 ? tag
          : response.status === 200 && data && typeof data === 'object' && 'data' in data
          ? privateValidator(response) : null;
        const same = next !== null && next === entry?.tag;
        if (!current() || (order < entry.order && !same)) {
          throw new DOMException('The response was superseded.', 'AbortError');
        }
        // Equal tags share a revision, so concurrent confirmations remain
        // valid. A changed tag revokes previous leases before any async work.
        if (!same) {
          entry.revision++;
          entry.tag = null;
          entry.body = undefined;
          if (next) {
            try { entry.body = structuredClone(data); entry.tag = next; } catch { /* Uncacheable. */ }
          }
        }
        entry.order = Math.max(order, entry.order);
        confirmed = entry.revision;
        entries.delete(key);
        entries.set(key, entry);
      },
    };
  }
  return { clear, observeNetwork, prepare, generation: () => generation };
}
