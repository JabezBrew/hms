// Only the API can confirm that a facility has no network restrictions.
// Version zero is never an onsite determination or a preview.
export function networkRestrictionsOff(value) {
  return value?.classification === 'unrestricted' && value.policy_version === 0
    && value.reason === 'policy_unconfigured' && value.mode === null
    && ['direct', 'trusted_proxy'].includes(value.provenance)
    && value.access_allowed === true && value.read_only === false
    && value.reauth_required === false && value.reauth_expires_at === null;
}

export function hasNetworkDecision(value) {
  return networkRestrictionsOff(value) || (['onsite', 'offsite'].includes(value?.classification)
    && Number.isSafeInteger(value.policy_version) && value.policy_version > 0);
}
