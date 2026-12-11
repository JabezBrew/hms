import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dischargeApi } from './index';
import { configureV2ApiClient, __resetV2ApiClientForTests, v2Api } from '@/lib/api/v2/client';

describe('Rust V2 discharge bridge', () => {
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

  it('uses generated take-home endpoints with an exact discharge and prescription', async () => {
    const discharge_case_id = '10000000-0000-4000-8000-000000000001';
    const prescription_id = '10000000-0000-4000-8000-000000000002';
    const client_request_id = '10000000-0000-4000-8000-000000000003';
    const signal = new AbortController().signal;
    globalThis.fetch.mockImplementation(async () => new Response(JSON.stringify({
      data: [], page: { has_next: false, next_cursor: null }, meta: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    await v2Api.getDischargeTakeHomePrescriptions({ discharge_case_id }, { query: { limit: 25 }, signal });
    await v2Api.getPharmacyDischargeSupplyQueue({ query: { discharge_case_id }, signal });
    const reviewed = { client_request_id, expected_snapshot_token: 'a'.repeat(64), quantity: 5, expected_stock_unit: 'tablet' };
    await v2Api.postReviewDischargeTakeHomePrescription({ discharge_case_id, prescription_id }, reviewed, { signal });
    const issued = { client_request_id, order_id: '10000000-0000-4000-8000-000000000004', location_id: '10000000-0000-4000-8000-000000000005', quantity: 5, expected_stock_unit: 'tablet' };
    await v2Api.postIssuePharmacyDischargeSupply({ discharge_case_id, prescription_id }, issued, { signal });

    const requests = globalThis.fetch.mock.calls;
    const base = 'http://localhost:8080/api/v2';
    expect(requests.map(([url, init]) => [url, init.method, init.signal])).toEqual([
      [`${base}/discharges/${discharge_case_id}/take-home?limit=25`, 'GET', signal],
      [`${base}/pharmacy/discharge-supply?discharge_case_id=${discharge_case_id}`, 'GET', signal],
      [`${base}/discharges/${discharge_case_id}/take-home/${prescription_id}/review`, 'POST', signal],
      [`${base}/pharmacy/discharge-supply/${discharge_case_id}/${prescription_id}/issue`, 'POST', signal],
    ]);
    expect(JSON.parse(requests[2][1].body)).toEqual(reviewed);
    expect(JSON.parse(requests[3][1].body)).toEqual(issued);
  });

  it('loads discharge cases through Rust /api/v2 and adapts queue fields', async () => {
    const signal = new AbortController().signal;
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'discharge-1',
              admission_case_id: 'admission-1',
              patient_id: 'patient-1',
              encounter_id: 'encounter-1',
              patient_code: 'MRN-001',
              patient_display_name: 'Ama Mensah',
              ward_id: 'ward-1',
              ward_name: 'Medical Ward',
              status: 'requested',
              requested_at: '2026-05-12T09:00:00Z',
              discharged_at: null,
              invoice_summary: {
                invoice_count: 1,
                patient_balance_due: '120.00',
              },
              blockers: [
                {
                  blocker_type: 'discharge_summary',
                  status: 'completed',
                  blocking: true,
                  workflow_path: '/patients/patient-1/chronicle?panel=clinical-notes&type=discharge_summary',
                },
                {
                  blocker_type: 'nursing_release',
                  status: 'pending',
                  blocking: true,
                  workflow_path: '/legacy/nursing-discharge?case=discharge-1',
                },
                {
                  blocker_type: 'billing_clearance',
                  status: 'held',
                  blocking: true,
                  hold_reason: 'Awaiting insurer response',
                  workflow_path: '/billing/discharges?case=discharge-1',
                },
              ],
              schedule_follow_up_action: {
                label: 'Schedule follow-up',
                path: '/appointments/create?patient=patient-1',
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

    const cases = await dischargeApi.getCases({}, { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/discharges?limit=25',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        signal,
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token-123',
          'X-Facility-Code': 'HMS',
        }),
      }),
    );
    expect(cases).toEqual([
      expect.objectContaining({
        id: 'discharge-1',
        admission: 'admission-1',
        patient: 'patient-1',
        patient_name: 'Ama Mensah',
        medical_record_number: 'MRN-001',
        ward_name: 'Medical Ward',
        status: 'ready_for_finalization',
        medical_ready_at: '2026-05-12T09:00:00Z',
        blockers: [
          expect.objectContaining({
            task_type: 'discharge_summary',
            status: 'completed',
            workflow_path: '/patients/patient-1?action=medical_discharge_summary&summary_case=discharge-1&visit=encounter-1',
          }),
          expect.objectContaining({
            task_type: 'nursing_release',
            status: 'pending',
            workflow_path: '/ward-board?view=discharge&patient=patient-1&case=discharge-1',
          }),
          expect.objectContaining({
            task_type: 'billing_clearance',
            status: 'held',
            hold_reason: 'Awaiting insurer response',
          }),
        ],
        invoice_summary: expect.objectContaining({ patient_balance_due: '120.00' }),
        schedule_follow_up_action: expect.objectContaining({
          path: '/appointments/create?patient=patient-1',
        }),
      }),
    ]);
  });

  it('completes discharge cases through Rust /api/v2', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'discharge-1',
            admission_case_id: 'admission-1',
            patient_id: 'patient-1',
            patient_code: 'MRN-001',
            patient_display_name: 'Ama Mensah',
            status: 'completed',
            requested_at: '2026-05-12T09:00:00Z',
            discharged_at: '2026-05-12T12:00:00Z',
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await dischargeApi.finalizeCase('discharge-1');

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/discharges/discharge-1/complete',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        id: 'discharge-1',
        status: 'finalized',
        finalized_at: '2026-05-12T12:00:00Z',
        blockers: [],
      }),
    );
  });

  it('requests discharge cases through Rust /api/v2', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'discharge-2',
            admission_case_id: 'admission-2',
            patient_id: 'patient-2',
            patient_code: 'MRN-002',
            patient_display_name: 'Kojo Mensah',
            status: 'requested',
            requested_at: '2026-05-12T13:00:00Z',
            discharged_at: null,
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await dischargeApi.requestCase('admission-2', {
      signal: new AbortController().signal,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/discharges',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ admission_case_id: 'admission-2' }),
      }),
    );
    expect(result).toEqual(expect.objectContaining({
      id: 'discharge-2',
      admission: 'admission-2',
      patient_name: 'Kojo Mensah',
      status: 'ready_for_finalization',
    }));
  });

  it('loads discharge case detail through the Rust /api/v2 detail endpoint', async () => {
    const signal = new AbortController().signal;
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'discharge-1',
            admission_case_id: 'admission-1',
            patient_id: 'patient-1',
            patient_code: 'MRN-001',
            patient_display_name: 'Ama Mensah',
            status: 'requested',
            requested_at: '2026-05-12T09:00:00Z',
            discharged_at: null,
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await dischargeApi.getCase('discharge-1', { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/discharges/discharge-1',
      expect.objectContaining({ method: 'GET', credentials: 'include', signal }),
    );
    expect(result).toEqual(expect.objectContaining({
      id: 'discharge-1',
      admission: 'admission-1',
      patient_name: 'Ama Mensah',
      status: 'ready_for_finalization',
    }));
  });

  it('derives discharge task rows from Rust /api/v2 discharge blockers', async () => {
    const signal = new AbortController().signal;
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'discharge-1',
              admission_case_id: 'admission-1',
              patient_id: 'patient-1',
              patient_code: 'MRN-001',
              patient_display_name: 'Ama Mensah',
              ward_id: 'ward-1',
              ward_name: 'Medical Ward',
              status: 'requested',
              requested_at: '2026-05-12T09:00:00Z',
              discharged_at: null,
              blockers: [
                {
                  blocker_type: 'billing_clearance',
                  status: 'completed',
                  blocking: true,
                },
                {
                  blocker_type: 'nursing_release',
                  status: 'pending',
                  blocking: true,
                },
              ],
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

    const tasks = await dischargeApi.getTasks({ admission: 'admission-1' }, { signal });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/discharges?limit=25&admission_case_id=admission-1',
      expect.objectContaining({ method: 'GET', credentials: 'include', signal }),
    );
    expect(tasks).toEqual([
      expect.objectContaining({
        id: 'discharge-1:billing_clearance',
        discharge_case: 'discharge-1',
        admission_case: 'admission-1',
        patient: 'patient-1',
        patient_name: 'Ama Mensah',
        task_type: 'billing_clearance',
        status: 'completed',
      }),
      expect.objectContaining({
        id: 'discharge-1:nursing_release',
        discharge_case: 'discharge-1',
        admission_case: 'admission-1',
        task_type: 'nursing_release',
        status: 'pending',
      }),
    ]);
  });

  it('cancels a discharge case through Rust /api/v2 and preserves the reason body', async () => {
    const signal = new AbortController().signal;
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            id: 'discharge-1',
            admission_case_id: 'admission-1',
            patient_id: 'patient-1',
            patient_code: 'MRN-001',
            patient_display_name: 'Ama Mensah',
            status: 'cancelled',
            requested_at: '2026-05-12T09:00:00Z',
            discharged_at: null,
          },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await dischargeApi.cancelCase(
      'discharge-1',
      'Patient discharge plan changed',
      { signal },
    );

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/discharges/discharge-1/cancel',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        signal,
        body: JSON.stringify({ reason: 'Patient discharge plan changed' }),
      }),
    );
    expect(result).toEqual(expect.objectContaining({
      id: 'discharge-1',
      status: 'cancelled',
      blockers: [],
    }));
  });

  it('fails closed for discharge workflow operations Rust V2 does not expose', async () => {
    await expect(dischargeApi.clearBilling('discharge-1')).rejects.toThrow(
      'Rust V2 does not expose discharge billing clearance yet',
    );
    await expect(dischargeApi.completeTask('task-1')).rejects.toThrow(
      'Rust V2 does not expose discharge task operations yet',
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
