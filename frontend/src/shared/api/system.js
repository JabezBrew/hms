import { apiClient } from '@/lib/api-client'
import { handleV2ApiError } from '@/lib/api/v2/errors'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { v2Api } from '@/lib/api/v2/client'

const V2_FEATURE_ALIASES = Object.freeze({
  patients: ['patient_chronicle', 'patient_registration'],
  encounters: ['outpatient_encounters', 'clinical_notes'],
  wards: ['ward_task_board'],
  admissions: ['inpatient_admissions', 'discharge_workflows'],
  nursing: ['nursing_workflows'],
  nhis: ['insurance_claims'],
  admin: ['audit'],
})

const DEFAULT_V2_OPERATIONAL_CAPABILITIES = Object.freeze({
  outpatient_requires_active_clinic_schedule: false,
})

function expandV2FeatureMap(features = {}) {
  const expanded = { ...features }
  Object.entries(V2_FEATURE_ALIASES).forEach(([sourceFeature, aliases]) => {
    aliases.forEach((alias) => {
      expanded[alias] = features[sourceFeature] === true
    })
  })
  // Emergency care is independent of ward nursing. Never infer it from an
  // older or incomplete capabilities response.
  expanded.emergency_encounters = features.encounters === true && features.emergency === true
  return expanded
}

function adaptV2DeploymentCapabilities(response) {
  const data = response?.data
  if (!data) {
    return response
  }
  return {
    ...data,
    features: {
      ...expandV2FeatureMap(data.features),
      department_rosters: data.features?.department_rosters === true,
    },
    capabilities: {
      ...DEFAULT_V2_OPERATIONAL_CAPABILITIES,
      ...(data.capabilities || {}),
    },
  }
}

function adaptV2FeatureEntitlement(item = {}) {
  const featureKey = item.feature || item.feature_key || item.key
  return {
    id: featureKey,
    feature: featureKey,
    feature_key: featureKey,
    scope: 'global',
    is_enabled: item.override_enabled ?? item.enabled,
    effective_enabled: item.enabled,
    profile_default: item.profile_default,
    source: item.override_enabled === null ? 'deployment_profile' : 'global_override',
    updated_at: item.updated_at || null,
    updated_by_user_id: item.updated_by_user_id || null,
  }
}

function adaptV2FeatureEntitlementList(response) {
  const results = Array.isArray(response?.data)
    ? response.data
      .filter((item) => item.override_enabled !== null)
      .map(adaptV2FeatureEntitlement)
    : []

  return {
    results,
    count: results.length,
    next: null,
    previous: null,
  }
}

function normalizeFeatureEnabled(data = {}) {
  if (data.is_enabled !== undefined) {
    return Boolean(data.is_enabled)
  }
  return Boolean(data.enabled)
}

function assertGlobalFeatureOverride(data = {}) {
  if (data.scope && data.scope !== 'global') {
    throw new Error('Rust V2 exposes only global feature overrides; facility feature overrides are not available yet.')
  }
}

function rethrowAbortError(error) {
  if (error?.name === 'AbortError') {
    throw error
  }
}

const FEATURE_CONFIRMATION_CODES = new Set([
  'password_confirmation_required',
  'passkey_verification_required',
  'reauth_required',
  'fresh_factor_required',
])

function featureChangeError(error, fallback) {
  rethrowAbortError(error)
  const code = error?.data?.error?.code
  if ((error?.status === 409 && (code === 'feature_open_work' || code === 'feature_dependency_conflict'))
    || (error?.status === 403 && FEATURE_CONFIRMATION_CODES.has(code))) {
    return Object.assign(new Error(fallback), { code })
  }
  return new Error(fallback)
}

async function patchV2FeatureEntitlement(featureKey, data = {}, options = {}) {
  const response = await v2Api.patchAdminFeature(
    { key: featureKey },
    { enabled: normalizeFeatureEnabled(data) },
    { signal: options.signal },
  )
  return adaptV2FeatureEntitlement(response?.data)
}

export const systemApi = {
  getDeploymentCapabilities: async (options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return adaptV2DeploymentCapabilities(
          await v2Api.getSystemDeploymentCapabilities({ signal: options.signal }),
        )
      }
      return apiClient.get('/settings/deployment-capabilities/', options)
    } catch (error) {
      rethrowAbortError(error)
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to load deployment capabilities'))
      }
      throw error
    }
  },
  getFeatureEntitlements: async (params, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return adaptV2FeatureEntitlementList(
          await v2Api.getAdminFeatures({ signal: options.signal }),
        )
      }
      return apiClient.getWithPagination('/settings/feature-entitlements/', { ...options, params })
    } catch (error) {
      rethrowAbortError(error)
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to load feature entitlements'))
      }
      throw error
    }
  },
  createFeatureEntitlement: async (data, options = {}) => {
    if (isRustV2ApiMode()) {
      assertGlobalFeatureOverride(data)
      try {
        return await patchV2FeatureEntitlement(data.feature_key || data.feature, data, options)
      } catch (error) {
        throw featureChangeError(error, 'Failed to create feature entitlement')
      }
    }
    return apiClient.post('/settings/feature-entitlements/', data)
  },
  updateFeatureEntitlement: async (id, data, options = {}) => {
    if (isRustV2ApiMode()) {
      assertGlobalFeatureOverride(data)
      try {
        return await patchV2FeatureEntitlement(data.feature_key || data.feature || id, data, options)
      } catch (error) {
        throw featureChangeError(error, 'Failed to update feature entitlement')
      }
    }
    return apiClient.patch(`/settings/feature-entitlements/${id}/`, data)
  },
  deleteFeatureEntitlement: async (id, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.deleteAdminFeature(
          { key: id },
          { signal: options.signal },
        )
        return adaptV2FeatureEntitlement(response?.data)
      } catch (error) {
        throw featureChangeError(error, 'Failed to remove feature entitlement')
      }
    }
    return apiClient.delete(`/settings/feature-entitlements/${id}/`)
  },
}
