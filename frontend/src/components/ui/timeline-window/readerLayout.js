import { onSessionEnd } from '@/lib/sessionPrivacy';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

const limit = 128;
const temporary = new Map();
let bindings = new WeakMap();
onSessionEnd(() => {
  temporary.clear();
  bindings = new WeakMap();
});

// Store only an opaque preference handle and measurements. Never write a
// clinician, facility or entry identifier to browser storage or the DOM.
export async function windowLayoutKey(user, kind, entryId) {
  const facility = user?.accessContext?.facility_id ?? user?.facilityCode;
  const identity = JSON.stringify([kind + '-window-v1', facility, user?.id, entryId]);
  if (facility && user?.id && entryId && globalThis.crypto?.subtle) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
      return Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      // Restricted browsers can still remember geometry for this tab.
    }
  }
  return 'tab-' + hashQueryValue(identity);
}

function write(key, changes) {
  const entry = { ...temporary.get(key), ...changes };
  temporary.delete(key);
  temporary.set(key, entry);
  if (temporary.size > limit) temporary.delete(temporary.keys().next().value);
}

// Resolve the preference alongside the protected note read. An early gesture
// wins over a late lookup, even if the window has already been dismissed.
export function bindWindowLayout(panel, layoutKey, restore) {
  const session = bindings;
  const binding = { pending: {} };
  bindings.set(panel, binding);
  layoutKey.then(key => {
    if (session !== bindings) return;
    binding.key = key;
    if (Object.keys(binding.pending).length) write(key, binding.pending);
    if (bindings.get(panel) !== binding) return;
    const saved = temporary.get(key);
    for (const prefix of ['--reader', '--minimized']) {
      if (!binding.pending[prefix] && saved?.[prefix]) restore(prefix, saved[prefix]);
    }
  });
  return () => bindings.delete(panel);
}

export function saveWindowLayout(panel, prefix, geometry) {
  const binding = bindings.get(panel);
  if (!binding) return;
  if (binding.key) write(binding.key, { [prefix]: geometry });
  else binding.pending[prefix] = geometry;
}
