import { scheduleInputDigest, scheduleReceipt } from '@/features/referrals/scheduling/receipt';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './session';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const subject = new RegExp(`^/api/v2/patients/(${uuid})/referrals/(${uuid})/scheduling/(commands|requests/(${uuid}))$`, 'i');
const family = 'referral-schedule';
const primary = target => `${family}:${target.patientId}:${target.id}`.toLowerCase();
const fingerprint = (target, requestId, inputDigest, digest) => digest(JSON.stringify([family, primary(target), requestId, inputDigest]));

export function classifyReferralScheduleWriteScope(path) {
  const match = subject.exec(path);
  if (!match) return null;
  const [, patientId, id, operation, requestId] = match;
  const target = { patientId, id };
  const common = { family, primary: primary(target), extraReference: primary(target) };
  if (operation === 'commands') return {
    ...common,
    excludeRead: true,
    retryTemplate: 'POST /api/v2/patients/:id/referrals/:id/scheduling/commands',
    intentFingerprint: async (request, digest) => fingerprint(target, request.body.client_request_id, await scheduleInputDigest(request.body), digest),
  };
  return {
    ...common,
    receiptRequestId: requestId,
    receiptMatches(envelope, principal) {
      try { scheduleReceipt(envelope?.data, { target, actorId: principal?.id, requestId, original: true }); return true; }
      catch { return false; }
    },
    receiptFingerprint: (envelope, digest) => fingerprint(target, requestId, envelope.data.input_digest, digest),
  };
}

export async function referralScheduleRecoveryCandidate(target, store, origin) {
  const current = () => {
    const now = store.current();
    return origin.scope && origin.context?.authority && origin.context?.transport && now.scope === origin.scope
      && now.activation === origin.activation && now.context?.authority === origin.context.authority && now.context?.transport === origin.context.transport
      && origin.context.authority === currentNetworkAuthorityScope() && origin.context.transport === getV2ClientScopeKey();
  };
  if (!current() || !subject.test(`/api/v2/patients/${target?.patientId}/referrals/${target?.id}/scheduling/commands`)) return null;
  const [familyHash, referenceHash] = await Promise.all([store.digest(`family:${family}`), store.digest(`reference:${primary(target)}`)]);
  if (!current()) return null;
  const entries = store.load().entries.filter(entry => entry.scope === origin.scope);
  if (entries.some(entry => store.active(entry.id))) return null;
  const candidates = entries.filter(entry => entry.family === familyHash && entry.primary_reference === referenceHash);
  return candidates.length === 1 && candidates[0].uuid ? { requestId: candidates[0].uuid, entryId: candidates[0].id } : null;
}
