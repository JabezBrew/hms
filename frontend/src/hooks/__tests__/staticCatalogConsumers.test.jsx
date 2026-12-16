import { useQueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appointmentsApi } from '@/features/appointments/api';
import { useAppointmentTypes } from '@/features/appointments/hooks/useAppointmentQueries';
import BookableServiceDirectoryPage from '@/features/appointments/services/BookableServiceDirectoryPage';
import { serviceApi } from '@/features/appointments/services/api';
import { wardsApi } from '@/features/wards/api';
import { useWards } from '@/features/wards/hooks/useWardQueries';
import { systemApi } from '@/shared/api/system';
import { catalogFixture } from '@/tests/staticCatalogFixture';
import { useDeploymentProfile, useSystemCapabilities } from '../useSystemQueries';

let fixture;
const pending = () => new Promise(() => {});
const stored = () => [...fixture.records.values()].map(record => record.value.metadata);
const syntheticId = '25252525-2525-4252-8252-252525252525';
const service = { id: syntheticId, code: 'SYNTHETIC_CODE', name: 'Synthetic service', is_active: true, default_duration_minutes: 30 };
const capabilities = { profile_label: 'Hospital', features: { appointments: true }, facility_code: 'SYNTHETIC', capabilities: { facility_switcher: true } };

beforeEach(() => { fixture = catalogFixture(); });
afterEach(() => {
  cleanup();
  fixture.reset();
  vi.restoreAllMocks();
});

it('uses only ward and bed totals to size a fresh mount while a new live response is pending', async () => {
  const read = vi.spyOn(wardsApi, 'getWards').mockResolvedValueOnce([
    { id: syntheticId, name: 'Synthetic ward', total_beds: 9, occupied_beds: 3 },
    { total_beds: 34, available_beds: 8, patient_id: syntheticId },
  ]).mockImplementation(pending);
  const first = renderHook(() => useWards({ search: undefined }), { wrapper: fixture.wrapper });
  await waitFor(() => expect(stored()).toEqual([{ pageSize: 100, rows: 2, beds: 43 }]));
  first.unmount();

  const fresh = renderHook(() => useWards(), { wrapper: fixture.wrapper });
  await waitFor(() => expect(fresh.result.current.catalogMetadata).toEqual({ pageSize: 100, rows: 2, beds: 43 }));
  expect(read).toHaveBeenCalledTimes(2);
  expect(fresh.result.current.isLoading).toBe(true);
  expect(fresh.result.current.data).toBeUndefined();
  expect(JSON.stringify([...fixture.records.values()])).not.toContain(syntheticId);
});

it.each([{ search: 'synthetic-filter' }, { cursor: 'synthetic-cursor' }, { is_active: true }, { patient: syntheticId }])(
  'keeps noncanonical ward requests out of persistent storage and hides filters in query keys (%#)', async filters => {
    vi.spyOn(wardsApi, 'getWards').mockResolvedValue([{ total_beds: 1 }]);
    const hook = renderHook(() => ({ query: useWards(filters), client: useQueryClient() }), { wrapper: fixture.wrapper });
    await waitFor(() => expect(hook.result.current.query.isSuccess).toBe(true));
    expect(fixture.adapter.getRecord).not.toHaveBeenCalled();
    expect(fixture.adapter.putRecord).not.toHaveBeenCalled();
    const key = hook.result.current.client.getQueryCache().getAll()[0].queryKey;
    expect(JSON.stringify(key)).not.toMatch(/synthetic-filter|synthetic-cursor|25252525|is_active/);
  },
);

it('drops invalid ward geometry instead of coercing text or balancing a negative count', async () => {
  vi.spyOn(wardsApi, 'getWards').mockResolvedValue([{ total_beds: 8 }, { total_beds: -2 }]);
  const hook = renderHook(() => useWards(), { wrapper: fixture.wrapper });
  await waitFor(() => expect(fixture.adapter.deleteRecord).toHaveBeenCalledOnce());
  expect(hook.result.current.isSuccess).toBe(true);
  expect(fixture.adapter.putRecord).not.toHaveBeenCalled();
});

it('isolates the live ward and appointment lists when the current permission version changes', async () => {
  const wardRead = vi.spyOn(wardsApi, 'getWards').mockResolvedValueOnce([{ total_beds: 1 }]).mockImplementation(pending);
  const serviceRead = vi.spyOn(appointmentsApi, 'getAppointmentTypes').mockResolvedValueOnce([service]).mockImplementation(pending);
  const hook = renderHook(() => ({ wards: useWards(), services: useAppointmentTypes() }), { wrapper: fixture.wrapper });
  await waitFor(() => expect(fixture.records.size).toBe(2));
  fixture.user.accessContext.permission_version += 1;
  hook.rerender();
  expect(hook.result.current.wards.data).toBeUndefined();
  expect(hook.result.current.services.data).toBeUndefined();
  expect(hook.result.current.wards.catalogMetadata).toBeNull();
  expect(hook.result.current.services.catalogMetadata).toBeNull();
  expect(wardRead).toHaveBeenCalledTimes(2);
  expect(serviceRead).toHaveBeenCalledTimes(2);
});

