import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ModeledReadOnlyModeProvider as ReadOnlyModeProvider } from '@/tests/networkClockModel';
import { ChronicleClinicalPermissionsContext } from '@/features/patients/chronicle/clinicalPermissions';
import ChronicleWorkspaceHost from '@/features/patients/components/ChronicleWorkspaceHost';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { activateWriteUncertainty, getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { actorId, context, laterId, metadata, patientId, referralId, revision, revisionId } from './fixtures';
vi.mock('@/features/patients/components/MobileWorkspaceContextDock', () => ({ default: () => null }));
const runtime = window.__HMS_RUNTIME_CONFIG__, originalFetch = globalThis.fetch; const proof = { can_view_full_clinical: true }; const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
let user, client, current, mode, writes, reads, readOnly, finishPending, guard, historyRows;
function serve(url, options = {}) {
  const path = new URL(url).pathname; const target = path.split('/')[6]; const base = { ...current, referral_id: target, response: current.response ? { ...current.response, referral_id: target } : null };
  if (options.method === 'POST') {
    const payload = JSON.parse(options.body); writes.push({ path, payload, body: options.body });
    if (mode === 'lost') return Promise.reject(new TypeError('Synthetic reply lost'));
    if (mode === 'pending') return new Promise(resolve => { finishPending = () => resolve(json({ data: {} })); });
    if (mode === 'denied') return Promise.resolve(json({ error: { code: 'referral_response_unavailable', message: 'Current response access unavailable', details: {} } }, 403));
    if (mode === 'invalid') return Promise.resolve(json({ error: { code: 'invalid_referral_response', message: 'Synthetic definite refusal', details: {} } }, 400));
    const operation = { save_draft: 'draft_saved', complete: 'completed', amend: 'amended' }[payload.operation];
    const saved = { ...revision, id: crypto.randomUUID(), referral_id: target, version: payload.expected_version + 1, operation, status: operation === 'draft_saved' ? current.status : 'completed', completed_at: operation === 'completed' ? revision.recorded_at : current.completed_at, specialist_notes: payload.specialist_notes, recommendations: payload.recommendations, amendment_reason: payload.amendment_reason };
    current = { ...base, version: saved.version, response: saved, status: saved.status, completed_at: saved.completed_at, context_token: 'b'.repeat(64), can_save_draft: saved.status !== 'completed', can_complete: saved.status !== 'completed', can_amend: saved.status === 'completed' };
    return Promise.resolve(json({ data: { client_request_id: payload.client_request_id, operation, replayed: false, recorded_at: saved.recorded_at, response: saved } }));
  }
  reads.push(path);
  if (mode === 'denied') return Promise.resolve(json({ error: { code: 'referral_response_unavailable', message: 'Current response access unavailable', details: {} } }, 403));
  if (path.endsWith('/history') && historyRows) { const before = Number(new URL(url).searchParams.get('cursor')?.slice(2) || Infinity); const selected = historyRows.filter(row => row.version < before); const page = selected.slice(0, 25); return Promise.resolve(json({ data: page, page: { limit: 25, has_next: selected.length > 25, next_cursor: selected.length > 25 ? `v:${page.at(-1).version}` : null } })); }
  if (path.endsWith('/history')) return Promise.resolve(json({ data: base.response ? [metadata(base.response)] : [], page: { limit: 25, has_next: false, next_cursor: null } }));
  if (path.includes('/versions/')) return Promise.resolve(json({ data: base.response }));
  if (path.includes('/requests/')) return Promise.resolve(json({ error: { code: 'referral_response_not_found', message: 'Original result not currently available', details: {} } }, 404));
  return Promise.resolve(json({ data: base }));
}
function bind() { const principal = { id: user.id, facility_id: laterId, active_profile: 'hospital' }; guard = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), principal }); guard.update({ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }); activateWriteUncertainty(principal, { authority: authorizationIdentity(user), transport: getV2ClientScopeKey() }); }
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  user = { id: actorId, facilityCode: 'QA', adminAccess: { capabilities: ['referral.manage', 'patient.demographics.view'] }, accessContext: { facility_id: laterId, active_profile: 'hospital', permission_version: 1, features: ['patients', 'referrals'], patient_visibility: ['full_clinical'] } }; readOnly = false; configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-RESPONSE-TOKEN', getFacilityCode: () => 'QA', canRefreshSession: () => false }); bind(); client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 2 } } }); current = structuredClone(context); mode = 'ready'; writes = []; reads = []; finishPending = null; historyRows = null; globalThis.fetch = vi.fn(serve);
});
afterEach(() => { client.clear(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = runtime; });
function mount(initial = {}) {
  let value = { patient: { id: patientId, name: 'Synthetic patient', patient_code: 'SYNTHETIC' }, requestedReferralId: referralId, clinicalPermissions: proof, ...initial }; let open = true;
  const tree = () => <QueryClientProvider client={client}><AuthContext.Provider value={{ user }}><ReadOnlyModeProvider network={{ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }}><ChronicleClinicalPermissionsContext.Provider value={value.clinicalPermissions}><ChronicleWorkspaceHost activeWorkspace={open ? 'referralResponse' : null} workspaceContext={{ ...value, onClose: () => { open = false; view.rerender(tree()); } }} /></ChronicleClinicalPermissionsContext.Provider></ReadOnlyModeProvider></AuthContext.Provider></QueryClientProvider>;
  const view = render(tree()); return { ...view, update(next) { value = { ...value, ...next }; view.rerender(tree()); }, close() { open = false; view.rerender(tree()); }, reopen() { open = true; view.rerender(tree()); } };
}
const events = () => userEvent.setup();
async function edit(ev) { await ev.click(await screen.findByRole('button', { name: 'Draft or complete response' })); fireEvent.change(screen.getByLabelText('Specialist notes'), { target: { value: revision.specialist_notes } }); fireEvent.change(screen.getByLabelText('Recommendations'), { target: { value: revision.recommendations } }); }
async function review(ev, action = 'draft') { await ev.click(screen.getByRole('button', { name: action === 'draft' ? 'Review draft save' : 'Review referral completion' })); await screen.findByRole('region', { name: 'Review referral response' }); expect(screen.getByRole('button', { name: /^(Save response draft|Complete referral)$/ })).toHaveClass('whitespace-normal', 'max-w-full'); await ev.click(screen.getByLabelText(/I confirmed this patient and referral/)); }
it('keeps an unsaved response interactive beside the chart without closing on chart Escape', async () => {
  mount();
  const ev = events();
  await edit(ev);
  const panel = screen.getByRole('dialog', { name: 'Referral response' });
  expect(panel).toHaveAttribute('data-chronicle-split');
  expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
  const chart = render(<button type="button">Expand history</button>);
  const expand = chart.getByRole('button', { name: 'Expand history' });
  await ev.click(expand);
  await ev.keyboard('{Escape}');
  expect(expand).toHaveFocus();
  expect(screen.getByLabelText('Specialist notes')).toHaveValue(revision.specialist_notes);
  expect(writes).toHaveLength(0);
});

it('uses actual retained Host and generated command to save a reviewed exact draft without completing', async () => {
  mount(); const ev = events(); await edit(ev); expect(writes).toHaveLength(0); await review(ev); await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await screen.findByText('Original saved response · version 1'); expect(writes).toHaveLength(1); expect(writes[0].payload.operation).toBe('save_draft'); expect(writes[0].payload.specialist_notes).toBe(revision.specialist_notes); expect(current.status).toBe('accepted'); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
it('requires separate explicit completion then a reasoned amendment preserving completion time', async () => {
  mount(); const ev = events(); await edit(ev); await review(ev, 'complete'); await ev.click(screen.getByRole('button', { name: 'Complete referral', exact: true })); await screen.findByText('Original saved response · version 1'); const completed = current.completed_at; await ev.click(screen.getByRole('button', { name: 'Review current referral' })); await ev.click(await screen.findByRole('button', { name: 'Amend completed response', exact: true })); fireEvent.change(screen.getByLabelText('Specialist notes'), { target: { value: 'Reasoned synthetic amended clinical response' } });
  await ev.click(screen.getByRole('button', { name: 'Review completed response amendment' })); await screen.findByRole('alert'); expect(writes).toHaveLength(1); fireEvent.change(screen.getByLabelText('Reason for amending this completed response'), { target: { value: '  Corrected reviewed wording  ' } }); await ev.click(screen.getByRole('button', { name: 'Review completed response amendment' })); await ev.click(await screen.findByLabelText(/I confirmed this patient and referral/)); await ev.click(screen.getByRole('button', { name: 'Save completed response amendment', exact: true })); await screen.findByText('Original saved response · version 2'); expect(writes).toHaveLength(2); expect(writes[1].payload.amendment_reason).toBe('Corrected reviewed wording'); expect(current.completed_at).toBe(completed);
});
it('retains entered work and original prepared request across normal close/reopen after the route handoff clears', async () => {
  const view = mount(); const ev = events(); await edit(ev); view.close(); view.update({ requestedReferralId: null }); view.reopen(); expect(await screen.findByLabelText('Specialist notes')).toHaveValue(revision.specialist_notes); await review(ev); mode = 'lost'; await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await screen.findByRole('button', { name: 'Retry exact reviewed response' }); const original = writes[0].body; view.close(); view.reopen(); mode = 'ready'; await ev.click(await screen.findByRole('button', { name: 'Retry exact reviewed response' })); await screen.findByText('Original saved response · version 1'); expect(writes).toHaveLength(2); expect(writes[1].body).toBe(original);
});
it('fails closed on current403 after an earlier body was visible and clears draft copies', async () => {
  current = { ...context, version: 1, response: revision }; mount(); const ev = events(); await screen.findByText(revision.specialist_notes.trim()); await edit(ev); mode = 'denied'; await ev.click(screen.getByRole('button', { name: 'Refresh current referral' })); await screen.findByText('Referral response unavailable'); expect(screen.queryByLabelText('Specialist notes')).not.toBeInTheDocument(); expect(screen.queryByText(revision.specialist_notes.trim())).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
it('keeps a definite400 review/draft and does not retry under global mutation retry2', async () => {
  mount(); const ev = events(); await edit(ev); await review(ev); mode = 'invalid'; await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await screen.findByText('Synthetic definite refusal'); expect(writes).toHaveLength(1); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0); await ev.click(screen.getByRole('button', { name: 'Back to response draft' })); expect(screen.getByLabelText('Specialist notes')).toHaveValue(revision.specialist_notes);
});
it.each(['permission','feature','patient','referral'])('clears local work and suppresses stale pending feedback after %s transition', async change => {
  const view = mount(); const ev = events(); await edit(ev); await review(ev); mode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await waitFor(() => expect(finishPending).toBeTypeOf('function'));
  if (change === 'permission') { user = { ...user, accessContext: { ...user.accessContext, permission_version: 2 } }; view.update({}); }
  if (change === 'feature') { user = { ...user, accessContext: { ...user.accessContext, features: [] } }; view.update({}); }
  if (change === 'patient') view.update({ patient: { id: laterId, name: 'Other synthetic patient' } });
  if (change === 'referral') view.update({ requestedReferralId: laterId }); await act(async () => finishPending()); expect(screen.queryByRole('region', { name: 'Original saved response' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: 'Retry exact reviewed response' })).not.toBeInTheDocument(); expect(writes).toHaveLength(1);
});
it('uses exact selected referral with no encounter/current referral fallback and no Summary or read-only writes', async () => {
  readOnly = true; bind(); const view = mount({ activeEncounter: { id: laterId }, selectedEncounterId: null }); await screen.findByText('No response has been recorded for this referral.'); expect(screen.queryByRole('button', { name: 'Draft or complete response' })).not.toBeInTheDocument(); expect(reads.every(path => path.includes(referralId))).toBe(true); view.update({ clinicalPermissions: { can_view_full_clinical: false } }); expect(screen.queryByText('No response has been recorded for this referral.')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
it('requires explicit current-state review and separate acknowledgment after the original payload is lost', async () => {
  let view = mount(); const ev = events(); await edit(ev); await review(ev); mode = 'lost'; await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await screen.findByRole('button', { name: 'Retry exact reviewed response' }); view.unmount(); current = { ...context, version: 1, response: revision }; mode = 'ready'; view = mount(); await screen.findByRole('region', { name: 'Review an earlier unconfirmed save' }); expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false); await ev.click(screen.getByRole('button', { name: 'Review current saved response' })); await screen.findByText('This reviews the current saved state. It does not confirm which result came from the earlier save.'); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1); expect(screen.getByRole('button', { name: 'Continue after review' })).toBeDisabled(); await ev.click(screen.getByLabelText('I reviewed the saved response')); await ev.click(screen.getByRole('button', { name: 'Continue after review' })); await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(0)); expect(writes).toHaveLength(1);
});
it('discards a local referral draft permanently after exact referral A→B→A changes', async () => {
  const view = mount(); const ev = events(); await edit(ev); view.update({ requestedReferralId: laterId }); expect(screen.queryByDisplayValue(revision.specialist_notes)).not.toBeInTheDocument(); await screen.findByText('No response has been recorded for this referral.'); view.update({ requestedReferralId: referralId }); await ev.click(await screen.findByRole('button', { name: 'Draft or complete response' })); expect(screen.getByLabelText('Specialist notes')).toHaveValue(''); expect(writes).toHaveLength(0);
});
it('requires fresh explicit source review before retaining a draft against changed referral facts', async () => {
  const view = mount(); const ev = events(); await edit(ev); current = { ...context, status: 'scheduled', context_token: 'b'.repeat(64), version: 1, response: revision }; await ev.click(screen.getByRole('button', { name: 'Refresh current referral' })); await screen.findByText(/The referral changed while this draft was open/); expect(screen.getByLabelText('Specialist notes')).toHaveValue(revision.specialist_notes); expect(screen.getByRole('button', { name: 'Review draft save' })).toBeDisabled(); await ev.click(screen.getByLabelText(/I reviewed the latest referral and want to keep/)); await ev.click(screen.getByRole('button', { name: 'Use this draft after reviewing the latest referral' })); await review(ev); expect(writes).toHaveLength(0); await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await screen.findByText('Original saved response · version 2'); expect(writes[0].payload.expected_version).toBe(1); expect(writes[0].payload.expected_context_token).toBe('b'.repeat(64)); view.close();
});
it('clears reviewed manual recovery evidence on a current denial and preserves the opaque barrier', async () => {
  let view = mount(); const ev = events(); await edit(ev); await review(ev); mode = 'lost'; await ev.click(screen.getByRole('button', { name: 'Save response draft', exact: true })); await screen.findByRole('button', { name: 'Retry exact reviewed response' }); view.unmount(); current = { ...context, version: 1, response: revision }; mode = 'ready'; view = mount(); await ev.click(await screen.findByRole('button', { name: 'Review current saved response' })); await screen.findByLabelText('I reviewed the saved response'); await ev.click(screen.getByLabelText('I reviewed the saved response')); mode = 'denied'; await ev.click(screen.getByRole('button', { name: 'Continue after review' })); await screen.findByText('Referral response unavailable'); expect(screen.queryByText(revision.specialist_notes.trim())).not.toBeInTheDocument(); expect(screen.queryByLabelText('I reviewed the saved response')).not.toBeInTheDocument(); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
});
it('reads exact historical body only after selecting a metadata version and never substitutes current content', async () => {
  current = { ...context, version: 1, response: { ...revision, specialist_notes: 'Synthetic selected immutable history body' } }; mount(); const ev = events(); await screen.findByText('Synthetic selected immutable history body'); const initial = reads.length; await ev.click(screen.getByRole('button', { name: 'Response history', exact: true })); await screen.findByRole('button', { name: /version 1/i }); expect(reads.slice(initial).some(path => path.includes('/versions/'))).toBe(false); await ev.click(screen.getByRole('button', { name: /version 1/i })); await screen.findByText('Synthetic selected immutable history body'); expect(reads.at(-1)).toContain(`/versions/${revisionId}`); expect(writes).toHaveLength(0);
});
it('does not resurrect confirmed unsent review after current source A→B→A', async () => {
  mount(); const ev = events(); await edit(ev); await review(ev); expect(screen.getByRole('button', { name: 'Save response draft', exact: true })).toBeEnabled(); expect(screen.getByRole('button', { name: 'Save response draft', exact: true })).toHaveClass('h-auto', 'min-h-9', 'max-w-full', 'whitespace-normal'); current = { ...context, context_token: 'b'.repeat(64) }; await ev.click(screen.getByRole('button', { name: 'Refresh current referral' })); await waitFor(() => expect(screen.queryByRole('button', { name: 'Save response draft', exact: true })).not.toBeInTheDocument()); current = structuredClone(context); await ev.click(screen.getByRole('button', { name: 'Refresh current referral' })); await screen.findByRole('button', { name: 'Review draft save' }); expect(screen.queryByLabelText(/I confirmed this patient and referral/)).not.toBeInTheDocument(); expect(screen.getByLabelText('Specialist notes')).toHaveValue(revision.specialist_notes); await ev.click(screen.getByRole('button', { name: 'Review draft save' })); expect(await screen.findByLabelText(/I confirmed this patient and referral/)).not.toBeChecked(); expect(screen.getByRole('button', { name: 'Save response draft', exact: true })).toBeDisabled(); expect(writes).toHaveLength(0);
});
it('loads history pages only on explicit navigation with bounded lean metadata, preserving exact detail selection', async () => {
  historyRows = Array.from({ length: 26 }, (_, index) => ({ ...metadata(), id: crypto.randomUUID(), version: 26 - index })); current = { ...context, version: 26, response: { ...revision, ...historyRows[0] } }; mount(); const ev = events(); await ev.click(await screen.findByRole('button', { name: 'Response history' })); await screen.findByRole('button', { name: /Version 26 ·/ }); expect(screen.queryByRole('button', { name: /Version 1 ·/ })).not.toBeInTheDocument(); expect(reads.filter(path => path.endsWith('/history'))).toHaveLength(1); expect(reads.some(path => path.includes('/versions/'))).toBe(false); await ev.click(screen.getByRole('button', { name: 'Next history page' })); await screen.findByRole('button', { name: /Version 1 ·/ }); expect(reads.filter(path => path.endsWith('/history'))).toHaveLength(2); expect(screen.queryByRole('button', { name: /Version 26 ·/ })).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
