import { useState } from 'react';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { noteWorkspaceApi } from '@/features/clinical-notes/api/workspace';
import { useNoteDraftRevocation } from '@/features/clinical-notes/noteDraftSession';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { captured, ids } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import { patientsApi } from '@/features/patients/api';
import { findActiveChronicleEncounter } from '../chronicleEncounterUtils';
import ChronicleTimelinePanel from '../ChronicleTimelinePanel';
import { useChronicleTimelineData } from '../useChronicleTimelineData';
import { useChronicleTimelineExpansion } from '../useChronicleTimelineExpansion';
import { formatEncounterScopeLabel, useChronicleTimelineViewModel } from '../useChronicleTimelineViewModel';
import { useChronicleVisitScope } from '../useChronicleVisitScope';
import { stripTransientChronicleParams } from '../visitScopeUtils';

const patientId = ids[1];
const admitted = { id: ids[2], admission_id: ids[3], patient_id: patientId, status: 'in-progress',
  encounter_type: 'inpatient', started_at: '2026-12-10T09:00:00Z' };
const prior = { id: ids[4], patient_id: patientId, encounter_type: 'outpatient', status: 'completed',
  started_at: '2026-11-01T09:00:00Z' };
const older = { ...prior, id: ids[5], encounter_type: 'inpatient', started_at: '2026-10-01T09:00:00Z' };
const encounters = [admitted, prior, older];
const minute = hour => `2026-12-15T${hour}:00:00Z`;
const event = (type, id, hour, data, encounter = admitted) => ({
  type, id, occurred_at: minute(hour), encounter_id: encounter.id, title: id, data,
});
const vital = (id, value, encounter = admitted) =>
  event('vitals', id, '11', { entry_type: 'weight', value, unit: 'lb' }, encounter);
const result = event('lab_result', 'reported', '14', {
  order_id: ids[0], status: 'corrected', specimen_type: 'Synthetic specimen', ordered_definition: captured(),
  value: '9.1', unit: 'mmol/L', ordered_at: minute('08'), collected_at: minute('09'), reported_at: minute('14'),
});
const note = event('doctor_note', ids[6], '12', { patient_id: patientId, note_id: ids[6], version: 2,
  author_display_name: 'Synthetic clinician', preview: 'Synthetic…' });
const page = (entries, cursor = null) => json(entries, { has_next: Boolean(cursor), next_cursor: cursor, limit: 20 });
const forbidden = (status = 403) => new Response(JSON.stringify({ error: { code: 'patient_access_denied', message: 'Forbidden' } }),
  { status, headers: { 'Content-Type': 'application/json' } });
let harness;
afterEach(() => { cleanup(); harness?.dispose(); });

function Feed({ appliedSearch, encounters: visitList = encounters }) {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [visit, setVisit] = useState('');
  const range = useChronicleVisitScope({
    activeEncounter: admitted, activeEncounterId: prior.id, encounters: visitList, canFetchClinical: true,
    formatEncounterScopeLabel, visitParam: visit,
    navigate: target => setVisit(new URLSearchParams(target.search).get('visit')),
  });
  const debouncedSearch = appliedSearch ?? search;
  const params = { patientId, activeFilter: filter, debouncedSearch, resolvedVisitScope: range.resolvedVisitScope };
  const query = useChronicleTimelineData({ ...params, canFetchClinical: true, chronicleContext: {},
    rustV2Mode: true, selectedEncounterId: range.selectedEncounterId });
  const model = useChronicleTimelineViewModel({ activeEncounter: admitted, debouncedSearch, encounters: visitList,
    chartContextEncounter: range.chartContextEncounter, isAllVisitsScope: range.isAllVisitsScope,
    medications: [], labResults: [], recentVitals: [], timelineDisplayData: query.timelineDisplayData });
  const expansion = useChronicleTimelineExpansion({ ...params, filteredEntries: model.filteredEntries });
  return <ChronicleTimelinePanel {...model} rustV2Mode patientId={patientId} activeEncounter={admitted}
    activeFilter={filter} searchInput={search} selectedEncounter={range.selectedEncounter}
    expandedNoteIds={expansion.expandedNoteIds} onToggleNoteExpanded={expansion.toggleNoteExpanded}
    timelineState={query} timelineError={query.timelineError} onFetchNextPage={query.fetchNextPage} onRefresh={query.refetchTimeline}
    visitState={range.chronicleVisitState} visitScopeOptions={range.visitScopeOptions}
    onVisitScopeChange={range.handleVisitScopeChange} onViewCurrentVisit={range.handleViewCurrentVisit}
    onViewAllHistory={range.handleViewAllHistory} onSearchInputChange={setSearch} onFilterChange={setFilter} />;
}