it('never restores service choices or reuses the active catalog for the administration directory', async () => {
  vi.spyOn(appointmentsApi, 'getAppointmentTypes').mockResolvedValueOnce([service]).mockImplementation(pending);
  const first = renderHook(() => useAppointmentTypes(), { wrapper: fixture.wrapper });
  await waitFor(() => expect(stored()).toEqual([{ pageSize: 100, rows: 1 }]));
  first.unmount();
  const fresh = renderHook(() => useAppointmentTypes(), { wrapper: fixture.wrapper });
  await waitFor(() => expect(fresh.result.current.catalogMetadata).toEqual({ pageSize: 100, rows: 1 }));
  expect(fresh.result.current.data).toBeUndefined();

  vi.spyOn(serviceApi, 'list').mockResolvedValueOnce({
    data: [service], page: { has_next: true, next_cursor: 'synthetic-cursor' },
  }).mockResolvedValue({ data: [], page: { has_next: false } });
  render(<MemoryRouter><BookableServiceDirectoryPage /></MemoryRouter>, { wrapper: fixture.wrapper });
  await waitFor(() => expect(stored()).toEqual([{ pageSize: 100, rows: 1 }, { pageSize: 25, rows: 1 }]));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByText('No services on this page');
  fireEvent.change(screen.getByLabelText('Find a service by name or code'), { target: { value: 'synthetic-search' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search services' }));
  await screen.findByText('No services on this page');
  expect(serviceApi.list).toHaveBeenCalledTimes(3);
  expect(fixture.adapter.putRecord).toHaveBeenCalledTimes(2);
  expect(JSON.stringify([...fixture.records.values()])).not.toMatch(/synthetic-search|synthetic-cursor|SYNTHETIC_CODE|Synthetic service|25252525/);
});

it('previews just an approved profile label and masks it immediately after authorization changes', async () => {
  const read = vi.spyOn(systemApi, 'getDeploymentCapabilities').mockResolvedValueOnce(capabilities).mockImplementation(pending);
  const first = renderHook(() => useDeploymentProfile(), { wrapper: fixture.wrapper });
  await waitFor(() => expect(stored()).toEqual([{ profileLabel: 'Hospital' }]));
  first.unmount();

  const fresh = renderHook(() => ({ profile: useDeploymentProfile(), guard: useSystemCapabilities() }), { wrapper: fixture.wrapper });
  await waitFor(() => expect(fresh.result.current.profile.catalogMetadata).toEqual({ profileLabel: 'Hospital' }));
  expect(fresh.result.current.profile.data).toBeUndefined();
  expect(fresh.result.current.guard.data).toBeUndefined();
  expect(fresh.result.current.guard.catalogMetadata).toBeUndefined();
  fixture.user.adminAccess.capabilities = [];
  fresh.rerender();
  expect(fresh.result.current.profile.admissionDenied).toBe(true);
  expect(fresh.result.current.profile.catalogMetadata).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it('refreshes a completed sidebar query before showing capabilities or writing the settings preview', async () => {
  let finish;
  const read = vi.spyOn(systemApi, 'getDeploymentCapabilities').mockResolvedValueOnce(capabilities)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  function Sidebar() {
    const query = useSystemCapabilities();
    return <span>{query.data?.profile_label}</span>;
  }
  function Settings() {
    const query = useDeploymentProfile();
    return <output>{query.data?.profile_label || (query.isLoading ? 'Checking' : 'Unavailable')}</output>;
  }
  const view = render(<><Sidebar /></>, { wrapper: fixture.wrapper });
  await screen.findByText('Hospital');
  expect(stored()).toEqual([]);
  view.rerender(<><Sidebar /><Settings /></>);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('status')).toHaveTextContent('Checking');
  await act(async () => finish({ ...capabilities, profile_label: 'District Hospital' }));
  await waitFor(() => expect(stored()).toEqual([{ profileLabel: 'District Hospital' }]));
  expect(screen.getByRole('status')).toHaveTextContent('District Hospital');
});

it('rejects arbitrary profile labels while allowing the current authorized read', async () => {
  vi.spyOn(systemApi, 'getDeploymentCapabilities').mockResolvedValue({ ...capabilities, profile_label: 'Synthetic private text' });
  const hook = renderHook(() => useDeploymentProfile(), { wrapper: fixture.wrapper });
  await waitFor(() => expect(fixture.adapter.deleteRecord).toHaveBeenCalledOnce());
  expect(hook.result.current.isSuccess).toBe(true);
  expect(fixture.adapter.putRecord).not.toHaveBeenCalled();
});
