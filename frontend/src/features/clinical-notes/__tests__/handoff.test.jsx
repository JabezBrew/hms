import { Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { encounterRoutes } from '@/features/encounters/routes';
import CreateClinicalNotePage from '../pages/CreateClinicalNotePage';
import { actorId, encounterId, patientId, json, time } from './fixtures';

const originalFetch = globalThis.fetch;
const runtime = window.__HMS_RUNTIME_CONFIG__;
const workspace = encounterRoutes.find(route => route.path === '/encounters/:id/workspace');
const WorkspaceLink = workspace.component;

function Destination() {
  const location = useLocation();
  return <p>Chronicle destination: {location.pathname}{location.search}</p>;
}

function mount(target, id = encounterId) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <AuthContext.Provider value={{ user: { id: actorId } }}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/encounters/${id}/${target}?action=invalid&title=discard`]}>
          <Suspense fallback={null}>
            <Routes>
              <Route path="/encounters/:id/clinical-notes" element={<CreateClinicalNotePage />} />
              <Route path={workspace.path} element={<WorkspaceLink {...workspace.props} />} />
              <Route path="/patients/:id/chronicle" element={<Destination />} />
            </Routes>
          </Suspense>
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>
  );
}

beforeEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic-token', getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  globalThis.fetch = vi.fn();
});
afterEach(() => {
  __resetV2ApiClientForTests();
  globalThis.fetch = originalFetch;
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it.each([
  ['clinical-notes', 'in_progress', '&action=add_note'],
  ['clinical-notes', 'completed', ''],
  ['workspace', 'in_progress', ''],
  ['workspace', 'completed', ''],
])('hands %s for a confirmed %s encounter to Chronicle', async (target, status, action) => {
  globalThis.fetch.mockResolvedValue(json({ data: { id: encounterId, patient_id: patientId, status, encounter_type: 'outpatient', started_at: time } }));
  mount(target);
  const destination = await screen.findByText(/Chronicle destination:/);
  expect(destination.textContent).toBe(`Chronicle destination: /patients/${patientId}/chronicle?visit=${encounterId}${action}`);
  expect(screen.queryByRole('button', { name: /Save|Complete Note/ })).not.toBeInTheDocument();
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  expect(globalThis.fetch.mock.calls[0][0]).toContain(`/encounters/${encounterId}`);
});

it.each(['workspace', 'clinical-notes'])('does not open %s after a denied read', async target => {
  globalThis.fetch.mockResolvedValue(json({ error: { code: 'patient_access_denied' } }, 403));
  mount(target);
  await screen.findByText('Encounter unavailable');
  expect(screen.queryByText(/Chronicle destination:/)).not.toBeInTheDocument();
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

it('refuses to open a chart for a different encounter', async () => {
  globalThis.fetch.mockResolvedValue(json({ data: { id: actorId, patient_id: patientId, status: 'in_progress' } }));
  mount('workspace');
  await screen.findByText('Patient context unavailable');
  expect(screen.queryByText(/Chronicle destination:/)).not.toBeInTheDocument();
});

it('rejects malformed encounter links before any request', async () => {
  mount('workspace', 'invalid');
  await screen.findByText('Invalid encounter link');
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
