import { apiClient, handleApiError } from '../api-client';
import { handleV2ApiError } from './v2/errors';
import { isRustV2ApiMode } from './v2/runtime';
import { v2Api } from './v2/client';

const RUST_V2_CROSS_FACILITY_REFERRAL_UNSUPPORTED_MESSAGE =
  'Cross-facility referral requests are not supported by Rust V2 yet.';
const RUST_V2_CONSENT_TOKEN_DEFERRED_MESSAGE =
  'Consent access tokens are intentionally deferred in Rust V2 pending product decisions on cross-facility token issuance, expiry, retrieval, and audit rules.';

const RUST_V2_CONSENT_SCOPES = new Set([
  'internal_care_team',
  'referral_coordination',
  'billing_disclosure',
]);

function rethrowAbortError(error) {
  if (error?.name === 'AbortError') {
    throw error;
  }
}

function normalizeConsentPurpose(payload) {
  return String(
    payload.purpose
      || payload.reason
      || payload.consent_reason
      || payload.summary
      || '',
  ).trim();
}

function v2ConsentGrantPayload(payload = {}) {
  if (payload.patient_identity_id != null || payload.target_facility_code != null || payload.source_facility_code != null) {
    throw new Error('Cross-facility consent is unavailable.');
  }
  const patientId = payload.patient_id || payload.patient;
  if (!patientId) {
    throw new Error('Patient id is required to create a Rust V2 consent grant');
  }

  const scope = String(payload.scope || '').trim().toLowerCase();
  if (!RUST_V2_CONSENT_SCOPES.has(scope)) {
    throw new Error('Select a supported consent scope.');
  }

  const grant = {
    patient_id: patientId,
    scope,
    purpose: normalizeConsentPurpose(payload),
  };

  if (payload.expires_at) {
    grant.expires_at = payload.expires_at;
  }

  return grant;
}

function adaptV2ConsentGrant(grant) {
  if (!grant) {
    return grant;
  }
  return {
    ...grant,
    patient: grant.patient_id,
    reason: grant.purpose,
    consent_reason: grant.purpose,
  };
}

export const consentApi = {
  createReferral: async (payload, options = {}) => {
    if (isRustV2ApiMode()) {
      throw new Error(RUST_V2_CROSS_FACILITY_REFERRAL_UNSUPPORTED_MESSAGE);
    }
    try {
      return await apiClient.post('/consent/referrals/', payload, options);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create referral'));
    }
  },

  createConsentGrant: async (payload, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postConsents(
          v2ConsentGrantPayload(payload),
          { signal: options.signal },
        );
        return adaptV2ConsentGrant(response?.data);
      }
      return await apiClient.post('/consent/grants/', payload);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to grant consent'));
      }
      throw new Error(handleApiError(error, 'Failed to grant consent'));
    }
  },

  issueAccessToken: async (consentId, payload, options = {}) => {
    if (isRustV2ApiMode()) {
      throw new Error(RUST_V2_CONSENT_TOKEN_DEFERRED_MESSAGE);
    }
    try {
      return await apiClient.post(`/consent/grants/${consentId}/issue_token/`, payload, options);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to issue access token'));
    }
  },
};
