import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { authApi } from '../auth';
import { __resetV2ApiClientForTests, configureV2ApiClient } from '../v2/client';
import { fixtureClock, json, jwtFor, token } from '@/features/auth/__tests__/fixtures';

// Complete current wire fixtures remain synthetic. The actual auth adapter
// validates each response; this helper does not manufacture response provenance.
const loginToken = (permissions = ['patient.demographics.view']) => {
  const raw = token(null, { email: 'owner@hms.local', display_name: 'HMS Owner', permissions, features: ['patient_chronicle'], patient_visibility: ['demographics'] });
  const issued = Date.now(); const second = Math.floor(issued / 1000);
  raw.access_token = jwtFor(raw, { iat: second, exp: second + 600, auth_time: second - 5 });
  raw.user.auth_security.auth_clock = fixtureClock(issued, raw.access_token);
  return raw;
};

describe('Rust V2 auth bridge', () => {
  const originalFetch = globalThis.fetch;
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;

  beforeEach(() => {
    vi.stubEnv('VITE_DEFAULT_FACILITY_CODE', '');
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
      defaultFacilityCode: 'HMS',
    };
    globalThis.fetch = vi.fn();
    __resetV2ApiClientForTests();
  });

  afterEach(() => {
    __resetV2ApiClientForTests();
    vi.unstubAllEnvs();
    globalThis.window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
    globalThis.fetch = originalFetch;
  });

  it.each([
    [['system.deployment_capabilities.view'], 'staff'],
    [['patient.demographics.view'], 'staff'],
    [['system.deployment_capabilities.view', 'appointment.view', 'patient.demographics.view'], 'receptionist'],
    [['appointment.manage', 'patient.create', 'encounter.view'], 'receptionist'],
    [['patient.demographics.view', 'appointment.view', 'clinical_documentation.view'], 'staff'],
    [['patient.demographics.view', 'appointment.view', 'encounter.manage'], 'doctor'],
    [['admin.staff.manage', 'system.deployment_capabilities.view'], 'admin'],
    [['admin.authority.manage', 'billing.view'], 'admin'],
    [['admin.feature_entitlements.manage'], 'admin'],
    [['system.ops.view'], 'admin'],
    [['nursing.task.manage', 'system.deployment_capabilities.view'], 'nurse'],
    [['nursing.task.manage', 'clinical_documentation.view', 'appointment.view', 'patient.demographics.view'], 'nurse'],
    [['pharmacy.dispense', 'inventory.manage'], 'pharmacist'],
    [['inventory.view'], 'store_keeper'],
    [['inventory.manage', 'patient.demographics.view'], 'store_keeper'],
    [['inventory.item.manage', 'system.deployment_capabilities.view'], 'staff'],
    [['billing.view', 'patient.demographics.view'], 'billing'],
    [['billing.manage', 'nhis.claim.manage'], 'billing'],
    [['laboratory.order.manage', 'patient.demographics.view', 'clinical_documentation.manage'], 'doctor'],
    [['encounter.manage', 'laboratory.order.manage'], 'doctor'],
    [['encounter.manage', 'nursing.task.manage'], 'doctor'],
    [['patient.demographics.view', 'laboratory.order.manage'], 'lab_technician'],
    [['laboratory.result.verify', 'laboratory.order.manage'], 'lab_technician'],
    [['laboratory.result.verify', 'clinical_documentation.manage', 'laboratory.order.manage'], 'doctor'],
    [['nursing.task.manage', 'clinical_documentation.manage', 'laboratory.order.manage'], 'doctor'],
    [['admin.staff.manage', 'encounter.manage', 'laboratory.order.manage'], 'admin'],
  ])('infers the UI role while preserving the supplied permissions: %j → %s', async (permissions, expectedRole) => {
    fetch.mockResolvedValueOnce(json(loginToken(permissions)));
    const response = await authApi.login('synthetic@example.test', 'Synthetic current password');
    expect(response.user.user_type).toBe(expectedRole);
    expect(response.user.admin_access.capabilities).toEqual(permissions);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(['admin', 'doctor', 'nurse', 'receptionist', 'lab_technician', 'pharmacist', 'store_keeper', 'billing'])(
    'keeps the assigned %s workspace at sign-in and profile read with identical multi-department grants',
    async role => {
      const permissions = [
        'admin.staff.manage', 'dashboard.view', 'patient.demographics.view', 'appointment.view',
        'encounter.manage', 'clinical_documentation.view', 'clinical_documentation.manage',
        'nursing.task.manage', 'laboratory.result.verify', 'pharmacy.dispense', 'inventory.view', 'billing.view',
      ];
      const raw = loginToken(permissions);
      raw.user.role = role;
      fetch.mockResolvedValueOnce(json(raw)).mockResolvedValueOnce(json(raw.user));
      const login = await authApi.login('synthetic@example.test', 'Synthetic current password');
      configureV2ApiClient({ getAccessToken: () => login.access, getFacilityCode: () => login.user.facility_code });
      const profile = await authApi.getProfile();
      for (const user of [login.user, profile]) {
        expect(user.user_type).toBe(role);
        expect(user.admin_access.capabilities).toEqual(permissions);
      }
      expect(login.access_context.permissions).toEqual(permissions);
      expect(profile.permissions).toEqual(permissions);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each([null, 'automatic', 'unknown', 'admin', 'nurse ', { name: 'nurse' }])(
    'falls back to current grants for unassigned, invalid or unauthorized admin role %j',
    async role => {
      const raw = loginToken(['inventory.view']);
      raw.user.role = role;
      fetch.mockResolvedValueOnce(json(raw));
      const login = await authApi.login('synthetic@example.test', 'Synthetic current password');
      expect(login.user.user_type).toBe('store_keeper');
      expect(login.user.admin_access.capabilities).toEqual(['inventory.view']);
    },
  );

  it.each(['role', 'user_type'])('respects an explicit clinic nurse %s when grants overlap', async key => {
    const permissions = ['patient.demographics.view', 'appointment.view', 'clinical_documentation.manage'];
    const raw = loginToken(permissions);
    raw.user[key] = 'nurse';
    raw.user.active_profile = 'clinic';
    raw.user.features = ['patients', 'appointments', 'encounters'];
    raw.access_token = jwtFor(raw);
    raw.user.auth_security.auth_clock = fixtureClock(Date.now(), raw.access_token);
    fetch.mockResolvedValueOnce(json(raw));
    const response = await authApi.login('synthetic@example.test', 'Synthetic current password');
    expect(response.user.user_type).toBe('nurse');
    expect(response.user.admin_access.capabilities).toEqual(permissions);
  });
  it('logs in through /api/v2 and adapts the Rust envelope to the existing auth context shape', async () => {
    const raw = loginToken(['system.deployment_capabilities.view', 'patient.demographics.view']);
    globalThis.fetch.mockResolvedValueOnce(json(raw));
    const signal = new AbortController().signal;
    const response = await authApi.login('owner@hms.local', 'secret-password', { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/auth/login',
      expect.objectContaining({
        method: 'POST', credentials: 'include',
        body: JSON.stringify({ email: 'owner@hms.local', password: 'secret-password' }),
        signal,
      }),
    );
    expect(response).toMatchObject({
      access: raw.access_token,
      session_idle_expires_at: raw.session_idle_expires_at,
      session_absolute_expires_at: raw.session_absolute_expires_at,
      user: {
        id: raw.user.id, email: 'owner@hms.local', user_type: 'staff',
        first_name: 'HMS', last_name: 'Owner', facility_code: 'HMS',
        admin_access: { capabilities: ['system.deployment_capabilities.view', 'patient.demographics.view'] },
      },
      access_context: {
        permissions: ['system.deployment_capabilities.view', 'patient.demographics.view'],
        features: ['patient_chronicle'], patient_visibility: ['demographics'], active_profile: 'hospital',
      },
      password_change_required: false,
    });
  });

  it('omits any configured browser facility from sign-in', async () => {
    globalThis.fetch.mockResolvedValueOnce(json(loginToken()));
    await authApi.login('owner@hms.local', 'secret-password');
    const [, request] = globalThis.fetch.mock.calls[0];
    expect(Object.keys(JSON.parse(request.body)).sort()).toEqual(['email', 'password']);
    expect(request.headers).not.toHaveProperty('X-Facility-Code');
  });

  it.each(['missing clock', 'opaque bearer'])('rejects an incomplete current login response: %s', async defect => {
    const raw = loginToken();
    if (defect === 'missing clock') delete raw.user.auth_security.auth_clock;
    else raw.access_token = 'synthetic-opaque-invalid-bearer';
    globalThis.fetch.mockResolvedValueOnce(json(raw));
    await expect(authApi.login('owner@hms.local', 'secret-password')).rejects.toMatchObject({ code: 'auth_proof_invalid' });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('uses the facility from the server without any browser configuration', async () => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };

    globalThis.fetch.mockResolvedValueOnce(json(loginToken()));
    const result = await authApi.login('owner@hms.local', 'secret-password');
    expect(result.user.facility_code).toBe('HMS');
  });

  it.each([
    [['system.deployment_capabilities.view'], 'staff'],
    [['billing.view'], 'billing'],
    [['inventory.view'], 'store_keeper'],
    [['patient.demographics.view', 'appointment.manage'], 'receptionist'],
    [['patient.demographics.view', 'encounter.manage', 'laboratory.order.manage'], 'doctor'],
  ])('loads the current profile through /api/v2/auth/me as %j → %s', async (permissions, expectedRole) => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'user-1',
            email: 'owner@hms.local',
            display_name: 'HMS Owner',
            facility_id: 'facility-1',
            facility_code: 'HMS',
            active_profile: 'hospital',
            permissions,
            features: ['patient_chronicle'],
            patient_visibility: ['demographics'],
            session_version: 1,
            permission_version: 1,
            password_change_required: false,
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
    const profile = await authApi.getProfile({ signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/auth/me',
      expect.objectContaining({ method: 'GET', credentials: 'include', signal }),
    );
    expect(profile).toMatchObject({
      user_type: expectedRole,
      admin_access: { capabilities: permissions },
      id: 'user-1',
      email: 'owner@hms.local',
      first_name: 'HMS',
      last_name: 'Owner',
      facility_code: 'HMS',
    });
  });

  it('updates the current profile through /api/v2/auth/me', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'user-1',
            email: 'owner@hms.local',
            display_name: 'Updated Owner',
            role: 'nurse',
            facility_id: 'facility-1',
            facility_code: 'HMS',
            active_profile: 'hospital',
            permissions: ['system.deployment_capabilities.view'],
            features: ['patient_chronicle'],
            patient_visibility: ['demographics'],
            session_version: 1,
            permission_version: 1,
            password_change_required: false,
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
    const profile = await authApi.updateProfile({
      first_name: 'Updated',
      last_name: 'Owner',
      role: 'admin',
      workspace_role: 'admin',
    }, { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/auth/me',
      expect.objectContaining({
        method: 'PATCH',
        credentials: 'include',
        body: JSON.stringify({
          display_name: 'Updated Owner',
        }),
        signal,
      }),
    );
    expect(profile).toMatchObject({
      id: 'user-1',
      user_type: 'nurse',
      first_name: 'Updated',
      last_name: 'Owner',
      facility_code: 'HMS',
    });
  });

  it('requests and completes password reset through /api/v2', async () => {
    globalThis.fetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { accepted: true }, meta: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { completed: true }, meta: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const signal = new AbortController().signal;
    await expect(authApi.requestPasswordReset('owner@hms.local', { signal })).resolves.toMatchObject({
      accepted: true,
    });
    await expect(
      authApi.resetPassword('reset-token', 'NewPassword123!', 'NewPassword123!', { signal }),
    ).resolves.toMatchObject({ completed: true });

    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      1,
      'http://localhost:8080/api/v2/auth/password-reset/request',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'owner@hms.local',
        }),
        signal,
      }),
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      2,
      'http://localhost:8080/api/v2/auth/password-reset/complete',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          token: 'reset-token',
          new_password: 'NewPassword123!',
        }),
        signal,
      }),
    );
  });

  it('changes the signed-in password through /api/v2', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { changed: true }, meta: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const signal = new AbortController().signal;
    await expect(
      authApi.changePassword({
        oldPassword: 'ChangeMe123!',
        newPassword: 'Replacement123!',
      }, { signal }),
    ).resolves.toEqual({ changed: true });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/auth/password',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({
          current_password: 'ChangeMe123!',
          new_password: 'Replacement123!',
        }),
        signal,
      }),
    );
  });

  it('manages auth sessions through /api/v2', async () => {
    globalThis.fetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              results: [
                {
                  id: 'session-current',
                  device_label: 'Safari on macOS',
                  created_at: '2026-05-13T12:00:00Z',
                  last_seen_at: '2026-05-13T12:05:00Z',
                  expires_at: '2026-05-13T18:00:00Z',
                  is_current: true,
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
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { revoked: true }, meta: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { revoked_count: 2 }, meta: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const signal = new AbortController().signal;
    await expect(authApi.listSessions({ signal })).resolves.toEqual({
      results: [
        expect.objectContaining({
          id: 'session-current',
          is_current: true,
        }),
      ],
    });
    await expect(authApi.revokeSession('session-other', { signal })).resolves.toEqual({ revoked: true });
    await expect(authApi.revokeAllSessions(true, { signal })).resolves.toEqual({ revoked_count: 2 });

    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      1,
      'http://localhost:8080/api/v2/auth/sessions',
      expect.objectContaining({ method: 'GET', signal }),
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      2,
      'http://localhost:8080/api/v2/auth/sessions/session-other/revoke',
      expect.objectContaining({ method: 'POST', signal }),
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      3,
      'http://localhost:8080/api/v2/auth/sessions/revoke-all',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ exclude_current: true }),
        signal,
      }),
    );
  });

  it('preserves AbortError from Rust V2 auth calls', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    globalThis.fetch.mockRejectedValueOnce(abortError);

    await expect(
      authApi.login('owner@hms.local', 'secret-password', {
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(abortError);
  });

  it('allows reset-token submission when Rust V2 has no token pre-validation endpoint', async () => {
    await expect(authApi.validateResetToken('reset-token')).resolves.toEqual({
      valid: true,
      email: '',
      rust_v2_unverified: true,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['status', (signal) => authApi.mfaStatus(null, { signal })],
    ['registration options', (signal) => authApi.mfaWebAuthnRegistrationOptions(null, { signal })],
    ['registration verify', (signal) => authApi.mfaWebAuthnRegistrationVerify({}, 'challenge-1', { signal })],
    ['authentication options', (signal) => authApi.mfaWebAuthnAuthOptions(null, { signal })],
    ['authentication verify', (signal) => authApi.mfaWebAuthnAuthVerify({}, 'challenge-2', { signal })],
    ['recovery generation', (signal) => authApi.mfaRecoveryGenerate({ currentPassword: 'not-logged', signal })],
  ])('keeps %s disabled without sending credentials', async (_name, request) => {
    const controller = new AbortController();
    await expect(request(controller.signal)).rejects.toThrow(/disabled/i);
    controller.abort();
    await expect(request(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
