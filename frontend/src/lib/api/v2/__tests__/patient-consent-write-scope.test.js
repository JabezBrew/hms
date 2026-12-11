import { describe, expect, it } from 'vitest';
import { classifyWriteScope } from '../writeScopeRouter';

const patient = '10000000-0000-4000-8000-000000000001';
const id = '10000000-0000-4000-8000-000000000002';
const requestId = '10000000-0000-4000-8000-000000000003';
const path = `/api/v2/patients/${patient}/chronicle/consents`;
const digest = (value) => Promise.resolve(value);
const payload = {
  request_id: requestId,
  scope: 'internal_care_team',
  purpose: 'Synthetic review',
  expires_at: '2027-01-01T10:00:00Z',
};
const record = {
  ...payload, id, status: 'active', created_at: '2026-12-01T10:00:00Z', revoked_at: null,
};

describe('patient consent write recovery', () => {
  it('excludes ordinary list reads and matches only the exact grant request', async () => {
    const list = await classifyWriteScope({ method: 'GET', resolvedPath: path });
    expect(list.excludeRead).toBe(true);
    const write = await classifyWriteScope({ method: 'POST', resolvedPath: path, body: payload });
    expect(write.replayRequestId).toBe(requestId);
    const read = await classifyWriteScope({ method: 'GET', resolvedPath: `${path}/requests/${requestId}` });
    const data = { request_id: requestId, kind: 'grant', applied: true, grant: record };
    expect(read.receiptMatches({ data })).toBe(true);
    const intent = await write.intentFingerprint({ body: payload }, digest);
    expect(await read.receiptFingerprint({ data }, digest)).toBe(intent);
    expect(await read.receiptFingerprint({ data: { ...data, grant: { ...record, purpose: 'Another review' } } }, digest)).not.toBe(intent);
    expect(read.receiptMatches({ data: { ...data, request_id: id } })).toBe(false);
  });

  it('binds revoke recovery to the exact grant ID and rejects a fake transition', async () => {
    const write = await classifyWriteScope({ method: 'POST', resolvedPath: `${path}/${id}/revoke`, body: payload });
    const read = await classifyWriteScope({ method: 'GET', resolvedPath: `${path}/requests/${requestId}` });
    const data = { request_id: requestId, kind: 'revoke', applied: false, grant: { ...record, status: 'expired' } };
    const intent = await write.intentFingerprint({}, digest);
    expect(read.receiptMatches({ data })).toBe(true);
    expect(await read.receiptFingerprint({ data }, digest)).toBe(intent);
    expect(await read.receiptFingerprint({ data: { ...data, grant: { ...data.grant, id: patient } } }, digest)).not.toBe(intent);
    expect(read.receiptMatches({ data: { ...data, applied: true } })).toBe(false);
  });
});
