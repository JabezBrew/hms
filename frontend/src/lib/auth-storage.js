import { safeStorage, rawStorage } from "@/lib/safe-storage";

let activeUser = null;
export const forgetActiveUser = () => { activeUser = null; };

function rememberUser(user) {
  activeUser = user;
  const facilityCode = typeof user?.facilityCode === "string" ? user.facilityCode : null;
  const stored = safeStorage.setJSON("auth_user", { facilityCode });
  if (!stored) safeStorage.remove("auth_user");
  rawStorage.remove("user");
  return stored;
}

export const AUTH_STORAGE_KEYS = {
  user: { current: "auth_user", legacy: "user" },
  sessionStartTime: { current: "auth_session_start_time", legacy: "sessionStartTime" },
  lastActivityAt: { current: "auth_last_activity_at", legacy: "lastActivityAt" },
  refreshTokenIssuedAt: { current: "auth_refresh_token_issued_at", legacy: "refreshTokenIssuedAt" },
  sessionIdleExpiresAt: { current: "auth_session_idle_expires_at", legacy: "sessionIdleExpiresAt" },
  sessionAbsoluteExpiresAt: { current: "auth_session_absolute_expires_at", legacy: "sessionAbsoluteExpiresAt" },
};

const getKeyPair = (key) => {
  const pair = AUTH_STORAGE_KEYS[key];
  if (!pair) {
    throw new Error(`Unknown auth storage key: ${key}`);
  }
  return pair;
};

// Never migrate a full profile. Keep the facility hint only, even before a
// failed offline boot. The server must supply the current account and grants.
function readHint(pair, current, fallback) {
  const legacy = rawStorage.get(pair.legacy);
  const raw = current ?? legacy;
  if (raw === null) return fallback;
  if (legacy !== null) rawStorage.remove(pair.legacy);
  try {
    const user = JSON.parse(raw);
    if (!user || typeof user !== "object" || Array.isArray(user) ||
        (user.facilityCode != null && typeof user.facilityCode !== "string")) throw new Error();
    const hint = JSON.stringify({ facilityCode: user.facilityCode ?? null });
    if (current !== hint && !safeStorage.set(pair.current, hint)) safeStorage.remove(pair.current);
    return hint;
  } catch {
    safeStorage.remove(pair.current);
    // Signal the provider's malformed-hint cleanup without returning raw data.
    return "invalid";
  }
}

export const getAuthValue = (key, fallback = null) => {
  const pair = getKeyPair(key);
  const current = safeStorage.get(pair.current);
  if (key === "user") return readHint(pair, current, fallback);
  if (current !== null) return current;
  const legacy = rawStorage.get(pair.legacy);
  if (legacy !== null) setAuthValue(key, legacy);
  return legacy ?? fallback;
};

export const setAuthValue = (key, value) => {
  const pair = getKeyPair(key);
  if (key === "user") return rememberUser(JSON.parse(value));
  const stored = safeStorage.set(pair.current, value);
  if (stored) rawStorage.remove(pair.legacy);
  return stored;
};

// Compatibility consumers read the authenticated in-memory snapshot only.
export const getAuthJSON = (key, fallback = null) => {
  if (key === "user") return activeUser ?? fallback;
  try { return JSON.parse(getAuthValue(key)) ?? fallback; }
  catch { return fallback; }
};

export const setAuthJSON = (key, value) =>
  key === "user" ? rememberUser(value) : setAuthValue(key, JSON.stringify(value));

export const removeAuthValue = (key) => {
  if (key === "user") forgetActiveUser();
  const pair = getKeyPair(key);
  safeStorage.remove(pair.current);
  rawStorage.remove(pair.legacy);
};
