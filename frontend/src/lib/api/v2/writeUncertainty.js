import { apiErrorFromEnvelope } from './errors';

export const WRITE_UNCERTAINTY_KEY = 'hms.v2.write-review.v1';
const MAX_ENTRIES = 24; const MAX_BYTES = 24000; const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{64}$/; const receiptKey = Symbol('write-review');
const ROOTS = new Set(['admin', 'auth', 'billing', 'clinical', 'encounters', 'inventory', 'laboratory', 'nhis', 'nursing', 'patients', 'pharmacy', 'scheduling', 'visits', 'wards', 'appointments']);
const FAMILY_ALIASES = { 'nursing/prn-dose-requests': 'nursing/medication-administrations', 'nursing/prn-orders': 'nursing/medication-administrations', 'nhis/batches': 'nhis/claims', 'nhis/exports': 'nhis/claims', 'inventory/catalog-edits': 'inventory/items', 'inventory/category-administration': 'inventory/categories', 'inventory/supplier-administration': 'inventory/suppliers' };
let store; let fault = false; let currentScope = null; let currentContext = null; let activation = 0; let serial = Promise.resolve();
const active = new Map(); const subscribers = new Set();
let snapshot = { entries: [], unavailable: false };
let nonAuditSnapshot = snapshot;
const auditOnly = entry => entry.audit_export_only === true && entry.operation === 'POST /api/v2/admin/:workflow';
const readDispatch = new WeakMap(), readReviews = new WeakMap(), readResponses = new WeakMap(), exactReadResponses = new WeakMap(); let readOrder = 0; let lastReadDenial = 0;
const error = (code = 'write_review_required', message = 'A previous change needs review before a new change can be submitted. Open and refresh the affected workflow, review its saved records, then acknowledge the recovery notice.') => apiErrorFromEnvelope(409, { error: { code, message } });
function publish() {
  const entries = [], nonAuditEntries = [];
  for (const entry of store?.entries || []) {
    if (entry.scope !== currentScope) continue;
    const attempts = active.get(entry.id);
    if (attempts && entry.state !== 'uncertain' && !attempts.some(handle =>
      handle.authority !== currentContext?.authority || handle.transport !== currentContext?.transport)) continue;
    const visible = { id: entry.id, operation: entry.operation, created_at: entry.created_at, reviewed: Boolean(entry.reviewed_at) };
    entries.push(visible);
    if (!auditOnly(entry)) nonAuditEntries.push(visible);
  }
  snapshot = { entries, unavailable: fault };
  nonAuditSnapshot = nonAuditEntries.length === entries.length ? snapshot : { entries: nonAuditEntries, unavailable: fault };
  subscribers.forEach(notify => notify());
}
export const subscribeWriteUncertainty = (notify) => { subscribers.add(notify); return () => subscribers.delete(notify); };
export const getWriteUncertaintySnapshot = () => snapshot;
// An uncertain audit export only gates its own family. The shared recovery
// notice still shows it, while unrelated workflows retain every other barrier.
export const getNonAuditWriteUncertaintySnapshot = () => nonAuditSnapshot;
function persist() {
  try { const value = JSON.stringify(store); if (value.length > MAX_BYTES || store.entries.length > MAX_ENTRIES) throw error(); sessionStorage.setItem(WRITE_UNCERTAINTY_KEY, value); }
  catch { fault = true; publish(); throw error('write_review_storage_unavailable'); }
  publish();
}
function load() {
  if (fault) throw error('write_review_storage_unavailable');
  if (store) return store;
  try {
    const raw = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
    if (raw) {
      if (raw.length > MAX_BYTES) throw error();
      const candidate = JSON.parse(raw);
      if (candidate?.version !== 1 || !UUID.test(candidate.salt) || !Array.isArray(candidate.entries) || candidate.entries.length > MAX_ENTRIES
        || candidate.entries.some((entry) => !UUID.test(entry.id) || !UUID.test(entry.uncertainty_id) || !HEX.test(entry.scope) || !HEX.test(entry.fingerprint) || (entry.receipt_fingerprint != null && !HEX.test(entry.receipt_fingerprint)) || !HEX.test(entry.family) || !(entry.primary_reference == null || HEX.test(entry.primary_reference)) || !Array.isArray(entry.references) || entry.references.length > 100 || entry.references.some((hash) => !HEX.test(hash)) || !/^(POST|PUT|PATCH|DELETE) \/api\/v2\/(admin|auth|billing|clinical|encounters|inventory|laboratory|nhis|nursing|patients|pharmacy|scheduling|visits|wards|appointments|workflow)\/:workflow$/.test(entry.operation) || !['pending', 'uncertain'].includes(entry.state) || !Number.isFinite(entry.created_at) || !Number.isFinite(entry.uncertain_at) || !(entry.uuid === null || UUID.test(entry.uuid)) || !(entry.reviewed_at === null || Number.isFinite(entry.reviewed_at)))) throw error();
      // A response reviewed in an earlier page lifetime is not a fresh review.
      store = { ...candidate, entries: candidate.entries.map((entry) => ({ ...entry, reviewed_at: null })) };
    } else { store = { version: 1, salt: crypto.randomUUID(), entries: [] }; persist(); }
    return store;
  } catch { fault = true; publish(); throw error('write_review_storage_unavailable'); }
}
async function digest(value) {
  if (!crypto.subtle) { fault = true; publish(); throw error('write_review_storage_unavailable'); }
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${load().salt}:${value}`)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const principalScope = (principal) => [principal?.id, principal?.facility_id || principal?.facility_code, principal?.active_profile];
async function scopeFor(principal) { const identity = principalScope(principal); if (identity.some((value) => typeof value !== 'string' || !value)) throw error('write_review_scope_unconfirmed'); return digest(JSON.stringify(identity)); }
export function activateWriteUncertainty(principal, context = null) {
  const request = ++activation; currentScope = null; currentContext = context; publish();
  if (!principal?.id) return;
  scopeFor(principal).then((scope) => { if (activation === request) { currentScope = scope; for (const entry of store.entries) if (entry.scope === scope) entry.reviewed_at = null; publish(); } }).catch(() => {});
}


const references = async (...values) => (await import('./writeReplayPolicy')).referenceHashes(digest, ...values);
async function admissionScope(request) {
  try { return await (await import('./writeScopeRouter')).classifyWriteScope(request); }
  catch { throw error('write_review_check_unavailable', 'The workflow safety check could not load. No change was submitted. Reload and try again.'); }
}
function primaryReference(request) { for (const key of ['admission_case_id', 'patient_id']) for (const source of [request.body, request.query, request.pathParams]) if (UUID.test(source?.[key])) return source[key]; if (UUID.test(request.pathParams?.id)) return request.pathParams.id; return UUID.test(request.body?.item_id) ? request.body.item_id : null; }

function family(path) { const parts = String(path).split('?')[0].split('/').filter(Boolean); if (parts[0] !== 'api') parts.unshift('api', 'v2'); const alias = FAMILY_ALIASES[parts.slice(2, 4).join('/')]; return alias ? `api/v2/${alias}` : parts.slice(0, 4).map((part) => UUID.test(part) ? part.toLowerCase() : part).join('/'); }

const affectsAttempt = (entry, candidate) => !entry.audit_export_only || entry.family === candidate.family;
const queue = (work) => { const next = serial.then(work, work); serial = next.catch(() => {}); return next; };
export async function beginWriteAttempt(request, context) {
  // Only the mounted Rust authority boundary enables this transport layer.
  if (!context.principal?.id) return null;
  return queue(async () => {
    const scope = await scopeFor(context.principal); const method = request.method.toUpperCase();
    const [admission, replayPolicy] = await Promise.all([admissionScope(request), import('./writeReplayPolicy')]);
    const { route, replayable, input } = replayPolicy.prepareWriteIntent(request, method);
    const primary = admission?.primary || primaryReference(request);
    const replayRequestId = admission?.replayRequestId ?? request.body?.client_request_id;
    const uuid = replayable && (replayPolicy.supportsCommandReplay(method, route) || admission?.retryTemplate === `${method} ${route}`) && UUID.test(replayRequestId ?? '') ? replayRequestId : null;
    const receiptIntent = uuid ? admission?.intentFingerprint : admission?.unkeyedReviewFingerprint;
    const [fingerprint, referenceHashes, familyHash, primaryHash, receiptFingerprint] = await Promise.all([digest(input), references(request.body, request.pathParams, request.query), digest(`family:${admission?.family || family(request.resolvedPath)}`), primary ? digest(`reference:${primary.toLowerCase()}`) : null, receiptIntent?.(request, digest) ?? null]);
    const unresolved = load().entries.filter((entry) => entry.scope === scope && affectsAttempt(entry, { family: familyHash }) && (entry.state === 'uncertain' || !active.has(entry.id) || active.get(entry.id).some((live) => live.authority !== context.authority || live.transport !== context.transport)));
    const exact = unresolved.find((entry) => uuid && entry.uuid === uuid && entry.fingerprint === fingerprint);
    if (unresolved.length && (!exact || unresolved.some((entry) => entry.id !== exact.id))) throw error();
    if (exact && active.has(exact.id)) throw error();
    if (!exact && load().entries.length >= MAX_ENTRIES) throw error('write_review_storage_full');
    const root = String(request.path).split('/').filter(Boolean)[2];
    const entry = exact || { id: crypto.randomUUID(), uncertainty_id: crypto.randomUUID(), scope, operation: `${method} /api/v2/${ROOTS.has(root) ? root : 'workflow'}/:workflow`, uuid, fingerprint, ...(receiptFingerprint ? { receipt_fingerprint: receiptFingerprint } : {}), ...(admission?.auditExportOnly ? { audit_export_only: true } : {}), family: familyHash, primary_reference: primaryHash, references: referenceHashes, created_at: Date.now(), uncertain_at: Date.now(), reviewed_at: null, state: 'pending' };
    const handle = { entry: { ...entry }, previous: Boolean(exact), authority: context.authority, transport: context.transport };
    if (!exact) { if (JSON.stringify({ ...store, entries: [...store.entries, entry] }).length > MAX_BYTES) throw error('write_review_storage_full'); store.entries.push(entry); }
    active.set(entry.id, [...(active.get(entry.id) || []), handle]); persist(); return handle;
  });
}
export function assertWriteAttemptDispatchAllowed(handle) {
  if (!handle) return;
  if (load().entries.some((entry) => entry.id !== handle.entry.id && entry.scope === handle.entry.scope && affectsAttempt(entry, handle.entry) && (entry.state === 'uncertain' || !active.has(entry.id) || active.get(entry.id).some((live) => live.authority !== handle.authority || live.transport !== handle.transport)))) throw error();
}
function finish(handle) { if (!handle) return; const remaining = (active.get(handle.entry.id) || []).filter((item) => item !== handle); if (remaining.length) active.set(handle.entry.id, remaining); else active.delete(handle.entry.id); }
function remove(handle) { if (!handle) return; load(); store.entries = store.entries.filter((entry) => entry.id !== handle.entry.id || entry.fingerprint !== handle.entry.fingerprint); persist(); }
function attach(response, handle) { if (!response || typeof response !== 'object' || !handle) return; for (const value of [response, response.data]) if (value && typeof value === 'object' && Object.isExtensible(value)) Object.defineProperty(value, receiptKey, { value: handle, configurable: true }); }
export const attachWriteResponseMetadata = attach;
// Preserve only the opaque attempt handle when a typed adapter wraps an error.
// A validated immutable receipt can then acknowledge that exact original write.
export function copyWriteResponseMetadata(target, source) { attach(target, source?.[receiptKey]); return target; }
export function confirmWriteAttempt(handle, response) { if (!handle) return; finish(handle); attach(response, handle); remove(handle); }
export function rejectWriteAttempt(handle) { if (!handle) return; finish(handle); if (!handle.previous) remove(handle); else publish(); }
export function markWriteAttemptUncertain(handle) {
  if (!handle) return; finish(handle); load(); const old = store.entries.find((entry) => entry.id === handle.entry.id);
  const entry = { ...(old || handle.entry), uncertainty_id: crypto.randomUUID(), state: 'uncertain', uncertain_at: Date.now(), reviewed_at: null };
  if (old) Object.assign(old, entry); else { if (store.entries.length >= MAX_ENTRIES) { fault = true; publish(); throw error('write_review_storage_full'); } store.entries.push(entry); }
  persist();
}
export function markWriteResponseUncertain(response) { markWriteAttemptUncertain(response?.[receiptKey]); }
export function acknowledgeWriteResponse(response) {
  const handle = response?.[receiptKey]; if (!handle) return;
  const entry = load().entries.find(value => value.id === handle.entry.id);
  // A retained error is not fresh receipt evidence. Reconciliation must still
  // own the actual read lease and exact uncertainty identity at acknowledgment.
  if (entry && !readReviews.get(entry)?.()) throw error();
  remove(handle);
}
export function captureWriteRecoveryRead() { try { const evidence = load().entries.filter((entry) => !active.has(entry.id)).map(({ id, uncertainty_id }) => ({ id, uncertainty_id })); const order = ++readOrder, epoch = activation, scope = currentScope; readDispatch.set(evidence, () => order > lastReadDenial && epoch === activation && scope === currentScope); return evidence; } catch { return []; } }
// Only an actual transport response can carry a receipt-display lease. This
// does not grant saved-record review or acknowledge an unknown command.
export function assertWriteRecoveryReadCurrent(response) {
  load();
  if (!readResponses.get(response)?.()) throw error();
}
export function assertExactWriteRecoveryReviewCurrent(response, entryId) {
  assertWriteRecoveryReadCurrent(response);
  if (!exactReadResponses.get(response)?.get(entryId)?.()) throw error();
}
export function invalidateWriteRecoveryReads() {
  lastReadDenial = ++readOrder;
  // A newer denial invalidates published review as well as pending dispatches.
  // Keep every opaque unknown-write marker until a fresh authorized review.
  let changed = false;
  for (const entry of load().entries) {
    if (entry.scope === currentScope && entry.reviewed_at !== null) {
      entry.reviewed_at = null; changed = true;
    }
  }
  if (changed) persist();
}
export async function recordWriteRecoveryRead(request, response, context) {
  if (context.isCurrentScope?.() === false) return;
  if (context.denied) {
    invalidateWriteRecoveryReads();
  } else if (response && typeof response === 'object') {
    const lease = readDispatch.get(context.readEvidence);
    readResponses.set(response, () => context.isCurrentScope?.() !== false && lease?.() === true
      && context.readEvidence.every(proof => load().entries.some(entry => entry.id === proof.id && entry.uncertainty_id === proof.uncertainty_id && !active.has(entry.id))));
  }
  if ((!context.denied && !context.readEvidence?.length) || !load().entries.length) return;
  return (await import('./writeRecoveryRead')).recordRecoveryRead(request, response, context, {
    admissionScope, load, scopeFor, digest, references, family, active, persist,
    current: () => ({ scope: currentScope, context: currentContext }),
    readLease: evidence => readDispatch.get(evidence),
    review: (entry, proof) => {
      readReviews.set(entry, proof);
      if (!exactReadResponses.has(response)) exactReadResponses.set(response, new Map());
      exactReadResponses.get(response).set(entry.id, proof);
    },
  });
}
export async function acknowledgeWriteReview(id, principal) {
  return queue(async () => { const scope = await scopeFor(principal); const entry = load().entries.find((item) => item.id === id && item.scope === scope); if (scope !== currentScope || !entry?.reviewed_at || active.has(id) || !readReviews.get(entry)?.()) throw error(); store.entries = store.entries.filter((item) => item !== entry); persist(); });
}
// Every authority/transport activation invalidates earlier dispatch leases, even
// when it later returns to the same values. No clinical body is retained here.
function manualStore() {
  return { current: () => ({ scope: currentScope, context: currentContext, activation }), digest, load, queue, active: id => active.has(id),
    remove: (id, uncertaintyId) => { store.entries = load().entries.filter(entry => entry.id !== id || entry.uncertainty_id !== uncertaintyId); persist(); } };
}

export async function billingCatalogMetadataRecoveryCandidate() {
  return (await import('./billingCatalogMetadataWriteScope')).findBillingCatalogChangeRecovery(manualStore());
}

export async function insuranceChangeRecoveryCandidate() {
  return (await import('./insuranceWriteScope')).insuranceRecoveryCandidate(manualStore());
}
export async function servicePriceVersionRecoveryCandidate(serviceId) {
  return (await import('./priceVersionWriteScope')).findPriceVersionRecovery(manualStore(), serviceId);
}
export async function configuredChartPublicationRecoveryCandidate() {
  const store = manualStore();
  const origin = store.current();
  return (await import('./configuredChartPublicationWriteScope')).chartPublicationRecoveryCandidate(store, origin);
}
export async function configuredChartCommandRecoveryCandidate(patientId) {
  const store = manualStore();
  const origin = store.current();
  return (await import('./configuredChartCommandWriteScope')).chartCommandRecoveryCandidate(patientId, store, origin);
}
export async function cashSessionReviewRecoveryCandidate(sessionId) {
  return (await import('./cashSessionReviewWriteScope')).cashSessionReviewRecoveryCandidate(manualStore(), sessionId);
}
export async function auditExportRecoveryCandidate() {
  return (await import('./auditExportWriteScope')).auditExportRecoveryCandidate(manualStore());
}
export async function cashMovementRecoveryCandidate(sessionId) {
  return (await import('./cashMovementWriteScope')).cashMovementRecoveryCandidate(manualStore(), sessionId);
}
export async function paymentRecordRecoveryCandidate(invoiceId) {
  const store = manualStore();
  const origin = store.current();
  return (await import('./paymentRecordWriteScope')).paymentRecordRecoveryCandidate(store, origin, invoiceId);
}
// Deliberately narrow manual recovery; its lazy protocol accepts only actual
// transport-stamped current referral reads and an explicit separate gesture.
export async function referralResponseManualReview(action, input, protocol = 'response') {
  return (await import('./referralWriteScopes')).referralManualProtocol(action, input, manualStore(), protocol);
}
export async function referralScheduleCommandRecoveryCandidate(target) {
  const store = manualStore(), origin = store.current();
  return (await import('./referralScheduleWriteScopes')).referralScheduleRecoveryCandidate(target, store, origin);
}

export async function consentCommandRecoveryCandidate(patient) {
  const store = manualStore(); const origin = store.current();
  return (await import('./patientConsentWriteScope')).patientConsentRecoveryCandidate(patient, store, origin);
}
export async function triageHandoffCommandRecoveryCandidate(triageId) {
  const store = manualStore(), origin = store.current();
  return (await import('./triageHandoffWriteScope')).triageHandoffRecoveryCandidate(triageId, store, origin);
}
export async function admissionMoveManualReview(action, input) {
  return (await import('./moveWriteScopes')).moveManualProtocol(action, input, manualStore());
}
export async function wardPrimaryTeamAllocationRecoveryCandidate(wardId) {
  const store = manualStore(), origin = store.current();
  return (await import('./wardPrimaryTeamAllocationWriteScope')).findWardPrimaryTeamAllocationRecovery(store, origin, wardId);
}
// A reload can locate only a singleton current organization command UUID. The
// original actor-bound receipt and a separate acknowledgment are still required.
export async function organizationCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).organizationRecoveryCandidate(store, origin);
}
export async function rosterCommandRecoveryCandidate(departmentId) {
  const store = manualStore(), origin = store.current();
  return (await import('./rosterWriteScopes')).rosterRecoveryCandidate(store, origin, departmentId);
}
export async function appointmentScheduleRecoveryCandidate(patientId) {
  const store = manualStore(), origin = store.current();
  return (await import('./appointmentScheduleWriteScope')).findScheduleRecovery(store, origin, patientId);
}
// The body never survives a reload; only an existing singleton actor UUID can be located.
export async function storageLocationCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).storageLocationRecoveryCandidate(store, origin);
}
// Only a current singleton original service command UUID survives reload.
export async function bookableServiceCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).bookableServiceRecoveryCandidate(store, origin);
}
// Locate only an existing singleton UUID; never infer intent from an unkeyed marker.
export async function inventoryItemCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).inventoryItemRecoveryCandidate(store, origin);
}
// Locate only a current singleton category UUID; request bodies stay in RAM only.
export async function inventoryCategoryCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).inventoryCategoryRecoveryCandidate(store, origin);
}
// Reload discovery exposes only one existing same-scope supplier command reference.
export async function inventorySupplierCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).inventorySupplierRecoveryCandidate(store, origin);
}
export async function stockTransferExceptionCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).stockTransferExceptionRecoveryCandidate(store, origin);
}
export async function stockTransferCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).stockTransferRecoveryCandidate(store, origin);
}
export async function pharmacyIssueCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./pharmacyIssueWriteScopes')).pharmacyIssueRecoveryCandidate(store, origin);
}
export async function inventoryProcurementCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).inventoryProcurementRecoveryCandidate(store, origin);
}
export async function controlledStockReconciliationRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./controlledReconciliationWriteScopes')).controlledReconciliationRecoveryCandidate(store, origin);
}
export function resetWriteUncertaintyForTests({ preserveStorage = false } = {}) { store = undefined; fault = false; currentScope = null; currentContext = null; activation += 1; active.clear(); serial = Promise.resolve(); if (!preserveStorage) sessionStorage.removeItem(WRITE_UNCERTAINTY_KEY); publish(); }

// Only a singleton existing cross-kind laboratory command UUID is discoverable.
export async function laboratoryCatalogCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).laboratoryCatalogRecoveryCandidate(store, origin);
}

// Separate definition family; shared global unknown-write barrier is unchanged.
export async function laboratoryDefinitionCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).laboratoryDefinitionRecoveryCandidate(store, origin);
}

export async function laboratoryConfigurationCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./laboratoryConfigurationWriteScope')).laboratoryConfigurationRecoveryCandidate(store, origin);
}

export async function laboratoryValuesCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./laboratoryCatalogValuesWriteScope')).laboratoryValuesRecoveryCandidate(store, origin);
}

export async function laboratoryPanelMembershipCommandRecoveryCandidate() {
  const store = manualStore(), origin = store.current();
  return (await import('./writeScopeRouter')).laboratoryPanelMembershipRecoveryCandidate(store, origin);
}

export async function nhisSettlementCommandRecoveryCandidate() {
  const origin = { scope: currentScope, context: currentContext, activation };
  const store = { current: () => ({ scope: currentScope, context: currentContext, activation }), load, digest, active: (id) => active.has(id) };
  return (await import('./writeScopeRouter')).nhisSettlementRecoveryCandidate(store, origin);
}

export async function takeHomeIssueRecoveryCandidate(discharge) {
  const store = manualStore(), origin = store.current();
  return (await import('./dischargeSupplyIssueWriteScope')).dischargeSupplyIssueRecoveryCandidate(store, origin, discharge);
}
