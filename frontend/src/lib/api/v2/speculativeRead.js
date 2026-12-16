// A TanStack fetch owns one fresh AbortSignal. Keep intent local to that fetch.
// No user, route, patient, credential or payload belongs in this marker.
const intent = new WeakSet();

export function markSpeculativeRead(signal) {
  intent.add(signal);
}

export const isSpeculativeRead = signal => intent.has(signal);
