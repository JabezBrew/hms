import { getClientDeviceLabel } from '@/lib/device-label';
import { getNetworkProfile, recordNetworkLatency } from '@/shared/lib/networkProfile';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { publishFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import { activeTokenClock, clockGeneration, clockNow, invalidateServerClockReads, recordServerClockResponse, setActiveTokenClock } from '@/shared/lib/serverClock';

import { CHRONICLE_STARTUP, createConditionalReads, supportsRevalidation } from './conditionalReads';
import { apiErrorFromEnvelope } from './errors';
import { attachReadDenial } from './readDenials';
import { isSpeculativeRead } from './speculativeRead';
import { appendV2QueryParams, buildV2ApiUrl } from './runtime';
import { assertNetworkRequestAllowed, currentConfirmedNetworkDecision, currentNetworkAuthorityScope, currentNetworkPrincipal, currentNetworkReadOwnerValue, isLaboratoryPanelMembershipPreview, isNetworkWorkflowWrite, isOwnSessionRequest, networkClockCurrent, resetNetworkAccessGuardForTests, subscribeNetworkOwner, waitForNetworkRequestAccess } from './networkAccessGuard';
import { assertWriteAttemptDispatchAllowed, attachWriteResponseMetadata, beginWriteAttempt, captureWriteRecoveryRead, confirmWriteAttempt, markWriteAttemptUncertain, recordWriteRecoveryRead, rejectWriteAttempt, resetWriteUncertaintyForTests } from './writeUncertainty';

let getAccessToken = () => null;
let setAccessToken = () => {};
let onRefreshFailure = async () => {};
let getFacilityCode = () => null;
let canRefreshSession = () => true;
let canUseSession = () => true;
let isRefreshing = false;
let refreshPromise = null;
let clientConfigured = false;
let pendingBoot = null;
const scopeSubscribers = new Set();
const FACTOR_REQUIRED_CODES = new Set(['passkey_verification_required', 'password_confirmation_required', 'reauth_required']);
const conditionalReads = createConditionalReads();
export function subscribeV2ClientScope(subscriber) { scopeSubscribers.add(subscriber); return () => scopeSubscribers.delete(subscriber); }
// Denial currentness follows committed owner transitions, not observation-clock
// invalidation or equivalent React reconfiguration. Compare the raw transport
// owner only in private RAM: query-key hashes are not identity attestations.
// Witnesses retain only the epoch, so every actual A -> B -> A remains obsolete.
let readOwner = null; let readOwnerEpoch = 0;
export const getV2ReadOwnerEpoch = () => readOwnerEpoch;
function observeReadOwner() {
  let owner = null;
  try { const principal = currentNetworkPrincipal(); owner = [getAccessToken(), getFacilityCode(), currentNetworkAuthorityScope(), currentNetworkReadOwnerValue(), principal?.id, principal?.facility_id, principal?.active_profile, principal?.session_version, principal?.permission_version]; } catch { /* Unknown owner invalidates existing denial witnesses. */ }
  if (!owner || !readOwner || owner.some((value, index) => !Object.is(value, readOwner[index]))) {
    readOwner = owner;
    readOwnerEpoch++;
    conditionalReads.clear();
  }
  return readOwnerEpoch;
}
subscribeNetworkOwner(() => {
  observeReadOwner();
  conditionalReads.observeNetwork(currentConfirmedNetworkDecision(getV2ClientScopeKey(), currentNetworkAuthorityScope()));
});
const publishScopeChange = () => { observeReadOwner(); invalidateServerClockReads(); scopeSubscribers.forEach((subscriber) => subscriber()); };

function hashScopeValue(value) {
  let hash = 0;
  const input = String(value || '');
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) - hash) + input.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

