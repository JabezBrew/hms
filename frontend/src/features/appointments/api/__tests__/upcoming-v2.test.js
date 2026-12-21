import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';

vi.mock('@/lib/auth-storage', () => ({
  getAuthJSON: vi.fn(),
}));

const { getAuthJSON } = await import('@/lib/auth-storage');
const { fetchUpcomingAppointments, fetchAppointmentReminders } = await import('../upcoming');

describe('Rust V2 upcoming appointments helper', () => {
  const originalFetch = globalThis.fetch;
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;

  beforeEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    globalThis.fetch = vi.fn();
    getAuthJSON.mockReturnValue({ role: 'doctor' });
    __resetV2ApiClientForTests();
    configureV2ApiClient({
      getAccessToken: () => 'access-token-123',
      getFacilityCode: () => 'HMS',
    });
  });

  afterEach(() => {
    __resetV2ApiClientForTests();
    vi.clearAllMocks();
    globalThis.window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
    globalThis.fetch = originalFetch;
  });

  it('loads upcoming appointments from the personal Rust V2 summary', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { as_of: '2026-05-12T08:30:00Z', total: 1, appointments: [
            {
              id: 'appointment-1',
              patient_display_name: 'Synthetic Reminder',
              starts_at: '2026-05-12T09:00:00Z',
            },
          ] },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const appointments = await fetchUpcomingAppointments();

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/appointments/upcoming',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token-123',
          'X-Facility-Code': 'HMS',
        }),
      }),
    );
    expect(appointments).toEqual([
      expect.objectContaining({
        id: 'appointment-1',
        patientName: 'Synthetic Reminder',
        startDateTime: '2026-05-12T09:00:00Z',
        status: 'booked',
        type: 'General',
      }),
    ]);
  });

  it('rejects an incomplete or stale response instead of manufacturing a zero badge', async () => {
    globalThis.fetch.mockResolvedValueOnce(Response.json({ data: {
      as_of: '2026-05-12T09:00:00Z', total: 1,
      appointments: [{ id: 'old', starts_at: '2026-03-12T09:00:00Z' }],
    }}));
    await expect(fetchAppointmentReminders({ user: { role: 'doctor' } })).rejects.toThrow(/Invalid upcoming/);
  });

  it('preserves cancellation', async () => {
    const controller = new AbortController();
    globalThis.fetch.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await expect(fetchUpcomingAppointments({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps admin users from fetching clinician appointment reminders', async () => {
    getAuthJSON.mockReturnValue({ role: 'admin' });

    await expect(fetchUpcomingAppointments()).resolves.toEqual([]);

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
