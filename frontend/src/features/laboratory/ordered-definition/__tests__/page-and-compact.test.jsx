// UNRUN actual-page/adapter/normalizer/component controls using genuine context
// and observed clock fixtures. HTTP is synthetic, never native acceptance.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import LabResultsPage from '@/features/laboratory/pages/LabResultsPage';
import { patientsApi } from '@/features/patients/api';
import { useChronicleSidebarData } from '@/features/patients/chronicle/useChronicleSidebarData';
import { LabResultsSection } from '@/components/chronicle/ClinicalSummarySidebar';
import MobileWorkspaceContextDock from '@/features/patients/components/MobileWorkspaceContextDock';
import { createClockHarness, json } from './clockHarness';
import { captured, unknown, ids, result } from './fixtures';

let harness, listReads, detailReads, malformedTarget, summaryDefinition;
beforeEach(async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: false, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() }));
  listReads = 0; detailReads = 0; malformedTarget = false; summaryDefinition = captured({ name: '' });
  harness = await createClockHarness((url, options) => {
    const address = new URL(url);
    if (options.method !== 'GET') throw new Error('Unexpected synthetic business write');
    if (address.pathname.endsWith('/laboratory/results')) { listReads += 1; return json([result()], { limit: 25, has_next: false, next_cursor: null }); }
    if (address.pathname.endsWith(`/laboratory/results/${ids[3]}`)) {
      detailReads += 1; const value = result(); if (malformedTarget && detailReads === 1) delete value.ordered_definition;
      return json(value);
    }
    if (address.pathname.endsWith('/chronicle')) return json({ patient: { id: ids[1], patient_code: 'SYNTHETIC-28', display_name: 'Synthetic patient' }, active_context: {},
      lab_results: [result(summaryDefinition)], summaries: { labs: [result(summaryDefinition)] }, timeline: { data: [], page: { limit: 20, has_next: false, next_cursor: null } } });
    throw new Error('Unexpected synthetic route category');
  });
});
afterEach(() => { cleanup(); harness.dispose(); vi.restoreAllMocks(); });
function Page({ target = true }) {
  return <harness.Wrapper><HelmetProvider><MemoryRouter initialEntries={[`/laboratory/results${target ? `?result=${ids[3]}` : ''}`]}><BreadcrumbProvider><LabResultsPage /></BreadcrumbProvider></MemoryRouter></HelmetProvider></harness.Wrapper>;
}
it('retries the actual failed target detail and list, then recovers the linked current result', async () => {
  malformedTarget = true; render(<Page />);
  await screen.findByRole('button', { name: 'Refresh records' });
  expect(detailReads).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh records' }));
  await screen.findByText('Selected result');
  expect(detailReads).toBe(2); expect(listReads).toBeGreaterThanOrEqual(2);
  expect(screen.queryByRole('button', { name: 'Refresh records' })).not.toBeInTheDocument();
});
it('clears actual copied expanded-result state and re-reads when policy changes with the same user and transport', async () => {
  const view = render(<Page target={false} />);
  await screen.findByRole('button', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  await screen.findAllByRole('button', { name: /Hide/ });
  const readsBefore = listReads;
  await act(async () => { await harness.updatePolicy({ policy_version: 2 }); });
  view.rerender(<Page target={false} />);
  await waitFor(() => expect(listReads).toBeGreaterThan(readsBefore));
  await screen.findByRole('button', { name: 'Details' });
  expect(screen.queryByRole('button', { name: /Hide/ })).not.toBeInTheDocument();
  expect(harness.fetchMock.mock.calls.filter(([, options]) => options.method !== 'GET')).toHaveLength(0);
});
it.each(['captured blank', 'unknown current label'])('carries %s through the actual Chronicle adapter and sidebar normalizer into both compact renderers', async kind => {
  summaryDefinition = kind === 'captured blank' ? captured({ name: '' }) : unknown();
  const startup = await patientsApi.getPatientChronicleStartup(ids[1]);
  const normalized = renderHook(() => useChronicleSidebarData({ chronicleContext: startup, patient: startup.patient }));
  const labs = normalized.result.current.labResults; expect(labs).toHaveLength(1);
  const view = render(<><LabResultsSection results={labs} /><MobileWorkspaceContextDock activeWorkspace="labs" context={{ patientName: 'Synthetic patient', labs }} /></>);
  fireEvent.click(screen.getByRole('button', { name: 'Context' }));
  const mobile = within(screen.getByRole('dialog'));
  if (kind === 'captured blank') {
    expect(labs[0].name).toBe('');
    expect(screen.getAllByText('Blank text')).toHaveLength(2);
    expect(mobile.getByText('Blank text')).toBeInTheDocument();
    expect(screen.queryByText('Lab result')).not.toBeInTheDocument();
  } else {
    expect(screen.getAllByText('Historical definition not recorded')).toHaveLength(2);
    expect(mobile.getByText('Current label: Synthetic current label')).toBeInTheDocument();
  }
  view.unmount(); normalized.unmount();
});