function bindClient({
  getAccessToken: tokenGetter,
  setAccessToken: tokenSetter,
  onRefreshFailure: refreshFailureHandler,
  getFacilityCode: facilityGetter,
  canRefreshSession: canRefreshSessionChecker,
  canUseSession: sessionUseChecker,
} = {}) {
  if (typeof tokenGetter === 'function') {
    getAccessToken = tokenGetter;
  }
  if (typeof tokenSetter === 'function') {
    setAccessToken = (token, result) => { tokenSetter(token, result); publishScopeChange(); };
  }
  if (typeof refreshFailureHandler === 'function') {
    onRefreshFailure = refreshFailureHandler;
  }
  if (typeof facilityGetter === 'function') {
    getFacilityCode = facilityGetter;
  }
  if (typeof sessionUseChecker === 'function') canUseSession = sessionUseChecker;
  if (typeof canRefreshSessionChecker === 'function') {
    canRefreshSession = canRefreshSessionChecker;
  }
  clientConfigured = true;
}

export function configureV2ApiClient(client) {
  pendingBoot?.cancel();
  pendingBoot = null;
  bindClient(client);
  publishScopeChange();
}

// This handoff is available only before the first client is configured. The
// facility is a routing hint. Nothing except own-session requests can dispatch.
export function beginV2BootRefresh(facility, hintCurrent) {
  if (clientConfigured || pendingBoot || isRefreshing || currentNetworkAuthorityScope() || currentNetworkPrincipal()) return false;
  const controller = new AbortController();
  let release;
  const mounted = new Promise(resolve => { release = resolve; });
  getFacilityCode = () => facility;
  canUseSession = () => false;
  const owner = observeReadOwner();
  const generation = clockGeneration();
  pendingBoot = {
    facility, mounted, release, signal: controller.signal,
    current: () => !controller.signal.aborted && generation === clockGeneration()
      && owner === observeReadOwner() && hintCurrent(),
    cancel() { controller.abort(); release(); },
  };
  // Observe even an immediate failure before React mounts. Never retain the
  // token envelope on a component or in a second credential cache.
  pendingBoot.done = performV2TokenRefresh({ notifyFailure: false, throwFailure: true })
    .then(() => false, error => error?.status === 401 || error?.code === 'auth_proof_invalid');
  return true;
}

export function adoptV2BootRefresh(client) {
  const boot = pendingBoot;
  if (!boot) return null;
  pendingBoot = null;
  // Keep the original anonymous transport and clock generation. A normal
  // configure call would invalidate the timing proof for this very response.
  bindClient(client);
  boot.release();
  return boot;
}

export function __resetV2ApiClientForTests() {
  pendingBoot?.cancel();
  pendingBoot = null;
  clientConfigured = false;
  resetNetworkAccessGuardForTests();
  resetWriteUncertaintyForTests();
  invalidateServerClockReads();
  setActiveTokenClock(null, null);
  canUseSession = () => true;
  getAccessToken = () => null;
  setAccessToken = () => {};
  onRefreshFailure = async () => {};
  getFacilityCode = () => null;
  canRefreshSession = () => true;
  isRefreshing = false;
  refreshPromise = null;
  scopeSubscribers.clear();
  observeReadOwner();
  conditionalReads.clear();
}

export function hasV2RefreshSessionHint() {
  return Boolean(readCookie('hms_v2_csrf'));
}

export function getV2ClientScopeForToken(token, facility) {
  return [
    `facility:${hashScopeValue(facility)}`,
    `token:${hashScopeValue(token)}`,
  ].join(':');
}

export function getV2ClientScopeKey() {
  return getV2ClientScopeForToken(getAccessToken(), getFacilityCode());
}