it('withdraws previous rows and their actions while a new search is debouncing', async () => {
  harness = await createClockHarness(url => new URL(url).searchParams.has('search')
    ? page([vital('replacement', '123')]) : page([note, result]));
  const view = render(<Feed appliedSearch="" />, { wrapper: harness.Wrapper });
  await screen.findByText('2 entries');
  const input = screen.getByRole('searchbox', { name: 'Search timeline' });
  await userEvent.setup().type(input, 'replacement');
  expect(input).toHaveFocus();
  expect(screen.queryByRole('article')).toBeNull();
  expect(screen.getByText('Searching…')).toBeInTheDocument();
  view.rerender(<Feed appliedSearch="replacement" />);
  await screen.findByText('123 lb');
  expect(screen.getAllByRole('article')).toHaveLength(1);
});

it('renders chronological ties and amendments over a cursor without losing scalar units or repeating a result', async () => {
  const reads = [];
  const amendment = event('note_amendment', ids[7], '13', { patient_id: patientId, note_id: ids[6], version: 2 });
  const first = [result, amendment, note, ...Array.from({ length: 17 }, (_, n) => vital(`v-${n}`, String(n)))];
  harness = await createClockHarness(url => {
    const params = new URL(url).searchParams;
    reads.push([params.get('encounter_id'), params.get('limit'), params.get('cursor')]);
    return params.has('cursor') ? page([first.at(-1), vital('last', '17')]) : page(first, 'next');
  });
  render(<Feed />, { wrapper: harness.Wrapper });
  const user = userEvent.setup();
  await screen.findByText('20 shown');
  expect(reads).toEqual([[admitted.id, '20', null]]);
  const rows = screen.getAllByRole('article');
  expect(rows).toHaveLength(20);
  expect(rows[0]).toHaveTextContent(/14:00.*9.1 mmol\/L.*corrected.*Ordered 08:00.*Collected 09:00.*Reported 14:00/);
  expect(rows[0]).not.toHaveTextContent('Synthetic specimen');
  expect(rows[1]).toHaveTextContent(/13:00.*Note amended/);
  expect(rows[2]).toHaveTextContent(/12:00.*Doctor Note/);
  expect(rows[3]).toHaveTextContent('0 lb');
  await user.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('17 lb');
  expect(reads).toEqual([[admitted.id, '20', null], [admitted.id, '20', 'next']]);
  expect(screen.getAllByRole('article')).toHaveLength(21);
  expect(screen.getAllByText('16 lb')).toHaveLength(1);
});

it('opens two earlier visits separately on demand, including their own pages, and omits repeated patient facts', async () => {
  const reads = [];
  const safety = { ...event('allergy', 'Patient-wide allergy', '11', { status: 'active' }), encounter_id: null };
  harness = await createClockHarness(url => {
    const params = new URL(url).searchParams;
    const id = params.get('encounter_id');
    reads.push(id);
    if (id === prior.id) return params.has('cursor') ? page([vital('b', '102', prior)]) : page([safety, vital('a', '101', prior)], 'next');
    if (id === older.id) return page([vital('c', '99', older)]);
    return page([safety]);
  });
  render(<Feed />, { wrapper: harness.Wrapper });
  const user = userEvent.setup();
  await screen.findByText('Patient-wide allergy');
  const outpatient = screen.getByRole('button', { name: /Outpatient Visit/ });
  const inpatient = screen.getByRole('button', { name: /Inpatient Admission/ });
  expect(outpatient).toHaveAttribute('aria-expanded', 'false');
  expect(inpatient).toHaveAttribute('aria-expanded', 'false');
  expect(reads).toEqual([admitted.id]);
  outpatient.focus();
  await user.keyboard('{Enter}');
  await screen.findByText('101 lb');
  expect(screen.queryByRole('button', { name: 'Collapse open visits' })).toBeNull();
  expect(screen.getAllByText('Patient-wide allergy')).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('102 lb');
  await user.click(inpatient);
  await screen.findByText('99 lb');
  expect(reads).toEqual([admitted.id, prior.id, prior.id, older.id]);
  expect(outpatient).toHaveAttribute('aria-expanded', 'true');
  expect(inpatient).toHaveAttribute('aria-expanded', 'true');
  await user.click(screen.getByRole('button', { name: 'Vitals' }));
  await screen.findByText('99 lb');
  expect(screen.getByRole('button', { name: /Outpatient Visit/ })).toHaveAttribute('aria-expanded', 'true');
  const countBeforeCollapse = reads.length;
  await user.click(screen.getByRole('button', { name: 'Collapse open visits' }));
  expect(screen.getByRole('heading', { name: 'Other visits' })).toHaveFocus();
  expect(screen.getByRole('button', { name: /Outpatient Visit/ })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: /Inpatient Admission/ })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: 'Vitals' })).toHaveAttribute('aria-pressed', 'true');
  expect(reads).toHaveLength(countBeforeCollapse);
});

