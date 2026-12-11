import { originalRosterReceipt, validRosterId } from '@/features/admin/roster/model';
import { getV2ClientScopeKey } from './client';
import { currentNetworkAuthorityScope } from './networkAccessGuard';

const root = '/api/v2/admin/department-rosters';
const route = /^\/api\/v2\/admin\/department-rosters\/([^/]+)\/(.+)$/;

export function classifyRosterWriteScope(path, method) {
  const match = route.exec(path);
  if (!match || !validRosterId(match[1])) return { excludeRead: true };
  const [, departmentId, suffix] = match;
  if (method === 'POST') {
    const shape = suffix.replace(/^entries\/[^/]+\/override$/, 'entries/:id/override')
      .replace(/^memberships\/[^/]+\/end$/, 'memberships/:id/end')
      .replace(/^team-drafts\/[^/]+\/cancel$/, 'team-drafts/:id/cancel')
      .replace(/^team-coverage\/[^/]+\/amend$/, 'team-coverage/:id/amend');
    if (['duty-types', 'entries', 'publish', 'entries/:id/override', 'teams', 'memberships', 'memberships/:id/end', 'team-roster-applications', 'team-drafts/:id/cancel', 'team-coverage/:id/amend'].includes(shape)) {
      return { primary: departmentId, retryTemplate: `POST ${root}/:id/${shape}` };
    }
  }
  const requestId = /^commands\/([^/]+)$/.exec(suffix)?.[1];
  if (!validRosterId(requestId)) return { excludeRead: true };
  return {
    receiptRequestId: requestId,
    receiptMatches: async (envelope, principal) => {
      if (!principal?.id) return false;
      try { originalRosterReceipt(envelope?.data, departmentId, requestId); return true; }
      catch { return false; }
    },
  };
}

export async function rosterRecoveryCandidate(store, origin, departmentId) {
  if (!validRosterId(departmentId)) return null;
  const current = () => {
    const now = store.current();
    return origin.scope && origin.context?.authority && origin.context?.transport
      && now.scope === origin.scope && now.activation === origin.activation
      && now.context?.authority === origin.context.authority && now.context?.transport === origin.context.transport
      && currentNetworkAuthorityScope() === origin.context.authority && getV2ClientScopeKey() === origin.context.transport;
  };
  if (!current()) return null;
  const [family, unit] = await Promise.all([
    store.digest('family:api/v2/admin/department-rosters'),
    store.digest(`reference:${departmentId.toLowerCase()}`),
  ]);
  if (!current()) return null;
  const matches = store.load().entries.filter(entry => entry.scope === origin.scope && entry.family === family
    && entry.primary_reference === unit && !store.active(entry.id));
  return matches.length === 1 && validRosterId(matches[0].uuid) ? matches[0].uuid : null;
}
