import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '../../api-client';
import { staffApi } from '../staff';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '../v2/client';

vi.mock('../../api-client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
  handleApiError: (error, fallback) => error?.message || fallback,
}));

describe('Rust V2 staff bridge', () => {
  const originalFetch = globalThis.fetch;
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;

  beforeEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    globalThis.fetch = vi.fn();
    __resetV2ApiClientForTests();
    vi.clearAllMocks();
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

  it('loads staff rows through Rust /api/v2 and adapts them for the existing staff page', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'staff-1',
              user_id: 'user-1',
              display_name: 'Ama Mensah',
              email: 'ama@example.test',
              employee_id: 'EMP-001',
              department: 'Nursing',
              position: 'Ward Nurse',
              hire_date: '2026-01-01',
              is_active: true,
              password_change_required: false,
              session_version: 1,
              permission_version: 1,
              practitioner_profile: null,
              created_at: '2026-05-12T08:00:00Z',
            },
          ],
          page: { limit: 25, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.getStaff(
      { page_size: 25, paginated: true },
      { signal: new AbortController().signal },
    );

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff?limit=25',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token-123',
          'X-Facility-Code': 'HMS',
        }),
      }),
    );
    expect(response).toEqual(expect.objectContaining({
      page: 1,
      page_size: 25,
      results: [
        expect.objectContaining({
          id: 'staff-1',
          user_id: 'user-1',
          name: 'Ama Mensah',
          email: 'ama@example.test',
          employee_id: 'EMP-001',
          department: 'Nursing',
          position: 'Ward Nurse',
          is_active: true,
        }),
      ],
    }));
  });

  it('preserves AbortError from Rust staff directory calls', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    globalThis.fetch.mockRejectedValueOnce(abortError);

    await expect(
      staffApi.getStaff({}, { signal: new AbortController().signal }),
    ).rejects.toBe(abortError);
  });

  it('loads staff filter facets through Rust /api/v2', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            departments: [{ value: 'Nursing', label: 'Nursing', count: 12 }],
            positions: [{ value: 'Ward Nurse', label: 'Ward Nurse', count: 8 }],
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.getStaffFilterFacets(
      { is_active: true },
      { signal: new AbortController().signal },
    );

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff/filter-facets?is_active=true',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toEqual({
      departments: [{ value: 'Nursing', label: 'Nursing', count: 12 }],
      positions: [{ value: 'Ward Nurse', label: 'Ward Nurse', count: 8 }],
    });
  });

  it('loads practitioners through Rust /api/v2 and adapts legacy practitioner fields', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'practitioner-1',
              staff_id: 'staff-1',
              user_id: 'user-1',
              display_name: 'Ama Mensah',
              employee_id: 'EMP-001',
              license_number: 'MDC-001',
              specialization: 'General Medicine',
              qualification: 'MBChB',
              is_active: true,
              created_at: '2026-05-12T08:00:00Z',
            },
          ],
          page: { limit: 25, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.getPractitioners({ page_size: 25 }, { signal: new AbortController().signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/practitioners?limit=25',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toEqual([
      expect.objectContaining({
        id: 'practitioner-1',
        staff: 'staff-1',
        name: 'Ama Mensah',
        license_number: 'MDC-001',
        specialization: 'General Medicine',
        user_details: expect.objectContaining({
          first_name: 'Ama',
          last_name: 'Mensah',
        }),
      }),
    ]);
  });

  it('searches practitioners in Rust mode through server-side V2 filters instead of a broad list', async () => {
    const controller = new AbortController();
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'practitioner-1',
              staff_id: 'staff-1',
              user_id: 'user-1',
              display_name: 'Ama Mensah',
              employee_id: 'EMP-001',
              license_number: 'MDC-001',
              specialization: 'General Medicine',
              qualification: 'MBChB',
              is_active: true,
              created_at: '2026-05-12T08:00:00Z',
            },
          ],
          page: { limit: 25, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.searchPractitioners('ama', false, {
      signal: controller.signal,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/practitioners?limit=25&search=ama&is_active=true',
      expect.objectContaining({
        method: 'GET',
        signal: controller.signal,
      }),
    );
    expect(response).toEqual([
      expect.objectContaining({
        id: 'practitioner-1',
        name: 'Ama Mensah',
      }),
    ]);
  });

  it('searches staff in Rust mode through server-side V2 filters instead of a broad list', async () => {
    const controller = new AbortController();
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'staff-1',
              user_id: 'user-1',
              display_name: 'Ama Mensah',
              email: 'ama@example.test',
              employee_id: 'EMP-001',
              department: 'Nursing',
              position: 'Ward Nurse',
              is_active: true,
              practitioner_profile: {
                id: 'practitioner-1',
                license_number: 'MDC-001',
                specialization: 'General Medicine',
                qualification: 'MBChB',
                fhir_practitioner_id: null,
              },
            },
          ],
          page: { limit: 25, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.searchStaff('ama', {
      practitionersOnly: true,
      signal: controller.signal,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff?limit=25&search=ama&is_active=true&practitioners_only=true',
      expect.objectContaining({
        method: 'GET',
        signal: controller.signal,
      }),
    );
    expect(response).toEqual([
      expect.objectContaining({
        id: 'staff-1',
        name: 'Ama Mensah',
        employee_id: 'EMP-001',
      }),
    ]);
  });

  it.each([
    ['clinical', { id: 'practitioner-1' }],
    ['ops', null],
  ])('uses the server staff-kind filter for %s search results', async (staffKind, practitionerProfile) => {
    const { signal } = new AbortController();
    globalThis.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
      data: [{ id: 'staff-1', is_active: true, practitioner_profile: practitionerProfile }],
      page: { limit: 25, has_next: false, next_cursor: null },
    }), { headers: { 'content-type': 'application/json' } }));

    const results = await staffApi.searchStaff('ama', { staffKind, signal });

    const [url, options] = globalThis.fetch.mock.calls[0];
    expect(new URL(url).searchParams.get('staff_kind')).toBe(staffKind);
    expect(options.signal).toBe(signal);
    expect(results).toEqual([expect.objectContaining({ id: 'staff-1' })]);
  });

  it('loads staff detail through the Rust V2 staff detail endpoint', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'staff-1',
            user_id: 'user-1',
            display_name: 'Ama Mensah',
            email: 'ama@example.test',
            employee_id: 'EMP-001',
            department: 'Nursing',
            position: 'Ward Nurse',
            hire_date: '2026-01-01',
            is_active: true,
            password_change_required: false,
            session_version: 1,
            permission_version: 1,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const signal = new AbortController().signal;
    const response = await staffApi.getStaffMember('staff-1', { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff/staff-1',
      expect.objectContaining({ method: 'GET', signal }),
    );
    expect(response).toMatchObject({
      id: 'staff-1',
      name: 'Ama Mensah',
      user_details: {
        first_name: 'Ama',
        last_name: 'Mensah',
        email: 'ama@example.test',
        is_active: true,
      },
    });
  });

  it('creates staff through the Rust V2 staff contract without admin-supplied credentials or employee IDs', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'staff-3',
            user_id: 'user-3',
            display_name: 'Akosua Addo',
            email: 'akosua@example.test',
            employee_id: 'EMP-003',
            department: 'Laboratory',
            position: 'Lab Technician',
            hire_date: '2026-05-01',
            is_active: true,
            password_change_required: true,
            session_version: 1,
            permission_version: 1,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const signal = new AbortController().signal;
    const response = await staffApi.createStaff({
      email: 'akosua@example.test',
      first_name: 'Akosua',
      last_name: 'Addo',
      department: 'Laboratory',
      position: 'Lab Technician',
      hire_date: '2026-05-01',
      employee_id: 'EMP-SHOULD-NOT-SEND',
      temporary_password: 'Temporary123!',
      temp_password: 'AliasTemporary123!',
      password: 'AliasPassword123!',
    }, { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'akosua@example.test',
          display_name: 'Akosua Addo',
          department: 'Laboratory',
          position: 'Lab Technician',
          hire_date: '2026-05-01',
        }),
        signal,
      }),
    );
    expect(response).toMatchObject({
      id: 'staff-3',
      name: 'Akosua Addo',
    });
  });

  it('keeps workspace selection separate from credentials and sends an explicit automatic reset', async () => {
    const result = role => new Response(JSON.stringify({ data: {
      id: 'staff-1', workspace_role: role, practitioner_profile: null,
    } }), { status: 200, headers: { 'content-type': 'application/json' } });
    globalThis.fetch.mockResolvedValueOnce(result('store_keeper'))
      .mockResolvedValueOnce(result(null)).mockResolvedValueOnce(result(null));
    const member = await staffApi.createStaff({ email: 'test@example.test', workspace_role: 'store_keeper' });
    expect(member.workspace_role).toBe('store_keeper');
    expect(member.user_type).toBe('staff');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ workspace_role: 'store_keeper' });
    await staffApi.updateStaff('staff-1', { workspace_role: 'automatic' });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ workspace_role: 'automatic' });
    await staffApi.createStaff({ email: 'other@example.test', workspace_role: 'automatic' });
    expect(JSON.parse(fetch.mock.calls[2][1].body)).not.toHaveProperty('workspace_role');
  });

  it('strips server-managed staff onboarding fields from the legacy fallback payload', async () => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    apiClient.post.mockResolvedValueOnce({ id: 'legacy-staff-1' });

    await staffApi.createStaff({
      email: 'legacy@example.test',
      first_name: 'Legacy',
      last_name: 'Caller',
      employee_id: 'EMP-SHOULD-NOT-SEND',
      temporary_password: 'Temporary123!',
      temp_password: 'AliasTemporary123!',
      password: 'AliasPassword123!',
      department: 'Finance',
      position: 'Clerk',
      hire_date: '2026-05-01',
    });

    expect(apiClient.post).toHaveBeenCalledWith('/users/staff/', expect.objectContaining({
      email: 'legacy@example.test',
      first_name: 'Legacy',
      last_name: 'Caller',
      department: 'Finance',
      position: 'Clerk',
      hire_date: '2026-05-01',
    }));
    expect(apiClient.post.mock.calls[0][1]).not.toMatchObject({
      employee_id: expect.anything(),
      temporary_password: expect.anything(),
      temp_password: expect.anything(),
      password: expect.anything(),
    });
  });

  it('updates staff through the Rust V2 staff contract without legacy fallback', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'staff-1',
            user_id: 'user-1',
            display_name: 'Ama Updated',
            email: 'ama@example.test',
            employee_id: 'EMP-001',
            department: 'Emergency',
            position: 'Charge Nurse',
            hire_date: '2026-01-01',
            is_active: true,
            password_change_required: false,
            session_version: 1,
            permission_version: 1,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.updateStaff('staff-1', {
      first_name: 'Ama',
      last_name: 'Updated',
      department: 'Emergency',
      position: 'Charge Nurse',
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff/staff-1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          display_name: 'Ama Updated',
          department: 'Emergency',
          position: 'Charge Nurse',
        }),
      }),
    );
    expect(response).toMatchObject({
      id: 'staff-1',
      name: 'Ama Updated',
      department: 'Emergency',
      position: 'Charge Nurse',
    });
  });

  it('deactivates staff through the Rust V2 lifecycle endpoint instead of deleting through legacy', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'staff-1',
            user_id: 'user-1',
            display_name: 'Ama Mensah',
            email: 'ama@example.test',
            employee_id: 'EMP-001',
            department: 'Nursing',
            position: 'Ward Nurse',
            hire_date: '2026-01-01',
            is_active: false,
            password_change_required: false,
            session_version: 2,
            permission_version: 2,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const signal = new AbortController().signal;
    const response = await staffApi.deleteStaff('staff-1', { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff/staff-1/deactivate',
      expect.objectContaining({
        method: 'POST',
        body: undefined,
        signal,
      }),
    );
    expect(response).toMatchObject({
      id: 'staff-1',
      is_active: false,
    });
  });

  it('reactivates staff through Rust V2 and returns the mode shape expected by the current UI', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'staff-1',
            user_id: 'user-1',
            display_name: 'Ama Mensah',
            email: 'ama@example.test',
            employee_id: 'EMP-001',
            department: 'Nursing',
            position: 'Ward Nurse',
            hire_date: '2026-01-01',
            is_active: true,
            password_change_required: true,
            session_version: 3,
            permission_version: 3,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const signal = new AbortController().signal;
    const response = await staffApi.reactivateStaff('staff-1', { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff/staff-1/reactivate',
      expect.objectContaining({ method: 'POST', signal }),
    );
    expect(response).toMatchObject({
      mode: 'password_reset',
      staff: {
        id: 'staff-1',
        is_active: true,
      },
    });
  });

  it('resends setup links through the Rust V2 force-password-reset lifecycle endpoint', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'staff-1',
            user_id: 'user-1',
            display_name: 'Ama Mensah',
            email: 'ama@example.test',
            employee_id: 'EMP-001',
            department: 'Nursing',
            position: 'Ward Nurse',
            hire_date: '2026-01-01',
            is_active: true,
            password_change_required: true,
            session_version: 4,
            permission_version: 4,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const signal = new AbortController().signal;
    const response = await staffApi.resendSetupLink('staff-1', { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/staff/staff-1/force-password-reset',
      expect.objectContaining({ method: 'POST', signal }),
    );
    expect(response).toMatchObject({
      mode: 'password_reset',
      staff: {
        id: 'staff-1',
        password_change_required: true,
      },
    });
  });

  it('loads a practitioner detail through the Rust V2 practitioner detail contract without list-and-find fetching', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'practitioner-1',
            staff_id: 'staff-1',
            user_id: 'user-1',
            display_name: 'Ama Mensah',
            employee_id: 'EMP-001',
            license_number: 'MDC-001',
            specialization: 'General Medicine',
            qualification: 'MBChB',
            is_active: true,
            created_at: '2026-05-12T08:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await staffApi.getPractitioner('practitioner-1');

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/admin/practitioners/practitioner-1',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toMatchObject({
      id: 'practitioner-1',
      staff: 'staff-1',
      name: 'Ama Mensah',
      license_number: 'MDC-001',
    });
  });
});