it.each([401, 403])('withdraws the visible chart on an expanded visit %s and waits for a fresh read', async status => {
  const onNoteAccessDenied = vi.fn();
  const clear = vi.fn();
  renderHook(() => useNoteDraftRevocation(clear));
  let granted = false;
  harness = await createClockHarness(url => {
    if (new URL(url).searchParams.get('encounter_id') === prior.id) {
      if (granted) return page([vital('b', '102', prior)]);
      return forbidden(status);
    }
    return page([vital('current', granted ? '111' : '110')]);
  });
  const chart = () => <NotePatientContext.Provider value={{ id: patientId, onNoteAccessDenied }}>
    <Feed />
  </NotePatientContext.Provider>;
  const view = render(chart(), { wrapper: harness.Wrapper });
  await screen.findByText('110 lb');
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Outpatient Visit/ }));
  await waitFor(() => expect(screen.queryByText('110 lb')).not.toBeInTheDocument());
  granted = true;
  if (status === 403) {
    // A real forbidden response invalidates the whole network read proof
    // before the original query observer receives its error.
    expect(clear.mock.calls).toEqual([[patientId]]);
    await act(async () => { await harness.updatePolicy({ access_allowed: true, read_only: false }); });
    view.rerender(chart());
  } else {
    const refresh = await screen.findByRole('button', { name: 'Refresh record' });
    expect(onNoteAccessDenied).toHaveBeenCalledTimes(1);
    await user.click(refresh);
  }
  await screen.findByText('111 lb');
  await screen.findByText('102 lb');
});

it.each([
  ['startup', () => patientsApi.getPatientChronicleStartup(patientId)],
  ['note detail', () => noteWorkspaceApi.detail(ids[6], patientId)],
  ['note history', () => noteWorkspaceApi.history(ids[6], { limit: 20 }, { patientId })],
  ['note version', () => noteWorkspaceApi.version(ids[6], ids[7], { patientId })],
])('revokes drafts only for the denied patient before %s read observers unmount', async (_name, read) => {
  const clear = vi.fn();
  renderHook(() => useNoteDraftRevocation(clear));
  harness = await createClockHarness(() => forbidden());
  await expect(read()).rejects.toMatchObject({ status: 403 });
  expect(clear.mock.calls).toEqual([[patientId]]);
});

it('ignores a delayed denial after cancelling the original protected read', async () => {
  const clear = vi.fn();
  renderHook(() => useNoteDraftRevocation(clear));
  let resolveRequest;
  harness = await createClockHarness(() => new Promise(resolve => { resolveRequest = resolve; }));
  const controller = new AbortController();
  const request = patientsApi.getPatientChronicleTimeline(patientId, {}, { signal: controller.signal });
  await waitFor(() => expect(resolveRequest).toBeTypeOf('function'));
  controller.abort();
  resolveRequest(forbidden());
  await expect(request).rejects.toThrow();
  expect(clear).not.toHaveBeenCalled();
});

