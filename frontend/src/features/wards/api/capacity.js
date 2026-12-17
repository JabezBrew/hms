import { v2Api } from '@/lib/api/v2/client';
import { acknowledgeWriteResponse, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';

const isId = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const fits = (text, size) => text.length > 0 && new TextEncoder().encode(text).length <= size;

export class CapacityUnconfirmedError extends Error {
  constructor() {
    super('The change may already be saved. Check the ward and its beds before making another change.');
  }
}

export async function saveCapacity({ ward, code, name }, signal) {
  if (!fits(code, 64)) throw new Error('Enter a code of up to 64 bytes.');
  if (!ward && !fits(name, 160)) throw new Error('Enter a ward name of up to 160 bytes.');
  if (ward && (!isId(ward.id) || ward.status !== 'active')) throw new Error('Select an active ward.');
  let response;
  try {
    response = ward
      ? await v2Api.postWardBed({ id: ward.id }, { bed_code: code, section_id: null }, { signal })
      : await v2Api.postWard({ code, name }, { signal });
    const saved = response?.data;
    const matches = isId(saved?.id) && (ward
      ? saved.ward_id === ward.id && saved.bed_code === code && saved.section_id === null && saved.status === 'available'
      : saved.code === code && saved.name === name && saved.status === 'active');
    if (!matches) throw new CapacityUnconfirmedError();
    acknowledgeWriteResponse(response);
    return saved;
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    if (error.status >= 400 && error.status < 500 && !error.data?.error?.code?.endsWith('_write_unconfirmed')) {
      throw new Error('Check that the code is unique and you still have permission to manage wards and beds.');
    }
    markWriteResponseUncertain(response || error);
    throw new CapacityUnconfirmedError();
  }
}
