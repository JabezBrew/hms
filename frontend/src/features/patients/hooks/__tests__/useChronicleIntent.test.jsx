import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { createNoteDraftSession, NoteDraftSession, useNoteDraftRevocation } from '@/features/clinical-notes/noteDraftSession';
import { failure } from '@/features/auth/__tests__/fixtures';
import { createClockHarness } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { preloadCriticalRouteForPath } from '@/app/preloadCriticalRoute';
import * as recovery from '@/lib/api/v2/writeUncertainty';
import { useChronicleIntent } from '../useChronicleIntent';
import { usePatientChronicleStartup } from '../usePatientQueries';

vi.mock('@/app/preloadCriticalRoute', () => ({ preloadCriticalRouteForPath: vi.fn() }));

const id = '88888888-0000-4000-8000-000000000001';
const other = '88888888-0000-4000-8000-000000000002';
const headers = { 'Content-Type': 'application/json', ETag: 'W/"0123456789abcdef"', 'Cache-Control': 'private, no-cache' };
const reply = vi.fn();
let harness;
let drafts;

function chart(access_source = 'workflow', patient = id) {
  return new Response(JSON.stringify({ data: {
    patient: { id: patient }, access_source, summaries: { labs: [] }, timeline: { data: [] },
  } }), { headers });
}

function clinicalToken(changes) {
  const token = clockToken({ ordinary: true });
  Object.assign(token.user, {
    permissions: ['patient.demographics.view', 'clinical_documentation.view'],
    features: ['patients', 'encounters'], patient_visibility: ['clinical_summary'], ...changes,
  });
  return token;
}

function Wrapper({ children }) {
  useNoteDraftRevocation(drafts.clearPatient);
  const auth = { user: harness.model.user, getAccessToken: harness.bearer, isAuthenticated: true, sessionReady: true };
  return (
    <harness.Wrapper>
      <NoteDraftSession.Provider value={drafts}>
        <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
      </NoteDraftSession.Provider>
    </harness.Wrapper>
  );
}

function enter(target = id, enabled = true, options) {
  const row = renderHook(() => useChronicleIntent(target, enabled, options), { wrapper: Wrapper });
  act(() => row.result.current.onPointerEnter());
  return row;
}

async function warm(response) {
  reply.mockResolvedValueOnce(response);
  const row = enter();
  await waitFor(() => expect(reply).toHaveBeenCalledOnce());
  await waitFor(() => expect(harness.model.client.isFetching()).toBe(0));
  row.unmount();
}

beforeEach(async () => {
  vi.clearAllMocks();
  drafts = createNoteDraftSession();
  harness = await createClockHarness(reply);
  await harness.replaceToken(clinicalToken());
});
afterEach(() => {
  cleanup();
  harness.dispose();
  vi.restoreAllMocks();
});

describe('Chronicle intent and the mounted access decision', () => {
  it.each(['workflow', 'break_glass'])('uses a completed %s read only after a fresh protected 304', async source => {
    await warm(chart(source));
    const [intent] = harness.model.client.getQueryCache().getAll();
    expect(intent.state.data).toBe(true);
    let finish;
    reply.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
    expect(page.result.current.observationQueryKey.slice(0, -1)).toEqual(intent.queryKey);
    expect(reply.mock.calls[1][1].headers['If-None-Match']).toBe(headers.ETag);
    expect(page.result.current.data).toBeUndefined();
    act(() => finish(new Response(null, { status: 304, headers })));
    await waitFor(() => expect(page.result.current.observationCurrent).toBe(true));
    expect(page.result.current.data.access_source).toBe(source);
  });

  it('aborts a pending intent on mount and never admits a late response after access is revoked', async () => {
    let finish;
    reply.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const row = enter();
    await waitFor(() => expect(reply).toHaveBeenCalledOnce());
    row.unmount();
    reply.mockResolvedValueOnce(failure('patient_access_denied'));
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
    expect(reply.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => finish(chart()));
    await waitFor(() => expect(page.result.current.isError).toBe(true));
    expect(page.result.current.data).toBeUndefined();
    expect(page.result.current.observationCurrent).toBe(false);
  });

  it('never treats a completed intent as proof after a patient denial', async () => {
    await warm(chart());
    reply.mockResolvedValueOnce(failure('patient_access_denied'));
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(page.result.current.isError).toBe(true));
    expect(page.result.current.data).toBeUndefined();
    expect(reply).toHaveBeenCalledTimes(2);
  });

  it('keeps a failed speculative request independent of the actual mounted GET', async () => {
    await warm(failure('invalid_session', 401));
    reply.mockResolvedValueOnce(chart());
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(page.result.current.observationCurrent).toBe(true));
    expect(reply).toHaveBeenCalledTimes(2);
  });

  it('partitions the validator by the exact patient and read owner', async () => {
    await warm(chart());
    reply.mockResolvedValueOnce(chart('workflow', other));
    const otherPage = renderHook(() => usePatientChronicleStartup(other), { wrapper: Wrapper });
    await waitFor(() => expect(otherPage.result.current.observationCurrent).toBe(true));
    expect(reply.mock.calls[1][1].headers['If-None-Match']).toBeUndefined();
    otherPage.unmount();
    await harness.replaceToken(clinicalToken({ patient_visibility: ['full_clinical'] }));
    reply.mockResolvedValueOnce(chart());
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(page.result.current.observationCurrent).toBe(true));
    expect(reply.mock.calls[2][1].headers['If-None-Match']).toBeUndefined();
  });

  it('checks all visits for active drafts at dwell and leaves revocation to the protected read', async () => {
    const row = enter();
    drafts.retain({ patientId: id, encounterId: other }, 'current', { form: {} });
    drafts.retain({ patientId: other }, 'other', { form: {} });
    await waitFor(() => expect(preloadCriticalRouteForPath).toHaveBeenCalledOnce());
    expect(reply).not.toHaveBeenCalled();
    expect(drafts.hasPatientDraft(id)).toBe(true);
    row.unmount();
    reply.mockResolvedValueOnce(failure('patient_access_denied'));
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(page.result.current.isError).toBe(true));
    expect(drafts.hasPatientDraft(id)).toBe(false);
    expect(drafts.hasPatientDraft(other)).toBe(true);
  });

  it('does not duplicate a mounted read when navigation wins the race with the timer', async () => {
    enter();
    reply.mockResolvedValueOnce(chart());
    const page = renderHook(() => usePatientChronicleStartup(id), { wrapper: Wrapper });
    await waitFor(() => expect(page.result.current.observationCurrent).toBe(true));
    await waitFor(() => expect(preloadCriticalRouteForPath).toHaveBeenCalledOnce());
    expect(reply).toHaveBeenCalledOnce();
  });

  it('skips data warming during uncertain write recovery', async () => {
    vi.spyOn(recovery, 'getWriteUncertaintySnapshot').mockReturnValue({ entries: [{}] });
    enter();
    await waitFor(() => expect(preloadCriticalRouteForPath).toHaveBeenCalledOnce());
    expect(reply).not.toHaveBeenCalled();
  });

  it('ignores stale rows, malformed targets, profile-only aliases and missing clinical grants', async () => {
    enter(id, false);
    enter('invalid');
    harness.model.user.role = 'lab_technician';
    enter(id, true, { patientAlias: true });
    await new Promise(resolve => setTimeout(resolve, 90));
    expect(preloadCriticalRouteForPath).not.toHaveBeenCalled();
    await harness.replaceToken(clinicalToken({ permissions: ['patient.demographics.view'] }));
    enter();
    await new Promise(resolve => setTimeout(resolve, 90));
    expect(preloadCriticalRouteForPath).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});
