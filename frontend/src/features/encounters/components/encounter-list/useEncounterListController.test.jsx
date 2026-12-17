import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
