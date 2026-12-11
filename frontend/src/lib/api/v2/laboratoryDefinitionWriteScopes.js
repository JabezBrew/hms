import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './client';
import { validId } from '@/features/laboratory/administration/model';
import { verifiedReceipt } from '@/features/laboratory/administration/definitions/model';
import { definitionWire } from '@/features/laboratory/administration/definitions/wire';
import { prepareWriteIntent } from './writeReplayPolicy';
const family = 'api/v2/laboratory/test-definitions';
export function classifyLaboratoryDefinitionWriteScope(path, method) {
  if (method === 'POST' && path === '/api/v2/laboratory/test-catalog') return { family, retryTemplate: 'POST /api/v2/laboratory/test-catalog', excludeRead: true };
  const correction = /^\/api\/v2\/laboratory\/test-catalog\/([^/]+)\/definition-corrections$/.exec(path);
  if (method === 'POST' && correction && validId(correction[1])) return { family, retryTemplate: 'POST /api/v2/laboratory/test-catalog/:id/definition-corrections', excludeRead: true };
  const original = /^\/api\/v2\/laboratory\/test-definition-commands\/([^/]+)$/.exec(path);
  // Current definitions, revision detail and general metadata never acknowledge.
  if (method !== 'GET' || !original || !validId(original[1])) return { excludeRead: true };
  let validated;
  return { family, receiptRequestId: original[1],
    receiptMatches: async (envelope, principal) => {
      try { if (!validId(principal?.id)) return false; validated = await verifiedReceipt(envelope?.data, { requestId: original[1], actorId: principal.id }); return true; }
      catch { return false; }
    },
    receiptFingerprint: async (_envelope, digest) => {
      if (!validated) throw new Error('The original definition request could not be confirmed.');
      const wire = await definitionWire(validated.reviewed_input);
      const intent = prepareWriteIntent({ path: wire.path, resolvedPath: wire.path, query: {}, body: wire.body }, wire.method);
      if (!intent.replayable) throw new Error('The original definition intent could not be confirmed.');
      return digest(intent.input);
    },
  };
}
export async function laboratoryDefinitionRecoveryCandidate(store, origin) {
  const current = () => { const now = store.current(); return origin.scope && origin.context?.authority && origin.context?.transport
    && now.scope === origin.scope && now.activation === origin.activation && now.context?.authority === origin.context.authority
    && now.context?.transport === origin.context.transport && origin.context.authority === currentNetworkAuthorityScope()
    && origin.context.transport === getV2ClientScopeKey(); };
  if (!current()) return null;
  const hash = await store.digest(`family:${family}`); if (!current()) return null;
  const entries = store.load().entries.filter(entry => entry.scope === origin.scope);
  if (entries.some(entry => store.active(entry.id))) return null;
  const candidates = entries.filter(entry => entry.family === hash);
  return candidates.length === 1 && validId(candidates[0].uuid) ? candidates[0].uuid : null;
}