it('preserves type and search while moving to and from continuous history, rejecting a late request', async () => {
  let release;
  let signal;
  const calls = [];
  harness = await createClockHarness((url, options) => {
    const params = new URL(url).searchParams;
    calls.push([params.get('encounter_id'), params.get('type'), params.get('search')]);
    if (params.get('search') === 'x') {
      signal = options.signal;
      return new Promise(resolve => { release = resolve; });
    }
    if (!params.has('encounter_id')) return page([vital('prior', '101', prior), vital('current', '110')]);
    return page([vital('current', '110')]);
  });
  render(<Feed />, { wrapper: harness.Wrapper });
  await screen.findByText('110 lb');
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Vitals' }));
  await user.type(screen.getByLabelText('Search timeline'), 'x');
  await waitFor(() => expect(release).toBeTypeOf('function'));
  await user.type(screen.getByLabelText('Search timeline'), 'yz');
  await screen.findByText('110 lb');
  expect(signal.aborted).toBe(true);
  await act(async () => { release(page([vital('stale', '999')])); });
  expect(screen.queryByText('999 lb')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'All history' }));
  await screen.findByText('101 lb');
  expect(calls.at(-1)).toEqual([null, 'vitals', 'xyz']);
  expect(screen.queryByText('Other visits')).not.toBeInTheDocument();
  const rows = screen.getAllByRole('article');
  expect(within(rows[0]).getByText(/Outpatient Visit/)).toBeInTheDocument();
  expect(within(rows[1]).getByText(/Inpatient Admission/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Current admission' }));
  await screen.findByText('110 lb');
  expect(calls.at(-1)).toEqual([admitted.id, 'vitals', 'xyz']);
  expect(JSON.stringify(harness.model.client.getQueryCache().getAll().map(q => q.queryKey))).not.toContain('xyz');
});

it('keeps an ordered test pending without making up collection or report times', async () => {
  harness = await createClockHarness(() => page([event('lab_order', ids[0], '08', {
    ordered_definition: captured(), ordered_at: minute('08'), status: 'pending',
  })]));
  render(<Feed />, { wrapper: harness.Wrapper });
  const lab = await screen.findByRole('article');
  expect(lab).toHaveTextContent(/Lab order.*Pending.*Ordered 08:00/);
  expect(lab).not.toHaveTextContent(/Collected|Reported|Awaiting verification/);
});

it('opens only the newest actual note as soon as its page arrives, respecting manual toggles', () => {
  const inputs = { activeFilter: 'progress_note', patientId, resolvedVisitScope: admitted.id, debouncedSearch: '' };
  const { result: state, rerender } = renderHook(filteredEntries =>
    useChronicleTimelineExpansion({ ...inputs, filteredEntries }), { initialProps: [result] });
  expect(state.current.expandedNoteIds.size).toBe(0);
  const entries = [result, event('note_amendment', ids[7], '13', { version: 2 }), note, { ...note, id: ids[0] }];
  rerender(entries);
  expect([...state.current.expandedNoteIds]).toEqual([note.id]);
  act(() => state.current.toggleNoteExpanded(ids[0]));
  act(() => state.current.toggleNoteExpanded(note.id));
  rerender([...entries, { ...note, id: 'additional' }]);
  expect([...state.current.expandedNoteIds]).toEqual([ids[0]]);
});

it('maps protected note ownership and author, rejecting cross-patient responses', async () => {
  let data = note;
  harness = await createClockHarness(() => page([data]));
  const read = () => patientsApi.getPatientChronicleTimeline(patientId, { fullClinical: true });
  expect((await read()).results[0]).toMatchObject({ patient_id: patientId, version: 2, author: 'Synthetic clinician' });
  data = { ...note, data: { ...note.data, patient_id: ids[7] } };
  await expect(read()).rejects.toThrow();
});

it('prioritizes the exact admission over another open encounter and keeps old round links inert', () => {
  const active = { ...prior, status: 'in-progress', encounter_type: 'emergency' };
  const link = { patient_id: patientId, admission_id: admitted.admission_id, encounter_id: admitted.id };
  expect(findActiveChronicleEncounter([active, admitted], link)).toEqual(admitted);
  expect(findActiveChronicleEncounter([active, admitted], { ...link, patient_id: ids[0] })).toEqual(active);
  expect(findActiveChronicleEncounter([prior, older], null)).toBeNull();
  expect(stripTransientChronicleParams('?mode=ward-round&wardRound=true&visit=all')).toBe('?visit=all');
  expect(stripTransientChronicleParams('?mode=other&visit=all')).toBe('?mode=other&visit=all');
});