export async function performV2TokenRefresh({ notifyFailure = true, throwFailure = false } = {}) {
  if (!canRefreshSession()) {
    if (notifyFailure) {
      await onRefreshFailure();
    }
    return null;
  }

  if (isRefreshing && refreshPromise) {
    return refreshPromise;
  }

  isRefreshing = true;
  const boot = pendingBoot;
  const refreshAuthority = currentNetworkAuthorityScope();
  const refreshPrincipal = currentNetworkPrincipal();
  const refreshScope = getV2ClientScopeKey();
  refreshPromise = (async () => {
    try {
      const response = await rawV2Request({
        method: 'POST',
        path: '/api/v2/auth/refresh',
        skipAuthRefresh: true,
        includeCsrf: true,
        signal: boot?.signal,
      });
      if (boot) await boot.mounted;
      // A refresh started for an earlier account/profile must never overwrite
      // credentials selected while its response was in flight.
      if (currentNetworkAuthorityScope() !== refreshAuthority || getV2ClientScopeKey() !== refreshScope) return null;
      if (refreshPrincipal && Object.entries(refreshPrincipal).some(([field, value]) => value !== undefined && value !== null && response?.data?.user?.[field] !== value)) {
        if (notifyFailure) await onRefreshFailure();
        return null;
      }
      const { observeTokenResponse } = await import('@/features/auth/clock');
      if (boot && (!boot.current() || !canRefreshSession())) return null;
      if (currentNetworkAuthorityScope() !== refreshAuthority || getV2ClientScopeKey() !== refreshScope) return null;
      observeTokenResponse(response?.data);
      const accessToken = response?.data?.access_token;
      if (accessToken) {
        setAccessToken(accessToken, response.data);
      }
      return response?.data || null;
    } catch (error) {
      if (boot) await boot.mounted;
      if (notifyFailure && error?.status === 401 && currentNetworkAuthorityScope() === refreshAuthority && getV2ClientScopeKey() === refreshScope) {
        await onRefreshFailure();
      }
      if (throwFailure) throw error;
      return null;
    } finally {
      isRefreshing = false;
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function v2Request(requestConfig) {
  return rawV2Request(requestConfig, true);
}

// Opt-in observation only: after admission, immediately before fetch is invoked.
// No request body or authority is exposed; observer failure cannot alter I/O.
export async function v2RequestWithDispatchObserver(requestConfig, observeDispatch) {
  if (typeof observeDispatch !== 'function') throw new TypeError('A dispatch observer is required.');
  return rawV2Request(requestConfig, true, observeDispatch);
}

// Fetch failures and JSON parse errors can contain URLs or response fragments.
// Keep only cancellation semantics and the opaque handle for later review.
function unconfirmedWrite(attempt, error) {
  markWriteAttemptUncertain(attempt);
  const failure = error?.name === 'AbortError' ? error : apiErrorFromEnvelope(0, { error: {
    code: 'write_response_unconfirmed',
    message: 'The change may already be saved, but its response could not be confirmed. Review the affected workflow before making another change.',
  } });
  attachWriteResponseMetadata(failure, attempt);
  return failure;
}

async function rawV2Request(requestConfig, retryWithRefresh = true, observeDispatch = null, searchRetry = null) {
  const {
    method = 'GET',
    path,
    pathParams,
    query,
    body,
    signal,
    headers: requestHeaders,
    validateResponse,
    onReadDenied,
    skipAuthRefresh = false,
    includeCsrf = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS',
  } = requestConfig;

  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  // Older generated operations may still be bound. Never dispatch or replay
  // their writes, including after token refresh. Historical GETs stay protected.
  if (method !== 'GET' && /\/chronicle\/ward-rounds(?:\/|$)/.test(path)) {
    throw apiErrorFromEnvelope(409, { error: { code: 'ward_round_retired', message: 'Ward Round records are read-only.' } });
  }
  const assertSessionReady = () => { if (!canUseSession() && !isOwnSessionRequest(method, path)) throw apiErrorFromEnvelope(403, { error: { code: 'session_confirmation_pending', message: 'Current session access is being checked. Wait for confirmation before continuing.' } }); };
  assertSessionReady();
  const originAuthority = currentNetworkAuthorityScope();
  const originTransport = getV2ClientScopeKey();
  const originReadOwnerValue = currentNetworkReadOwnerValue();
  const originalSession = activeTokenClock(getAccessToken());
  const originalSessionCurrent = () => canUseSession() && (!originalSession || originalSession.sessionRemaining() > 0);
  const originalNetwork = currentConfirmedNetworkDecision(originTransport, originAuthority);
  const originalNetworkCurrent = () => !originalNetwork || networkClockCurrent(originalNetwork);
  const requestPrincipal = currentNetworkPrincipal();
  const speculative = isSpeculativeRead(signal);
  if (speculative && (method !== 'GET' || isOwnSessionRequest(method, path)
    || !requestPrincipal?.id || !originReadOwnerValue || !originAuthority || !originalNetwork || !getAccessToken())) {
    throw new DOMException('Intent requires an authorized read.', 'AbortError');
  }
  const originPrincipal = requestPrincipal ? { ...requestPrincipal } : null;
  assertNetworkRequestAllowed({ method, path, transportScope: originTransport });

  const resolvedPath = replacePathParams(path, pathParams);
  const url = appendV2QueryParams(buildV2ApiUrl(resolvedPath), query);
  let serializedBody = body === undefined || body instanceof FormData ? body : JSON.stringify(body);
  if (body instanceof FormData) { serializedBody = new FormData(); body.forEach((value, key) => serializedBody.append(key, value)); }
  const bodySnapshot = typeof serializedBody === 'string' ? JSON.parse(serializedBody) : serializedBody;
  const querySnapshot = {};
  new URL(url, globalThis.location?.href || 'http://localhost').searchParams.forEach((value, key) => { querySnapshot[key] = key in querySnapshot ? [...(Array.isArray(querySnapshot[key]) ? querySnapshot[key] : [querySnapshot[key]]), value] : value; });
  const pathSnapshot = pathParams ? Object.fromEntries(Object.entries(pathParams).map(([key, value]) => [key, String(value)])) : undefined;
  const headerSnapshot = { ...requestHeaders };
  const retryConfig = { ...requestConfig, body: bodySnapshot, query: querySnapshot, pathParams: pathSnapshot, headers: headerSnapshot };
  // The owner may change while Web Crypto computes the key. Check the raw
  // owner before dispatch, after the response, and after recovery bookkeeping.
  let conditional = null;
  if (method === 'GET' && body === undefined && !includeCsrf && !Object.keys(headerSnapshot).length
    && supportsRevalidation(resolvedPath) && getAccessToken() && originPrincipal?.id
    && originReadOwnerValue !== null && originAuthority && originalNetwork) {
    const owner = observeReadOwner();
    conditional = await conditionalReads.prepare(url);
    if (signal?.aborted || owner !== observeReadOwner() || (conditional && !conditional.current())
      || !originalSessionCurrent() || !originalNetworkCurrent() || !currentConfirmedNetworkDecision(originTransport, originAuthority)) {
      throw new DOMException('The response context changed.', 'AbortError');
    }
  }
  // A lost file response grants no data and creates no workflow mutation.
  // The POST still uses the same writable-network, CSRF, and server proof checks.
  const tracked = isNetworkWorkflowWrite(method, path)
    && !(method === 'POST' && resolvedPath.startsWith('/api/v2/admin/audit-exports/')
      && (await import('./auditExportWriteScope')).isAuditExportDownload(method, resolvedPath));
  // Classification and hashing can span an account switch and return.
  const writeOwner = tracked ? observeReadOwner() : null;
  const attempt = tracked && originPrincipal?.id ? await beginWriteAttempt({ method, path, resolvedPath, pathParams: pathSnapshot, query: querySnapshot, body: bodySnapshot, unsupportedBody: body instanceof FormData }, { principal: originPrincipal, authority: originAuthority, transport: originTransport }) : null;
  // A hover never counts as the user's review of an uncertain write. Denials
  // still invalidate any prior evidence, even on a speculative transport.
  const readEvidence = searchRetry?.readEvidence ?? (!tracked && !speculative && originPrincipal?.id ? captureWriteRecoveryRead() : []);
  // This exact POST is a read in both network guards and Rust's deadline
  // middleware. Its sole UI query disables retries and aborts superseded terms.
  const search = method === 'POST' && path === '/api/v2/search/omni'
    && !tracked && !speculative && !observeDispatch && !onReadDenied && !validateResponse
    && !requestHeaders && !pathParams && !query && !skipAuthRefresh && includeCsrf
    && signal && typeof bodySnapshot?.q === 'string' && bodySnapshot.q.trim().length >= 2
    && originalNetwork && originalSession
    && originReadOwnerValue !== null && originAuthority && originPrincipal?.id;
  if (searchRetry && (!search || !searchRetry.current())) throw new DOMException('Search cancelled.', 'AbortError');
  const headers = { ...headerSnapshot };
  let dispatchId;
  try {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if ((tracked && writeOwner !== observeReadOwner()) || currentNetworkAuthorityScope() !== originAuthority
      || getV2ClientScopeKey() !== originTransport) throw apiErrorFromEnvelope(403, { error: { code: 'request_scope_changed', message: 'The request context changed. Review this workflow before submitting it again.' } });
    assertNetworkRequestAllowed({ method, path, transportScope: originTransport });
    assertSessionReady();
    // Bind any pre-handler rejection to this dispatch, including an explicit
    // retry of an earlier command. A caller-provided ID cannot prove freshness.
    if ((attempt || search) && typeof globalThis.crypto?.randomUUID === 'function' && !Object.keys(headers).some(name => name.toLowerCase() === 'x-request-id')) {
      dispatchId = crypto.randomUUID();
      headers['X-Request-ID'] = dispatchId;
    }
  } catch (error) { rejectWriteAttempt(attempt); throw error; }
  if (conditional?.tag) headers['If-None-Match'] = conditional.tag;

  if (body !== undefined && !(body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const token = getAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const publicAuth = path === '/api/v2/auth/refresh' || path.startsWith('/api/v2/auth/password-reset/');
  const facilityCode = publicAuth ? null : getFacilityCode();
  if (facilityCode && !headers['X-Facility-Code']) {
    headers['X-Facility-Code'] = facilityCode;
  }

  const deviceLabel = getClientDeviceLabel();
  if (deviceLabel && !headers['X-Device-Label']) {
    headers['X-Device-Label'] = deviceLabel;
  }

  if (includeCsrf) {
    const csrfToken = readCookie('hms_v2_csrf');
    if (csrfToken) {
      headers['X-HMS-CSRF'] = csrfToken;
    }
  }

  // Link quality can change while Web Crypto prepares the conditional read.
  if (speculative && getNetworkProfile() !== 'fast') throw new DOMException('Prefetch deferred.', 'AbortError');
  let response;
  try { assertSessionReady(); assertWriteAttemptDispatchAllowed(attempt); } catch (error) { rejectWriteAttempt(attempt); throw error; }
  const clockStarted = clockNow(); const clockEpoch = clockGeneration(); const admittedReadOwner = observeReadOwner();
  const searchGeneration = search && conditionalReads.generation();
  try {
    if (observeDispatch) { try { observeDispatch(); } catch { /* Observation cannot change established transport behavior. */ } }
    response = await fetch(url, {
      method,
      headers,
      credentials: 'include',
      // A browser can otherwise resend the body on 307/308 before we
      // receive a response or verify any renewed authority.
      ...(tracked || searchRetry ? { redirect: 'error' } : {}),
      ...(method === 'GET' ? { cache: 'no-store' } : {}),
      signal,
      body: serializedBody,
    });
  } catch (error) {
    if (attempt) throw unconfirmedWrite(attempt, error);
    throw error?.name === 'AbortError' ? error : apiErrorFromEnvelope(0, { message: error?.message || 'Network error' });
  }

  // Use only the dispatch-to-headers duration, before body parsing, retry or
  // recovery work. A failed observation must never affect a clinical request.
  if (!signal?.aborted) {
    try { recordNetworkLatency(clockNow() - clockStarted); } catch { /* Optional timing. */ }
  }

  const sameReadOwner = () => !signal?.aborted && Boolean(originAuthority && originPrincipal?.id) && originReadOwnerValue !== null
    && currentNetworkReadOwnerValue() === originReadOwnerValue
    && currentNetworkAuthorityScope() === originAuthority && getV2ClientScopeKey() === originTransport
    && ['id', 'facility_id', 'active_profile', 'session_version', 'permission_version'].every((key) => currentNetworkPrincipal()?.[key] === originPrincipal[key]);
  const forbidden = response.status === 403;
  const chronicleStartupDenied = forbidden && method === 'GET' && CHRONICLE_STARTUP.test(resolvedPath);
  if ((forbidden || response.status === 401) && admittedReadOwner === observeReadOwner()) conditionalReads.clear();
  const currentRequestScope = () => !signal?.aborted && currentNetworkAuthorityScope() === originAuthority && getV2ClientScopeKey() === originTransport;
  const deniedCurrentRead = forbidden && !tracked && admittedReadOwner === observeReadOwner() && sameReadOwner();
  const admittedReadDenial = deniedCurrentRead && (method === 'GET' || isLaboratoryPanelMembershipPreview(method, resolvedPath));
  // Invoice search may silence its optional observer, but it gets no GET
  // denial witness and still invalidates network evidence like every other POST.
  const notifyReadDenial = deniedCurrentRead && (method === 'GET'
    || (method === 'POST' && resolvedPath === '/api/v2/billing/invoices/search'));
  const invalidateReadClock = forbidden && !chronicleStartupDenied && currentRequestScope();
  // Invalidation can tear down the query observer before its error reaches
  // React. Revoke only this still-current request's local state first. No
  // request, response or authority is exposed to the caller.
  if (notifyReadDenial && typeof onReadDenied === 'function') {
    try { onReadDenied(); } catch { /* Local cleanup cannot interrupt denial handling. */ }
  }
  if (invalidateReadClock) invalidateServerClockReads(true);
  // Capture the actual committed owner after the existing invalidation; no
  // observation-clock budget is extended and no epoch arithmetic predicts it.
  const deniedReadOwner = admittedReadDenial ? observeReadOwner() : null;
  const currentReadDenial = () => deniedReadOwner !== null && deniedReadOwner === observeReadOwner() && sameReadOwner();
  // Authorization denial invalidates earlier review even if its body is malformed.
  if (forbidden && !signal?.aborted) { try { await recordWriteRecoveryRead({ method, resolvedPath }, null, { denied: true, readEvidence, isCurrentScope: currentRequestScope }); } catch { /* A denial must not depend on recovery bookkeeping. */ } }
  const currentRead = () => currentRequestScope() && originalSessionCurrent() && originalNetworkCurrent()
    && (!searchRetry || searchRetry.current())
    && Boolean(currentConfirmedNetworkDecision(originTransport, originAuthority))
    && (!conditional || (admittedReadOwner === observeReadOwner() && conditional.current() && sameReadOwner()));
  const revalidated = method === 'GET' && response.status === 304;
  const refusedAt = search && response.status === 503 && { monotonic: clockNow(), wall: Date.now() };
  let data;
  let rejectedBeforeHandler = false;
  try {
    if (revalidated && (!conditional || !currentRead())) throw new DOMException('The response context changed.', 'AbortError');
    if (dispatchId && (response.status === 503 || (attempt && response.status === 401))
      && response.headers.get('content-type') === 'application/json') {
      const text = await response.text();
      data = JSON.parse(text);
      const { isPreHandlerRejection } = await import('./writeReplayPolicy');
      rejectedBeforeHandler = !signal?.aborted && isPreHandlerRejection(response, url, dispatchId, text);
    } else {
      data = revalidated ? conditional.reuse(response) : await parseResponseBody(response);
    }
  } catch (error) {
    if (forbidden) data = { error: { code: 'request_denied', message: 'This request is not permitted in the current access context.' } };
    else throw attempt ? unconfirmedWrite(attempt, error) : error;
  }
  if (search && signal.aborted) throw new DOMException('Search cancelled.', 'AbortError');
  if (refusedAt && retryWithRefresh && rejectedBeforeHandler && data.error.code === 'admission_rejected') {
    // Keep the original owner, proof lifetime and review order through the
    // wait and the entire response. A replacement proof cannot renew this read.
    const current = () => admittedReadOwner === observeReadOwner() && sameReadOwner() && currentRead()
      && clockEpoch === clockGeneration() && searchGeneration === conditionalReads.generation()
      && activeTokenClock(token) === originalSession
      && currentConfirmedNetworkDecision(originTransport, originAuthority) === originalNetwork
      && (headers['X-HMS-CSRF'] ?? null) === readCookie('hms_v2_csrf') && buildV2ApiUrl(path) === url;
    const { reserveOmniSearchRetry } = await import('./omniSearchAdmission');
    const release = await reserveOmniSearchRetry(signal, current, refusedAt);
    if (release) {
      // Share the one extra dispatch with 401 recovery. Rebuild only from
      // captured values, re-running admission, auth, CSRF and network checks.
      try { return await rawV2Request({ method, path, signal, body: bodySnapshot }, false, null, { current, readEvidence }); }
      finally { release(); }
    }
  }
  // Chronicle's typed patient denial still conceals the record and revokes
  // recovery evidence. The current network proof lets the patient access screen
  // offer its independently authorized emergency-access review.
  if (chronicleStartupDenied && data?.error?.code !== 'patient_access_denied'
    && currentRequestScope() && admittedReadOwner === observeReadOwner()) invalidateServerClockReads(true);
  if (response.ok || revalidated) {
    if (conditional && !currentRead()) throw new DOMException('The response context changed.', 'AbortError');
    if (attempt && (!data || typeof data !== 'object' || !('data' in data) || 'error' in data)) {
      throw unconfirmedWrite(attempt);
    }
    // Opt-in pure projection validation precedes both write confirmation and
    // recovery-read bookkeeping. Never acknowledge an unvalidated HTTP200.
    if (validateResponse !== undefined) {
      try {
        if (typeof validateResponse !== 'function') throw new TypeError();
        // Keep adapter-owned mutations out of both the server representation
        // stored under its validator and the resulting recovery evidence.
        const validation = validateResponse(conditional ? structuredClone(data) : data);
        if (validation && typeof validation.then === 'function') throw new TypeError();
      } catch {
        if (tracked) throw unconfirmedWrite(attempt);
        throw apiErrorFromEnvelope(0, { error: { code: 'laboratory_observation_unavailable',
          message: 'The recorded laboratory definition could not be confirmed. Refresh this view before continuing.' } });
      }
    }
    // Pin the validated representation before any asynchronous recovery
    // work. currentRead follows that revision through every review lease.
    if (conditional) {
      if (!currentRead()) throw new DOMException('The response context changed.', 'AbortError');
      conditional.accept(response, data);
    }
    confirmWriteAttempt(attempt, data);
    if (!tracked && !speculative) { try { await recordWriteRecoveryRead({ method, resolvedPath, pathParams: pathSnapshot, query: querySnapshot, body: bodySnapshot }, data, { principal: originPrincipal, readEvidence, isCurrentScope: currentRead }); } catch { /* Recovery storage failures must not prevent authorized reads. */ } }
    if ((!tracked && signal?.aborted) || (searchRetry && !currentRead())) throw new DOMException('Aborted', 'AbortError');
    if (speculative) {
      if (!currentRead() || !sameReadOwner() || admittedReadOwner !== observeReadOwner()) throw new DOMException('The response context changed.', 'AbortError');
      return data;
    }
    if (conditional) {
      if (!currentRead()) throw new DOMException('The response context changed.', 'AbortError');
      // Bind the actual GET transport time only. A cached envelope never
      // refreshes the auth or network clock budget.
      recordServerClockResponse(data, { started: clockStarted, generation: clockEpoch, signal, method,
        path: CHRONICLE_STARTUP.test(resolvedPath) ? '/api/v2/patients/{id}/chronicle' : resolvedPath, current: currentRead });
    } else if (resolvedPath.startsWith('/api/v2/auth/') || resolvedPath === '/api/v2/admin/network-policy') recordServerClockResponse(data, { started: clockStarted, generation: clockEpoch, signal, token, method, path: resolvedPath, current: () => currentNetworkAuthorityScope() === originAuthority && getV2ClientScopeKey() === originTransport });
    return data;
  }

  // A proxy challenge or contradictory reply is not proof that the workflow
  // rejected this write. Do not clear the marker or enter the refresh retry.
  if (attempt && response.status === 401 && !rejectedBeforeHandler) throw unconfirmedWrite(attempt);
  if ((response.status >= 500 && !rejectedBeforeHandler) || String(data?.error?.code || '').endsWith('_unconfirmed')) markWriteAttemptUncertain(attempt);
  else rejectWriteAttempt(attempt);

  if (
    response.status === 401
    && retryWithRefresh
    && !skipAuthRefresh && !speculative
    && resolvedPath !== '/api/v2/auth/logout'
  ) {
    const assertOrigin = () => { if (currentNetworkAuthorityScope() !== originAuthority) throw apiErrorFromEnvelope(403, { error: { code: 'request_scope_changed', message: 'The signed-in account or access scope changed. Review this workflow before submitting it again.' } }); };
    assertOrigin();
    // Another same-scope request may already have rotated an expired token.
    // Reuse that proof only when the original authority is still bound.
    if (getV2ClientScopeKey() !== originTransport) {
      if (!originAuthority) throw apiErrorFromEnvelope(403, { error: { code: 'request_scope_changed', message: 'The request context changed. Review this workflow before submitting it again.' } });
      await waitForNetworkRequestAccess({ method, path, transportScope: getV2ClientScopeKey(), authorityScope: originAuthority, signal });
      assertOrigin();
      return rawV2Request(retryConfig, false, observeDispatch);
    }
    const refreshed = await performV2TokenRefresh();
    assertOrigin();
    if (refreshed?.access_token) {
      await waitForNetworkRequestAccess({ method, path, transportScope: getV2ClientScopeKey(), authorityScope: originAuthority, signal });
      assertOrigin();
      return rawV2Request(retryConfig, false, observeDispatch);
    }
  }

  // A late response from another account or authority cannot prompt the current
  // user. The UI receives only its existing opaque authorization-scope hash.
  if (!speculative && response.status === 403 && FACTOR_REQUIRED_CODES.has(data?.error?.code)
    && !signal?.aborted && originPrincipal?.id && originAuthority
    && currentNetworkAuthorityScope() === originAuthority && getV2ClientScopeKey() === originTransport
    && ['id', 'facility_id', 'active_profile'].every((key) => currentNetworkPrincipal()?.[key] === originPrincipal[key])) {
    publishFactorRequirement(hashQueryValue(JSON.stringify([originTransport, originAuthority])));
  }
  const failure = apiErrorFromEnvelope(response.status, data); attachWriteResponseMetadata(failure, attempt);
  if (admittedReadDenial && currentReadDenial()) attachReadDenial(failure, currentReadDenial);
  if (response.status === 404 && method === 'GET' && readEvidence.length
    && resolvedPath.startsWith('/api/v2/admin/audit-exports/') && sameReadOwner()
    && (await import('./auditExportWriteScope')).isAuditExportUnavailableReceipt(method, resolvedPath, response.status, data?.error)) {
    try {
      await recordWriteRecoveryRead({ method, resolvedPath, pathParams: pathSnapshot, query: querySnapshot }, failure, {
        principal: originPrincipal, readEvidence, auditExportUnavailable: true,
        isCurrentScope: () => sameReadOwner() && admittedReadOwner === observeReadOwner()
          && originalSessionCurrent() && originalNetworkCurrent() && Boolean(currentConfirmedNetworkDecision(originTransport, originAuthority)),
      });
    } catch { /* A failed receipt read stays unavailable if review storage is unavailable. */ }
  }
  throw failure;
}

async function parseResponseBody(response) {
  if (response.status === 204) {
    return null;
  }
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json();
  }
  return response.text();
}

function replacePathParams(path, pathParams = {}) {
  return String(path || '').replace(/\{([^}]+)\}/g, (_, name) => {
    const value = pathParams?.[name];
    if (value === undefined || value === null || value === '') {
      throw new Error(`Missing V2 API path parameter: ${name}`);
    }
    return encodeURIComponent(String(value));
  });
}

function readCookie(name) {
  const cookieString = globalThis?.document?.cookie || '';
  return cookieString.split(';').find((cookie) => {
    const [cookieName] = cookie.trim().split('=');
    return cookieName === name;
  })?.trim().split('=').slice(1).join('=') || null;
}
