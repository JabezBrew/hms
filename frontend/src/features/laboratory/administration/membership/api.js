import { v2Request, v2RequestWithDispatchObserver } from '@/lib/api/v2/client';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { assertWriteRecoveryReadCurrent, copyWriteResponseMetadata, getWriteUncertaintySnapshot, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { exact, validId } from '../model';
import { membershipHistory, membershipInputDigest, membershipPreview, membershipReceipt, membershipRevision, verifyMembershipReceipt } from './model';
import { membershipGenerated } from './wire';

const invalid = () => new Error('Panel membership evidence is unavailable.');
const assertLive = signal => { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); };
const assertId = id => { if (!validId(id)) throw invalid(); };
const assertActor = actorId => { assertId(actorId); if (currentNetworkPrincipal()?.id !== actorId) throw invalid(); };
const meta = value => Boolean(value?.meta && typeof value.meta === 'object' && !Array.isArray(value.meta));
const dataFrom = response => { if (!exact(response, ['data', 'meta']) || !meta(response)) throw invalid(); return response.data; };

async function read(signal, validate, send) {
  assertLive(signal);
  const { createGeneratedClient } = await membershipGenerated();
  const client = createGeneratedClient(request => v2Request({ ...request, validateResponse: validate, skipAuthRefresh: true }));
  assertLive(signal);
  const response = await send(client);
  assertLive(signal);
  assertWriteRecoveryReadCurrent(response);
  return { value: response.data, response };
}

export function membershipWriteBlocked() {
  const value = getWriteUncertaintySnapshot();
  return value.unavailable || value.entries.length > 0;
}

export class MembershipWriteUnconfirmed extends Error {
  constructor(error) {
    super('The panel membership request may have been recorded. Check its original result.', { cause: error });
    this.name = 'MembershipWriteUnconfirmed';
  }
}

export const membershipApi = {
  preview(panelId, input, { signal } = {}) {
    assertId(panelId);
    return read(signal, value => membershipPreview(dataFrom(value), panelId, input),
      client => client.previewLaboratoryPanelMembership({ panel_id: panelId }, input, { signal }));
  },
  history(panelId, { cursor, signal } = {}) {
    assertId(panelId);
    return read(signal, value => { if (!meta(value)) throw invalid(); membershipHistory(value); },
      client => client.listLaboratoryPanelMembershipHistory({ panel_id: panelId }, { signal, query: { limit: 25, ...(cursor ? { cursor } : {}) } }))
      .then(result => ({ ...result, value: result.response }));
  },
  revision(panelId, revisionId, { signal } = {}) {
    assertId(panelId); assertId(revisionId);
    return read(signal, value => membershipRevision(dataFrom(value), { panelId, revisionId }),
      client => client.getLaboratoryPanelMembershipRevision({ panel_id: panelId, revision_id: revisionId }, { signal }));
  },
  async original(requestId, actorId, { signal, command } = {}) {
    assertId(requestId); assertActor(actorId);
    const expected = { requestId, actorId, ...command };
    const result = await read(signal, value => membershipReceipt(dataFrom(value), expected),
      client => client.getLaboratoryPanelMembershipReceipt({ client_request_id: requestId }, { signal }));
    await verifyMembershipReceipt(result.value, expected);
    assertLive(signal); assertActor(actorId); assertWriteRecoveryReadCurrent(result.response);
    return result;
  },
  async write(command, { signal, current, onDispatch }) {
    const { panelId, actorId, body, reviewed } = command;
    assertId(panelId); assertActor(actorId); assertLive(signal);
    const [expectedDigest, { createGeneratedClient }] = await Promise.all([membershipInputDigest(panelId, body), membershipGenerated()]);
    const expected = { requestId: body.client_request_id, panelId, actorId, body, reviewed, expectedDigest };
    let dispatched = false;
    const client = createGeneratedClient(request => v2RequestWithDispatchObserver({ ...request, skipAuthRefresh: true,
      validateResponse: value => membershipReceipt(dataFrom(value), expected),
    }, () => { dispatched = true; onDispatch(); }));
    assertLive(signal); assertActor(actorId);
    if (!current() || membershipWriteBlocked()) throw invalid();
    try {
      const response = await client.correctLaboratoryPanelMembership({ panel_id: panelId }, body, { signal });
      if (!current()) {
        markWriteResponseUncertain(response);
        throw copyWriteResponseMetadata(new MembershipWriteUnconfirmed(), response);
      }
      return { value: response.data, response };
    } catch (error) {
      if (!dispatched || error instanceof MembershipWriteUnconfirmed) throw error;
      const code = error?.data?.error?.code || '';
      if (error?.status >= 400 && error.status < 500 && !/unconfirmed|uncertain/.test(code)) throw error;
      try { markWriteResponseUncertain(error); } catch { /* Keep the shared barrier closed on storage faults. */ }
      throw copyWriteResponseMetadata(new MembershipWriteUnconfirmed(error), error);
    }
  },
};
