import { getV2ClientScopeKey } from './client';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { prepareWriteIntent } from './writeReplayPolicy';
import { validId } from '@/features/laboratory/administration/model';
import { verifyConfigurationReceipt } from '@/features/laboratory/administration/configuration/model';
import { configurationWire } from '@/features/laboratory/administration/configuration/wire';

const family = 'api/v2/laboratory/catalog-configuration';

export function classifyLaboratoryConfigurationWriteScope(path, method) {
  const correction = /^\/api\/v2\/laboratory\/(?:panels\/([^/]+)\/definition-corrections|test-catalog\/([^/]+)\/turnaround-corrections)$/.exec(path);
  if (method === 'POST' && (path === '/api/v2/laboratory/panels' || validId(correction?.[1] || correction?.[2]))) {
    const retryTemplate = correction ? path.replace(correction[1] || correction[2], ':id') : path;
    return { family, retryTemplate: `POST ${retryTemplate}`, excludeRead: true };
  }
  const original = /^\/api\/v2\/laboratory\/catalog-configuration-commands\/([^/]+)$/.exec(path);
  if (method !== 'GET' || !validId(original?.[1])) return { excludeRead: true };

  let receipt;
  return { family, receiptRequestId: original[1],
    receiptMatches: async (envelope, principal) => {
      try {
        receipt = await verifyConfigurationReceipt(envelope?.data, { requestId: original[1], actorId: principal?.id });
        return true;
      } catch { return false; }
    },
    receiptFingerprint: async (_envelope, digest) => {
      const wire = await configurationWire(receipt.reviewed_input);
      const intent = prepareWriteIntent(wire, wire.method);
      if (!intent.replayable) throw new Error('The original laboratory configuration could not be confirmed.');
      return digest(intent.input);
    },
  };
}

export async function laboratoryConfigurationRecoveryCandidate(store, origin) {
  const current = () => {
    const now = store.current();
    return origin.scope && origin.context?.authority && origin.context?.transport && now.scope === origin.scope && now.activation === origin.activation
      && now.context?.authority === origin.context.authority && now.context?.transport === origin.context.transport
      && origin.context.authority === currentNetworkAuthorityScope() && origin.context.transport === getV2ClientScopeKey();
  };
  if (!current()) return null;
  const hash = await store.digest(`family:${family}`);
  if (!current()) return null;
  const entries = store.load().entries.filter(entry => entry.scope === origin.scope);
  if (entries.some(entry => store.active(entry.id))) return null;
  const candidates = entries.filter(entry => entry.family === hash);
  return candidates.length === 1 && validId(candidates[0].uuid) ? candidates[0].uuid : null;
}
