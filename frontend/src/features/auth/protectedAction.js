import { tokenClaims } from './clock';

const VERIFICATION_CODES = new Set([
  'reauth_required', 'password_confirmation_required', 'passkey_verification_required',
]);

export function needsCredentialConfirmation(error) {
  return error?.status === 403 && VERIFICATION_CODES.has(error.data?.error?.code);
}

// Early warning only. The API independently checks the actor, current session,
// credential deadline, permissions and network policy on every operation.
export function credentialWindowExpired(clock, token = clock?.token) {
  if (!clock || !token) return false;
  try {
    const deadline = new Date((tokenClaims(token).auth_time + 900) * 1000).toISOString();
    return !(clock.remaining(deadline) > 0);
  } catch {
    return true;
  }
}
