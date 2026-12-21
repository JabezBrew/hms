import { act, renderHook, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EncounterList } from './EncounterList';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { useEncounterListController } from './useEncounterListController';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const actor = {
  adminAccess: { capabilities: ['patient.demographics.view', 'encounter.view'] },
  accessContext: { patient_visibility: ['demographics'] },
};
const list = vi.fn(() => ({}));
let emergencyEncountersEnabled;

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor }) }));
vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({ hasFeatureMap: true, emergencyEncountersEnabled, outpatientEncountersEnabled: true }),
}));
vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({
  useEncounters: (...args) => list(...args),
}));

afterEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  list.mockClear();
});

it.each([
  ['emergency', true, 'nursing', 'outpatient'],
  ['triage', false, 'emergency', 'outpatient'],
  ['all', true, 'nursing', 'outpatient'],
  ['emergency', true, 'emergency', 'emergency'],
  ['triage', true, 'emergency', 'triage'],
])('scopes the %s tab before fetching with emergency enabled %s and grant %s', (tab, enabled, grant, expected) => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  emergencyEncountersEnabled = enabled;
  actor.accessContext.features = ['encounters', grant];
  const initialEntries = [{
    pathname: '/encounters',
    search: `?tab=${tab}`,
    state: { 'encounters:listTable': { filters: { type: 'emergency' } } },
  }];
  const { result } = renderHook(useEncounterListController, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>,
  });
  expect(result.current.activeTab).toBe(expected);
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ encounter_type: expected }), { enabled: true });
  expect(list.mock.calls.every(([query]) => query.encounter_type === expected)).toBe(true);
  if (expected === 'outpatient') {
    expect(result.current.visibleTabs.map(item => item.value)).toEqual(['outpatient']);
    expect(result.current.typeOptions.map(([key]) => key)).toEqual(['all', 'outpatient']);
  }
});

it('keeps tabs, type filtering and paging in sync with pointer and keyboard changes', async () => {
  const user = userEvent.setup();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  emergencyEncountersEnabled = true;
  actor.accessContext.features = ['encounters', 'emergency'];
  render(
    <MemoryRouter initialEntries={[{
      pathname: '/encounters',
      search: '?tab=emergency&page=2',
      state: { 'encounters:listTable': { currentPage: 2 } },
    }]}>
      <EncounterList />
    </MemoryRouter>,
  );
  const lastRequest = () => list.mock.calls.at(-1)[0];
  expect(lastRequest()).toMatchObject({ encounter_type: 'emergency', page: 2 });
  await user.click(screen.getByRole('tab', { name: 'Triage' }));
  expect(lastRequest()).toMatchObject({ encounter_type: 'triage', page: 1 });
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('tab', { name: 'Emergency' })).toHaveAttribute('aria-selected', 'true');
  expect(lastRequest().encounter_type).toBe('emergency');
  await user.click(screen.getByRole('button', { name: 'Filters' }));
  const selector = screen.getByRole('combobox', { name: 'Type' });
  expect(selector).toHaveTextContent('Emergency');
  selector.focus();
  await user.keyboard('{ArrowDown}');
  await user.click(await screen.findByRole('option', { name: 'Outpatient' }));
  expect(lastRequest().encounter_type).toBe('outpatient');
  expect(screen.getByRole('tab', { name: 'Outpatient' })).toHaveAttribute('aria-selected', 'true');
  await user.click(screen.getByRole('button', { name: 'Clear All' }));
  expect(lastRequest()).not.toHaveProperty('encounter_type');
  expect(screen.getByRole('tab', { name: 'All Encounters' })).toHaveAttribute('aria-selected', 'true');
  expect(selector).toHaveTextContent('All types');
});

it('debounces private filters without copying terms or private cursor positions to routing state', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  emergencyEncountersEnabled = true;
  actor.accessContext.features = ['encounters', 'emergency'];
  const { result } = renderHook(() => ({
    list: useEncounterListController(),
    location: useLocation(),
  }), {
    wrapper: ({ children }) => <MemoryRouter initialEntries={['/encounters']}>{children}</MemoryRouter>,
  });
  act(() => result.current.list.handleFilterChange('patient', 'sample-patient'));
  expect(list.mock.calls.at(-1)[1].enabled).toBe(false);
  act(() => result.current.list.handleFilterChange('practitioner', 'sample-practitioner'));
  act(() => result.current.list.handleTabChange('emergency'));
  await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({
    patient_search: 'sample-patient',
    practitioner_search: 'sample-practitioner',
    encounter_type: 'emergency',
  }), { enabled: true }));
  expect(JSON.stringify(result.current.location)).not.toContain('sample-');
  expect(result.current.location.search).toBe('?tab=emergency');
});

it('closes the date picker and applies the selected calendar day without losing the active type', async () => {
  const user = userEvent.setup();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  emergencyEncountersEnabled = true;
  actor.accessContext.features = ['encounters', 'emergency'];
  render(
    <MemoryRouter initialEntries={['/encounters?tab=emergency']}>
      <EncounterList />
    </MemoryRouter>,
  );
  await user.click(screen.getByRole('button', { name: 'Filters' }));
  await user.click(screen.getByLabelText('Date'));
  await user.click(await screen.findByText('15'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(list.mock.calls.at(-1)[0]).toMatchObject({
    date: expect.stringMatching(/^\d{4}-\d{2}-15$/),
    encounter_type: 'emergency',
  });
});
