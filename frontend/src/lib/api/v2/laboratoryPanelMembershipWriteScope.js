import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './client';
import { prepareWriteIntent } from './writeReplayPolicy';
import { validId } from '@/features/laboratory/administration/model';
import { verifyMembershipReceipt } from '@/features/laboratory/administration/membership/model';
import { membershipWriteIntent } from '@/features/laboratory/administration/membership/wire';

const family = 'api/v2/laboratory/panel-membership';
export function classifyLaboratoryPanelMembershipWriteScope(path, method) {
  const write = /^\/api\/v2\/laboratory\/panels\/([^/]+)\/membership$/.exec(path);
  if (method === 'POST' && validId(write?.[1])) return { family, retryTemplate: 'POST /api/v2/laboratory/panels/:id/membership', excludeRead: true };
  const original = /^\/api\/v2\/laboratory\/panel-membership-commands\/([^/]+)$/.exec(path);
  if (method !== 'GET' || !validId(original?.[1])) return { excludeRead: true };
  let receipt;
  return { family, receiptRequestId: original[1],
    receiptMatches: async (envelope, principal) => {
      try { receipt = await verifyMembershipReceipt(envelope?.data, { requestId: original[1], actorId: principal?.id }); return true; }
      catch { return false; }
    },
    receiptFingerprint: async (_envelope, hash) => {
      if (!receipt) throw new Error('The original panel membership request could not be confirmed.');
      const wire = await membershipWriteIntent(receipt.revision.reviewed.panel.id, receipt.reviewed_input);
      const intent = prepareWriteIntent(wire, 'POST');
      if (!intent.replayable) throw new Error('The original panel membership request could not be confirmed.');
      return hash(intent.input);
    },
  };
}

export async function laboratoryPanelMembershipRecoveryCandidate(store, origin) {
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
