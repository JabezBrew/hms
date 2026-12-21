import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dashboardsApi } from '../dashboards';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '../v2/client';

describe('Rust V2 dashboard bridge', () => {
  const originalFetch = globalThis.fetch;
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;

  beforeEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    globalThis.fetch = vi.fn();
    __resetV2ApiClientForTests();
    configureV2ApiClient({
      getAccessToken: () => 'access-token-123',
      getFacilityCode: () => 'HMS',
    });
  });

  afterEach(() => {
    __resetV2ApiClientForTests();
    globalThis.window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
    globalThis.fetch = originalFetch;
  });

  function mockSnapshot() {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'snapshot-1',
            deployment_profile: 'hospital',
            generated_at: '2026-05-12T03:26:23Z',
            metrics: [
              {
                key: 'active_patients',
                label: 'Active Patients',
                value: 12,
                feature: 'patients',
                permission: 'patient.demographics.view',
              },
              {
                key: 'waiting_visits',
                label: 'Waiting Visits',
                value: 3,
                feature: 'appointments',
                permission: 'appointment.view',
              },
              {
                key: 'open_invoices',
                label: 'Open Invoices',
                value: 2,
                feature: 'billing',
                permission: 'billing.view',
              },
            ],
            navigation: { groups: [] },
          },
          meta: {
            generated_at: '2026-05-12T03:26:23Z',
            is_stale: false,
            refresh_queued: false,
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );
  }

  it('adapts the Rust dashboard snapshot for the admin v2 dashboard surface', async () => {
    mockSnapshot();

    const response = await dashboardsApi.getAdminDashboardV2({ window: 'today' });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/dashboards/snapshot',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token-123',
          'X-Facility-Code': 'HMS',
        }),
      }),
    );
    expect(response).toEqual({
      metrics: [
        expect.objectContaining({ key: 'active_patients', label: 'Active Patients', value: 12 }),
        expect.objectContaining({ key: 'waiting_visits', label: 'Waiting Visits', value: 3 }),
        expect.objectContaining({ key: 'open_invoices', label: 'Open Invoices', value: 2 }),
      ],
      meta: {
        deployment_profile: 'hospital',
        generated_at: '2026-05-12T03:26:23Z',
        stale: false,
        refresh_queued: false,
      },
    });
  });

  it('retains approved admin counts only, even if a response includes sensitive extra fields', async () => {
    const privateValue = 'SYNTHETIC-PRIVATE';
    const reply = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
    globalThis.fetch.mockResolvedValueOnce(reply({
      metrics: [
        { key: 'waiting_visits', value: 4, label: privateValue, patient: privateValue },
        { key: 'unrecognized', value: 1, label: privateValue },
      ],
      navigation: { href: privateValue }, alerts_top: [{ patient: privateValue }],
    })).mockResolvedValueOnce(reply({
      summary: { ward_count: 1, high_occupancy_wards: 0, patient: privateValue },
      wards: [{ ward_id: 'ward-1', ward_name: 'Ward A', occupied_beds: 4, patients: [privateValue] }],
    }));
    const summary = await dashboardsApi.getAdminDashboardV2();
    const capacity = await dashboardsApi.getAdminDashboardV2Capacity();
    expect(summary.metrics).toEqual([{ key: 'waiting_visits', label: 'Waiting Visits', value: 4 }]);
    expect(capacity.wards[0]).toMatchObject({ ward_name: 'Ward A', occupied_beds: 4 });
    expect(JSON.stringify([summary, capacity])).not.toContain(privateValue);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps workforce and compliance details absent in Rust mode', async () => {
    await expect(dashboardsApi.getAdminDashboardV2Workforce()).resolves.toBeNull();
    await expect(dashboardsApi.getAdminDashboardV2Compliance()).resolves.toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('keeps null projection freshness timestamps when the Rust snapshot is a queued miss', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: '00000000-0000-0000-0000-000000000000',
            deployment_profile: 'hospital',
            generated_at: '1970-01-01T00:00:00Z',
            metrics: [],
            navigation: { groups: [] },
          },
          meta: {
            generated_at: null,
            is_stale: true,
            refresh_queued: true,
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await dashboardsApi.getAdminDashboardV2({ window: 'today' });

    expect(response.meta).toMatchObject({
      generated_at: null,
      stale: true,
      refresh_queued: true,
    });
  });

  it('adapts the Rust dashboard snapshot for the my-work dashboard surface', async () => {
    mockSnapshot();

    const response = await dashboardsApi.getMyWorkDashboard({ date: '2026-05-12' });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/dashboards/snapshot',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toEqual(expect.objectContaining({
      date: '2026-05-12',
      current_patient: null,
      upcoming: [],
      completed: [],
      metrics: expect.arrayContaining([expect.objectContaining({ key: 'waiting_visits', value: 3 })]),
    }));
  });

  it('loads clinic schedule data from a date-filtered Rust appointment list', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'appointment-1',
              patient_id: 'patient-1',
              patient_code: 'MRN-001',
              patient_display_name: 'Ama Mensah',
              starts_at: '2026-05-12T09:00:00Z',
              ends_at: '2026-05-12T09:30:00Z',
              status: 'scheduled',
              created_at: '2026-05-11T09:00:00Z',
            },
            {
              id: 'appointment-2',
              patient_id: 'patient-2',
              patient_code: 'MRN-002',
              patient_display_name: 'Kojo Mensah',
              starts_at: '2026-05-12T10:00:00Z',
              ends_at: '2026-05-12T10:30:00Z',
              status: 'completed',
              created_at: '2026-05-11T10:00:00Z',
            },
          ],
          page: { limit: 50, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await dashboardsApi.getClinicSchedule({ date: '2026-05-12' });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/appointments?date=2026-05-12&limit=50',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toEqual(expect.objectContaining({
      date: '2026-05-12',
      appointments: [
        expect.objectContaining({
          id: 'appointment-1',
          patient_id: 'patient-1',
          patient_name: 'Ama Mensah',
          start_time: '2026-05-12T09:00:00Z',
        }),
        expect.objectContaining({
          id: 'appointment-2',
          status: 'completed',
        }),
      ],
      upcoming: [expect.objectContaining({ id: 'appointment-1' })],
      completed: [expect.objectContaining({ id: 'appointment-2' })],
    }));
  });

  it('loads admin capacity details from the Rust capacity summary endpoint', async () => {
    const abortController = new AbortController();
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            summary: {
              ward_count: 2,
              high_occupancy_wards: 1,
            },
            wait_time: {
              median_minutes: 0,
              p95_minutes: 0,
            },
            wards: [
              {
                ward_id: 'ward-1',
                ward_name: 'Surgical Ward',
                total_beds: 10,
                occupied_beds: 9,
                available_beds: 1,
                occupancy_pct: 90,
              },
            ],
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await dashboardsApi.getAdminDashboardV2Capacity(
      { window: 'today' },
      { signal: abortController.signal },
    );

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/dashboards/admin-v2/capacity?limit=8',
      expect.objectContaining({
        method: 'GET',
        signal: abortController.signal,
      }),
    );
    expect(response).toEqual(expect.objectContaining({
      summary: {
        ward_count: 2,
        high_occupancy_wards: 1,
      },
      wards: [
        expect.objectContaining({
          ward_id: 'ward-1',
          occupancy_pct: 90,
        }),
      ],
    }));
  });

  it('withholds the unsupported inpatient dashboard before making protected requests', async () => {
    await expect(dashboardsApi.getInpatientDashboard({ signal: new AbortController().signal }))
      .rejects.toThrow('The inpatient dashboard is unavailable in Rust V2');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('builds the receptionist dashboard from bounded Rust appointments, patients, and billing summary', async () => {
    globalThis.fetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'appointment-1',
                patient_id: 'patient-1',
                patient_code: 'MRN-001',
                patient_display_name: 'Ama Mensah',
                practitioner_display_name: 'Dr Mensah',
                starts_at: '2026-05-12T09:00:00Z',
                ends_at: '2026-05-12T09:30:00Z',
                status: 'scheduled',
              },
              {
                id: 'appointment-2',
                patient_id: 'patient-2',
                patient_code: 'MRN-002',
                patient_display_name: 'Kojo Mensah',
                practitioner_display_name: 'Dr Mensah',
                starts_at: '2026-05-12T10:00:00Z',
                ends_at: '2026-05-12T10:30:00Z',
                status: 'checked_in',
              },
            ],
            page: { limit: 50, has_next: false, next_cursor: null },
            meta: {},
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'patient-1',
                patient_code: 'MRN-001',
                display_name: 'Ama Mensah',
                status: 'active',
                created_at: '2026-05-12T06:00:00Z',
              },
            ],
            page: { limit: 10, has_next: false, next_cursor: null },
            meta: {},
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              outstanding_invoices: 4,
            },
            meta: {},
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const response = await dashboardsApi.getReceptionistDashboard({
      date: '2026-05-12', reads: { appointments: true, patients: true, billing: true },
    });

    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      1,
      'http://localhost:8080/api/v2/appointments?date=2026-05-12&limit=50',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      2,
      'http://localhost:8080/api/v2/patients?limit=10&status=active',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      3,
      'http://localhost:8080/api/v2/billing/dashboard-summary',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toEqual(expect.objectContaining({
      check_in_queue: [expect.objectContaining({ id: 'appointment-1', patient_name: 'Ama Mensah' })],
      recent_registrations: [expect.objectContaining({ id: 'patient-1', full_name: 'Ama Mensah' })],
      todays_appointments: [
        expect.objectContaining({ id: 'appointment-1' }),
        expect.objectContaining({ id: 'appointment-2' }),
      ],
      stats: {
        todays_appointments_count: 2,
        checked_in_count: 1,
        pending_payments_count: 4,
      },
    }));
  });

  it('skips unauthorized reception services even when the facility has all services', async () => {
    await dashboardsApi.getReceptionistDashboard();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    globalThis.fetch.mockResolvedValueOnce(Response.json({ data: [], meta: {} }));
    const response = await dashboardsApi.getReceptionistDashboard({ reads: { appointments: true } });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining('/appointments?'), expect.anything());
    expect(response.stats.pending_payments_count).toBeNull();
  });

  it('preserves AbortError from Rust V2 dashboard reads', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    globalThis.fetch.mockRejectedValue(abortError);

    await expect(dashboardsApi.getReceptionistDashboard({ reads: { appointments: true }, signal: new AbortController().signal })).rejects.toBe(abortError);
    await expect(dashboardsApi.getMyWorkDashboard({ signal: new AbortController().signal })).rejects.toBe(abortError);
    await expect(dashboardsApi.getClinicSchedule({ signal: new AbortController().signal })).rejects.toBe(abortError);
    await expect(
      dashboardsApi.getAdminDashboardV2({}, { signal: new AbortController().signal }),
    ).rejects.toBe(abortError);
    await expect(
      dashboardsApi.getAdminDashboardV2Capacity({}, { signal: new AbortController().signal }),
    ).rejects.toBe(abortError);
  });
});
