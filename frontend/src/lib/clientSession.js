// Keep provider registration synchronous without loading the legacy HTTP client at startup.
const RUM_TRUE_VALUES = new Set(['1', 'true', 'yes', 'on']);

// Token provider - will be set by the auth context
export let getAccessToken = () => null;
export let setAccessTokenFn = () => {};
export let onRefreshFailure = async () => {};
export let getFacilityCode = () => null;
let rumModulePromise = null;

function normalizeRumBoolean(value) {
  if (value === true) {
    return true;
  }
  if (value === false || value == null) {
    return false;
  }
  return RUM_TRUE_VALUES.has(String(value).trim().toLowerCase());
}

function isBrowserRumEnabled() {
  const runtimeConfig = globalThis?.window?.__HMS_RUNTIME_CONFIG__;
  if (runtimeConfig && typeof runtimeConfig === 'object' && 'rumEnabled' in runtimeConfig) {
    return normalizeRumBoolean(runtimeConfig.rumEnabled);
  }
  return normalizeRumBoolean(import.meta.env?.VITE_RUM_ENABLED);
}

function loadRumModule() {
  if (!rumModulePromise) {
    rumModulePromise = import('./observability/rum');
  }
  return rumModulePromise;
}

function syncRumAuth() {
  if (!isBrowserRumEnabled()) {
    return;
  }
  void loadRumModule().then(({ configureRumAuth }) => {
    configureRumAuth({ getAccessToken, getFacilityCode });
  }).catch(() => {});
}

export function recordApiTimingDeferred(event) {
  if (!isBrowserRumEnabled()) {
    return;
  }
  void loadRumModule().then(({ recordApiTiming }) => {
    recordApiTiming(event);
  }).catch(() => {});
}

// Function to set the token provider from the auth context
export function setAuthTokenProvider(tokenGetter, tokenSetter, refreshFailureHandler) {
  getAccessToken = tokenGetter;
  setAccessTokenFn = tokenSetter;
  onRefreshFailure = refreshFailureHandler;
  syncRumAuth();
}

export function setFacilityCodeProvider(facilityGetter) {
  getFacilityCode = facilityGetter;
  syncRumAuth();
}
