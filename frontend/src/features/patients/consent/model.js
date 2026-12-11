export const consentScopes = {
  internal_care_team: 'Internal care team',
  referral_coordination: 'Referral coordination',
  billing_disclosure: 'Billing disclosure',
};

const scopeNames = Object.keys(consentScopes);
const statuses = ['active', 'revoked', 'expired'];
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatConsentTime = (value) => value ? dateTime.format(new Date(value)) : 'No expiration';

export function consentOutcome({ kind, grant, applied }) {
  if (kind === 'grant') return 'Consent recorded.';
  if (applied) return 'Consent revoked.';
  return grant.status === 'expired' ? 'Consent had already expired.' : 'Consent was already revoked.';
}

export const isConsentId = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  && value !== '00000000-0000-0000-0000-000000000000';

function confirmedInstant(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function consentGrant(value) {
  if (!value || !isConsentId(value.id) || !scopeNames.includes(value.scope)
    || typeof value.purpose !== 'string' || !value.purpose
    || !statuses.includes(value.status) || !confirmedInstant(value.created_at)
    || (value.expires_at !== null && !confirmedInstant(value.expires_at))
    || (value.status === 'revoked' ? !confirmedInstant(value.revoked_at) : value.revoked_at !== null)) {
    throw new Error('The consent record could not be verified.');
  }
  return value;
}

export function grantIntent(value) {
  return [value.scope, value.purpose, value.expires_at == null ? null : Date.parse(value.expires_at)];
}

export function consentReceipt(value, { requestId, kind, grantId, body } = {}) {
  if (!value || !isConsentId(value.request_id) || value.request_id !== requestId
    || typeof value.applied !== 'boolean'
    || !['grant', 'revoke'].includes(value.kind) || (kind && value.kind !== kind)) {
    throw new Error('The consent receipt could not be verified.');
  }
  const grant = consentGrant(value.grant);
  if ((value.kind === 'grant' && (!value.applied || grant.status !== 'active'))
    || (value.kind === 'grant' && body && JSON.stringify(grantIntent(body)) !== JSON.stringify(grantIntent(grant)))
    || (value.kind === 'revoke' && (grant.status === 'active' || (value.applied && grant.status !== 'revoked')
      || (grantId && grant.id !== grantId)))) {
    throw new Error('The consent receipt does not match the submitted change.');
  }
  return value;
}
