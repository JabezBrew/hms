import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { validateLaboratoryResponse } from '../ordered-definition/model';
import { decodeVerificationDetail, validateVerificationWriteResponse, verificationTarget } from './model';
import { verificationClient } from './transport';

const responses = new WeakMap();
const localRefusals = new WeakSet();
export function currentVerificationRead(value) {
  const response = value && responses.get(value);
  if (!response) return false;
  try { assertWriteRecoveryReadCurrent(response); return true; } catch { return false; }
}
function validator(target, write) {
  return response => {
    if (target.purpose === 'result' || !write) {
      validateLaboratoryResponse(target.purpose, response);
      decodeVerificationDetail(target, response?.data);
    }
    if (write) validateVerificationWriteResponse(target, response);
  };
}
async function read(purpose, id, { signal } = {}) {
  const target = verificationTarget(purpose, id), client = verificationClient(validator(target, false));
  const response = purpose === 'result'
    ? await client.getLaboratoryResultById({ id }, { signal })
    : await client.getLaboratoryOrderById({ id }, { signal });
  assertWriteRecoveryReadCurrent(response);
  responses.set(response.data, response);
  return response.data;
}
export const verificationApi = {
  readResult: (id, options) => read('result', id, options),
  readOrder: (id, options) => read('order', id, options),
  async writeResult(id, { signal } = {}) {
    const target = verificationTarget('result', id), client = verificationClient(validator(target, true));
    // The actual generated single-result operation has NO body or notes.
    return (await client.postLaboratoryResultVerify({ id }, { signal })).data;
  },
  async writeOrder(id, { verificationNotes, signal } = {}) {
    const target = verificationTarget('order', id), client = verificationClient(validator(target, true));
    const notes = String(verificationNotes ?? '').trim();
    if ([...notes].length > 120) {
      const error = new Error('Use verification notes of up to 120 characters.');
      error.code = 'verification_notes_invalid'; localRefusals.add(error); throw error;
    }
    // This purpose always covers every pending result, including other pages.
    return (await client.postLaboratoryResultBulkVerify({ order_id: id, result_ids: [], verification_notes: notes || null }, { signal })).data;
  },
};
export function uncertainVerificationFailure(error) {
  const code = error?.data?.error?.code || error?.code || '';
  if (localRefusals.has(error)) return false; // Identity proves local refusal before any request.
  return /unconfirmed|write_uncertain/.test(code) || !(error?.status >= 400 && error.status < 500);
}
