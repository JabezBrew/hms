import * as transport from '@/lib/api/v2/client';
import { verificationObservationUnavailable } from './model';

// SOURCE DEPENDENCY: the coordinator owns the reviewed V3 opt-in transport.
// Missing support fails before dispatch; ordinary auto-ack transport is never a
// fallback. The actual opt-in validates before confirm/recovery bookkeeping.
export function verificationTransportReady() {
  return typeof transport.v2ApiWithResponseValidation === 'function';
}
export function verificationClient(validateResponse) {
  if (!verificationTransportReady()) throw verificationObservationUnavailable();
  return transport.v2ApiWithResponseValidation(validateResponse);
}