it('hides a full projection immediately on downgrade, even before the replacement request finishes', async () => {
  let readCount = 0;
  let release;
  harness = await createClockHarness(url => {
    expect(new URL(url).searchParams.has('fullClinical')).toBe(false);
    readCount += 1;
    if (readCount === 1) return page([note]);
    return new Promise(resolve => { release = resolve; });
  });
  const view = renderHook(({ full, enabled }) => useChronicleTimelineData({
    activeFilter: 'all', canFetchClinical: enabled, patientId, debouncedSearch: '', rustV2Mode: true,
    chronicleContext: { permissions: { can_view_full_clinical: full } },
    resolvedVisitScope: admitted.id, selectedEncounterId: admitted.id,
  }), { initialProps: { full: true, enabled: true }, wrapper: harness.Wrapper });
  const rows = () => view.result.current.timelineDisplayData?.pages[0].results;
  await waitFor(() => expect(rows()?.[0].data.preview).toBe(note.data.preview));
  view.rerender({ full: false, enabled: true });
  expect(rows()).toBeUndefined();
  await waitFor(() => expect(release).toBeTypeOf('function'));
  const privateAmendment = event('note_amendment', ids[0], '13', { ...note.data, edit_reason: 'Synthetic edit' });
  await act(async () => { release(page([privateAmendment, note])); });
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[1].data).not.toHaveProperty('preview');
  expect(rows()[0].data).not.toHaveProperty('edit_reason');
  expect(rows()[0]).not.toHaveProperty('author');
  view.rerender({ full: false, enabled: false });
  expect(rows()).toBeUndefined();
});

it.each([
  { patient: { id: ids[0] } },
  { encounters: [{ ...prior, patient_id: ids[0] }] },
  { active_context: { admission: { admission_id: ids[3], patient_id: ids[0] } } },
])('rejects mismatched startup ownership before showing the chart', async overrides => {
  harness = await createClockHarness(() => json({ patient: { id: patientId }, active_context: {}, ...overrides, lab_results: [],
    summaries: { labs: [] }, timeline: { data: [], page: { has_next: false } } }));
  await expect(patientsApi.getPatientChronicleStartup(patientId)).rejects.toThrow();
});

it.each([[2, { chronicleWardPage: 2 }], [-1, undefined], ['3', undefined]])(
  'retains only a verified positive ward page from navigation state (%s)', (pageNumber, expected) => {
    let next;
    const { result: range } = renderHook(() => useChronicleVisitScope({
      activeEncounter: admitted, encounters, canFetchClinical: true, formatEncounterScopeLabel,
      navigationState: { chronicleWardPage: pageNumber, ignored: 'discard' },
      navigate: (_target, { state }) => { next = state; },
    }));
    range.current.handleViewAllHistory();
    expect(next).toEqual(expected);
  },
);

it('defers excess visit headings until requested and loads only open panels', async () => {
  const history = Array.from({ length: 49 }, (_, index) => ({
    ...prior,
    id: `28282828-0000-4000-8000-${String(index + 20).padStart(12, '0')}`,
    started_at: new Date(Date.UTC(2026, 10, 30 - index, 9)).toISOString(),
  }));
  const reads = [];
  harness = await createClockHarness(url => {
    const id = new URL(url).searchParams.get('encounter_id');
    reads.push(id);
    const visit = history.find(item => item.id === id) || admitted;
    return page([vital('weight', visit === admitted ? '100' : '101', visit)]);
  });
  const visits = [admitted, ...history];
  const view = render(<Feed encounters={visits} />, { wrapper: harness.Wrapper });
  await screen.findByText('100 lb');
  const list = screen.getByText('Other visits').closest('section');
  const headings = () => list.querySelectorAll('[data-slot="accordion-trigger"]');
  const user = userEvent.setup();
  expect(headings()).toHaveLength(20);
  expect(reads).toEqual([admitted.id]);
  const first = headings()[0];
  await user.click(first);
  await screen.findByText('101 lb');
  headings()[19].focus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Show 29 more visits' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(headings()).toHaveLength(49);
  expect(headings()[20]).toHaveFocus();
  expect(first).toHaveAttribute('aria-expanded', 'true');
  expect(reads).toEqual([admitted.id, history[0].id]);
  await user.keyboard('{ArrowDown}{Enter}');
  await waitFor(() => expect(screen.getAllByText('101 lb')).toHaveLength(2));
  expect(headings()[21]).toHaveAttribute('aria-expanded', 'true');
  expect(reads).toEqual([admitted.id, history[0].id, history[21].id]);

  view.rerender(<Feed encounters={visits} appliedSearch="pending" />);
  expect(screen.queryByText('Other visits')).not.toBeInTheDocument();
  view.rerender(<Feed encounters={visits} />);
  await screen.findByText('Other visits');
  const reopened = screen.getByText('Other visits').closest('section').querySelectorAll('[data-slot="accordion-trigger"]');
  expect(reopened[21]).toHaveAttribute('aria-expanded', 'true');
  await user.click(reopened[21]);
  expect(reopened[21]).toHaveFocus();
  expect(reopened[21]).toHaveAttribute('aria-expanded', 'false');
});
