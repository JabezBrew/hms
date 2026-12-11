import { v2Api } from '@/lib/api/v2/client';
import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { historyUnavailable, validHistoryId, wardRoundHistory } from './model';

// Keep actual envelope provenance private. A copied DTO or preseeded query value
// is not a current protected read. This read never acknowledges any command.
const responses = new WeakMap();
export function isHistoryObservationCurrent(value) {
  const response = value && responses.get(value);
  if (!response) return false;
  try { assertWriteRecoveryReadCurrent(response); return true; } catch { return false; }
}
export async function readWardRoundHistory(patientId, roundId, { signal } = {}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!validHistoryId(patientId) || !validHistoryId(roundId)) throw historyUnavailable();
  const response = await v2Api.getPatientChronicleWardRound({ patient_id: patientId, round_id: roundId }, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  assertWriteRecoveryReadCurrent(response);
  const detail = wardRoundHistory(response?.data, { patientId, roundId });
  responses.set(detail, response);
  return detail;
}
