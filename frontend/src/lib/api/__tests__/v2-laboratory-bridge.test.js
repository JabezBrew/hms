import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { laboratoryApi } from '../laboratory';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '../v2/client';

describe('Rust V2 laboratory bridge', () => {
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

  it('accepts specimen receipt only for the exact confirmed specimen and order', async () => {
    const collected = { id: 'specimen-1', order_id: 'order-1', patient_id: 'patient-1', status: 'collected' };
    const received = { ...collected, status: 'received' };
    globalThis.fetch
      .mockResolvedValueOnce(jsonResponse({ data: received }))
      .mockResolvedValueOnce(jsonResponse({ data: { ...received, patient_id: 'other-patient' } }));
    const options = { expectedSpecimen: collected };
    await expect(laboratoryApi.receiveLabSpecimen(collected.id, {}, options)).resolves.toMatchObject(received);
    await expect(laboratoryApi.receiveLabSpecimen(collected.id, {}, options)).rejects.toMatchObject({
      data: { error: { code: 'laboratory_observation_unavailable' } },
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('round-trips multiline clinical notes only through lab order creation and exact detail', async () => {
    const clinicalNotes = 'Synthetic indication\n\nSynthetic notes with newline.';
    const order = {
      id: 'order-1',
      patient_id: 'patient-1',
      patient_code: 'SYN-001',
      priority: 'urgent',
      status: 'ordered',
      ordered_at: '2026-05-12T08:00:00Z',
      test_count: 1,
      order_tests: [orderedTestFixture('test-1')],
      specimens: [],
      clinical_notes: clinicalNotes,
    };
    globalThis.fetch
      .mockResolvedValueOnce(jsonResponse({ data: order, meta: {} }))
      .mockResolvedValueOnce(jsonResponse({ data: order, meta: {} }))
      .mockResolvedValueOnce(jsonResponse({ data: [order], page: { limit: 25, has_next: false, next_cursor: null }, meta: {} }));

    const created = await laboratoryApi.createLabOrder({ patient: 'patient-1', tests: ['test-1'], clinical_notes: clinicalNotes });
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).clinical_notes).toBe(clinicalNotes);
    expect(created).not.toHaveProperty('clinical_notes');
    await expect(laboratoryApi.getLabOrder('order-1')).resolves.toMatchObject({ clinical_notes: clinicalNotes });
    const list = await laboratoryApi.getLabOrders();
    expect(list.results[0]).not.toHaveProperty('clinical_notes');
  });

  it('keeps identity and verified same-test history on the exact order detail only', async () => {
    const context = {
      patient_name: 'Synthetic laboratory patient', date_of_birth: '1990-05-02', sex: 'female',
      ward_name: 'Synthetic ward', bed_number: 'B1', clinic_name: null, ordering_clinician: 'Synthetic clinician',
      prior_results: [{ test_id: 'test-1', value: '4.1', unit: 'mmol/L', verified_at: '2026-05-10T12:00:00Z' }],
    };
    const order = {
      id: 'order-1', patient_id: 'patient-1', patient_code: 'SYN-MRN', status: 'ordered', priority: 'urgent',
      ordered_at: '2026-05-12T08:00:00Z', order_tests: [orderedTestFixture('test-1')], patient_context: context,
    };
    globalThis.fetch.mockResolvedValueOnce(jsonResponse({ data: order }))
      .mockResolvedValueOnce(jsonResponse({ data: [order], page: { limit: 25 } }))
      .mockResolvedValueOnce(jsonResponse({ data: order }));

    const signal = new AbortController().signal;
    await expect(laboratoryApi.getLabOrder(order.id, { signal })).resolves.toMatchObject({
      patient_name: context.patient_name, patient_mrn: order.patient_code, patient_context: context,
    });
    expect(globalThis.fetch.mock.calls[0][1].signal).toBe(signal);
    const list = await laboratoryApi.getLabOrders();
    expect(list.results[0]).not.toHaveProperty('patient_context');
    expect(list.results[0].patient_name).toBe(order.patient_code);
    const created = await laboratoryApi.createLabOrder({ patient: order.patient_id, tests: ['test-1'] });
    expect(created).not.toHaveProperty('patient_context');
    expect(globalThis.fetch.mock.calls.map(([url]) => new URL(url).pathname + new URL(url).search)).toEqual([
      '/api/v2/laboratory/orders/order-1', '/api/v2/laboratory/orders?limit=25', '/api/v2/laboratory/orders',
    ]);
  });

  it('rejects mixed, repeated, unverified, non-prior and unrelated history before admission', async () => {
    const prior = { test_id: 'test-1', value: '4.1', unit: null, verified_at: '2026-05-10T12:00:00Z' };
    const orderedAt = '2026-05-12T08:00:00Z';
    for (const history of [[{ ...prior, test_id: 'test-2' }], [prior, prior], [{ ...prior, verified_at: null }],
      [{ ...prior, verified_at: orderedAt }], [{ ...prior, chart_notes: 'private-marker' }]]) {
      const order = {
        id: 'order-1', patient_id: 'patient-1', ordered_at: orderedAt,
        order_tests: [orderedTestFixture('test-1'), orderedTestFixture('test-3')],
        patient_context: {
          patient_name: 'private-marker', date_of_birth: '1990-05-02', sex: 'female', ward_name: null,
          bed_number: null, clinic_name: null, ordering_clinician: null, prior_results: history,
        },
      };
      globalThis.fetch.mockResolvedValueOnce(jsonResponse({ data: order }));
      await expect(laboratoryApi.getLabOrder(order.id)).rejects.toMatchObject({
        data: { error: { code: 'laboratory_observation_unavailable' } },
      });
    }
  });

  it('admits panel provenance only on exact order detail and preserves explicit unknown', async () => {
    const testId = '00000000-0000-4000-a000-000000000001';
    const selection = {
      state: 'captured',
      test_ids: [testId],
      panels: [{
        id: '00000000-0000-4000-a000-000000000002',
        code: 'SYN-PANEL',
        name: 'Synthetic retained panel',
        catalog_version: '3',
        membership_generation: '2',
        member_bits: '1',
      }],
    };
    const order = {
      id: 'order-1',
      patient_id: 'patient-1',
      priority: 'routine',
      status: 'ordered',
      test_count: 1,
      order_tests: [{ ...orderedTestFixture(testId), test_id: testId }],
      selected_panels: selection,
    };
    globalThis.fetch
      .mockResolvedValueOnce(jsonResponse({ data: order }))
      .mockResolvedValueOnce(jsonResponse({ data: [order], page: { limit: 25 } }))
      .mockResolvedValueOnce(jsonResponse({ data: { ...order, selected_panels: { state: 'legacy_unknown' } } }))
      .mockResolvedValueOnce(jsonResponse({ data: { ...order, selected_panels: { ...selection, test_ids: [] } } }))
      .mockResolvedValueOnce(jsonResponse({ data: { ...order, selected_panels: undefined } }));

    await expect(laboratoryApi.getLabOrder('order-1')).resolves.toMatchObject({ selected_panels: selection });
    const listed = await laboratoryApi.getLabOrders();
    expect(listed.results[0]).not.toHaveProperty('selected_panels');
    await expect(laboratoryApi.getLabOrder('order-1')).resolves.toMatchObject({ selected_panels: { state: 'legacy_unknown' } });
    await expect(laboratoryApi.getLabOrder('order-1')).resolves.not.toHaveProperty('selected_panels');
    await expect(laboratoryApi.getLabOrder('order-1')).resolves.not.toHaveProperty('selected_panels');
  });

  it('loads lab order worklists through generated Rust V2 endpoints', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'order-1',
              patient_id: 'patient-1',
              patient_code: 'MRN-001',
              priority: 'urgent',
              status: 'ordered',
              ordered_at: '2026-05-12T08:00:00Z',
              test_count: 2,
              encounter_id: null,
              visit_id: null,
              order_verification_eligibility: 'no_pending_results',
              specimens: [],
              order_tests: [orderedTestFixture('test-1'), orderedTestFixture('test-2')],
            },
          ],
          page: { limit: 24, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await laboratoryApi.getLabOrders({
      status: 'ordered',
      expand: 'tests',
      page: 1,
      page_size: 24,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/laboratory/orders?limit=24&status=ordered',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token-123',
          'X-Facility-Code': 'HMS',
        }),
      }),
    );
    expect(response).toMatchObject({
      count: 1,
      page: 1,
      page_size: 24,
      total_pages: 1,
      results: [
        expect.objectContaining({
          id: 'order-1',
          patient: 'patient-1',
          patient_id: 'patient-1',
          patient_details: expect.objectContaining({
            medical_record_number: 'MRN-001',
          }),
          priority: 'urgent',
          status: 'ordered',
          tests_count: 2,
        }),
      ],
    });
  });

  it('searches lab orders through the private Rust V2 search endpoint', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [],
          page: { limit: 24, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    await laboratoryApi.getLabOrders({ search: 'Ama', status: 'ordered', page_size: 24 });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/laboratory/orders/search',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ limit: 24, status: 'ordered', search: 'Ama' }),
      }),
    );
  });

  it('loads unverified lab results through generated Rust V2 endpoints', async () => {
    globalThis.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'result-1',
              order_id: 'order-1',
              specimen_id: 'specimen-1',
              patient_id: 'patient-1',
              patient_code: 'MRN-001',
              test_id: 'test-1',
              test_name: 'Malaria RDT',
              value: 'negative',
              unit: null,
              status: 'entered',
              entered_at: '2026-05-12T09:00:00Z',
              verified_at: null,
              ordered_definition: orderedDefinitionFixture(),
              is_critical: false,
              verification_eligibility: 'eligible',
              order_verification_eligibility: 'eligible',
            },
          ],
          page: { limit: 24, has_next: false, next_cursor: null },
          meta: {},
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const response = await laboratoryApi.getLabResultsPaginated({
      is_verified: false,
      page: 1,
      page_size: 24,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/laboratory/results?limit=24&is_verified=false',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
      }),
    );
    expect(response.results).toEqual([
      expect.objectContaining({
        id: 'result-1',
        order: 'order-1',
        patient: 'patient-1',
        patient_details: expect.objectContaining({
          medical_record_number: 'MRN-001',
        }),
        test_details: expect.objectContaining({
          name: 'Malaria RDT',
        }),
        is_verified: false,
      }),
    ]);
  });

  it('loads catalog tests and panels through generated Rust V2 endpoints', async () => {
    globalThis.fetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'test-1',
                code: 'MAL-RDT',
                name: 'Malaria RDT',
                specimen_type: 'blood',
                is_active: true,
              },
            ],
            page: { limit: 24, has_next: false, next_cursor: null },
            meta: {},
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'panel-1',
                code: 'ANC',
                name: 'Antenatal panel',
                test_count: 3,
                is_active: true,
              },
            ],
            page: { limit: 24, has_next: false, next_cursor: null },
            meta: {},
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );

    const tests = await laboratoryApi.getLabTests({ page: 1, page_size: 24 });
    const panels = await laboratoryApi.getLabPanels({ page: 1, page_size: 24 });

    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      1,
      'http://localhost:8080/api/v2/laboratory/test-catalog?limit=24',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      2,
      'http://localhost:8080/api/v2/laboratory/panels?limit=24',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(tests.results).toEqual([
      expect.objectContaining({
        id: 'test-1',
        name: 'Malaria RDT',
        specimen_type: 'blood',
      }),
    ]);
    expect(panels.results).toEqual([
      expect.objectContaining({
        id: 'panel-1',
        name: 'Antenatal panel',
      }),
    ]);
  });

  it('loads laboratory detail workflows through generated Rust V2 endpoints with abort signals', async () => {
    const controller = new AbortController();

    globalThis.fetch
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'test-1',
          code: 'MAL-RDT',
          name: 'Malaria RDT',
          specimen_type: 'blood',
          result_unit: null,
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'panel-1',
          code: 'ANC',
          name: 'Antenatal panel',
          test_count: 3,
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          priority: 'urgent',
          status: 'ordered',
          ordered_at: '2026-05-12T08:00:00Z',
          test_count: 2,
          encounter_id: null,
          visit_id: null,
          order_verification_eligibility: 'no_pending_results',
          specimens: [],
          order_tests: [orderedTestFixture('test-1'), orderedTestFixture('test-2')],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'specimen-1',
          order_id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          specimen_type: 'blood',
          status: 'collected',
          collected_at: '2026-05-12T08:10:00Z',
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'result-1',
          order_id: 'order-1',
          specimen_id: 'specimen-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          test_id: 'test-1',
          test_name: 'Malaria RDT',
          value: 'negative',
          unit: null,
          status: 'entered',
          entered_at: '2026-05-12T09:00:00Z',
          verified_at: null,
          ordered_definition: orderedDefinitionFixture(),
          is_critical: false,
          verification_eligibility: 'eligible',
          order_verification_eligibility: 'eligible',
        },
        meta: {},
      }));

    await expect(laboratoryApi.getLabTest('test-1', { signal: controller.signal })).resolves.toMatchObject({
      id: 'test-1',
      name: 'Malaria RDT',
    });
    await expect(laboratoryApi.getLabPanel('panel-1', { signal: controller.signal })).resolves.toMatchObject({
      id: 'panel-1',
      name: 'Antenatal panel',
    });
    await expect(laboratoryApi.getLabOrder('order-1', { signal: controller.signal })).resolves.toMatchObject({
      id: 'order-1',
      patient: 'patient-1',
      tests_count: 2,
    });
    await expect(laboratoryApi.getLabSpecimen('specimen-1', { signal: controller.signal })).resolves.toMatchObject({
      id: 'specimen-1',
      order: 'order-1',
    });
    await expect(laboratoryApi.getLabResult('result-1', { signal: controller.signal })).resolves.toMatchObject({
      id: 'result-1',
      specimen: 'specimen-1',
      is_verified: false,
    });

    expect(globalThis.fetch.mock.calls.map(([url, init]) => [url, init.method, init.signal])).toEqual([
      ['http://localhost:8080/api/v2/laboratory/test-catalog/test-1', 'GET', controller.signal],
      ['http://localhost:8080/api/v2/laboratory/panels/panel-1', 'GET', controller.signal],
      ['http://localhost:8080/api/v2/laboratory/orders/order-1', 'GET', controller.signal],
      ['http://localhost:8080/api/v2/laboratory/specimens/specimen-1', 'GET', controller.signal],
      ['http://localhost:8080/api/v2/laboratory/results/result-1', 'GET', controller.signal],
    ]);
  });

  it('does not synthesize fake specimens for Rust V2 lab orders', async () => {
    globalThis.fetch.mockResolvedValueOnce(jsonResponse({
      data: {
        id: 'order-1',
        patient_id: 'patient-1',
        patient_code: 'MRN-001',
        priority: 'urgent',
        status: 'result_entered',
        ordered_at: '2026-05-12T08:00:00Z',
        test_count: 1,
        encounter_id: null,
        visit_id: null,
        order_verification_eligibility: 'no_pending_results',
        specimens: [],
        order_tests: [{
          id: 'test-1',
          test_id: 'test-1',
          test: {
            ordered_definition: unknownOrderedDefinitionFixture(),
            id: 'test-1',
            code: 'MAL-RDT',
            name: 'Malaria RDT',
            short_name: 'Malaria RDT',
            specimen_type: 'blood',
            unit: null,
            result_unit: null,
          },
          result: null,
        }],
      },
      meta: {},
    }));

    await expect(laboratoryApi.getLabOrder('order-1')).resolves.toMatchObject({
      id: 'order-1',
      status: 'processing',
      specimens: [],
    });
  });

  it('routes laboratory write workflows through generated Rust V2 endpoints', async () => {
    const signal = new AbortController().signal;

    globalThis.fetch
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          priority: 'urgent',
          status: 'ordered',
          ordered_at: '2026-05-12T08:00:00Z',
          test_count: 1,
          encounter_id: null,
          visit_id: null,
          order_verification_eligibility: 'no_pending_results',
          specimens: [],
          order_tests: [orderedTestFixture('test-1')],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [{
          id: 'specimen-1',
          order_id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          specimen_type: 'blood',
          status: 'collected',
          collected_at: '2026-05-12T08:10:00Z',
        }],
        page: { limit: 25, has_next: false, next_cursor: null },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'specimen-2',
          order_id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          specimen_type: 'urine',
          status: 'collected',
          collected_at: '2026-05-12T08:20:00Z',
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'result-1',
          order_id: 'order-1',
          specimen_id: 'specimen-2',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          test_id: 'test-1',
          test_name: 'Malaria RDT',
          value: 'negative',
          unit: null,
          status: 'entered',
          entered_at: '2026-05-12T08:30:00Z',
          verified_at: null,
          ordered_definition: orderedDefinitionFixture(),
          is_critical: false,
          verification_eligibility: 'own_entry',
          order_verification_eligibility: 'own_entry',
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'result-1',
          order_id: 'order-1',
          specimen_id: 'specimen-2',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          test_id: 'test-1',
          test_name: 'Malaria RDT',
          value: 'negative',
          unit: null,
          status: 'verified',
          entered_at: '2026-05-12T08:30:00Z',
          verified_at: '2026-05-12T08:40:00Z',
          ordered_definition: orderedDefinitionFixture(),
          is_critical: false,
          verification_eligibility: 'already_verified',
          order_verification_eligibility: 'no_pending_results',
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          priority: 'urgent',
          status: 'ordered',
          ordered_at: '2026-05-12T08:00:00Z',
          test_count: 1,
          encounter_id: null,
          visit_id: null,
          order_verification_eligibility: 'no_pending_results',
          specimens: [],
          order_tests: [orderedTestFixture('test-1')],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          priority: 'urgent',
          status: 'specimen_collected',
          ordered_at: '2026-05-12T08:00:00Z',
          test_count: 1,
          encounter_id: null,
          visit_id: null,
          order_verification_eligibility: 'no_pending_results',
          specimens: [],
          order_tests: [orderedTestFixture('test-1')],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          priority: 'urgent',
          status: 'result_entered',
          ordered_at: '2026-05-12T08:00:00Z',
          test_count: 1,
          encounter_id: null,
          visit_id: null,
          order_verification_eligibility: 'eligible',
          specimens: [],
          order_tests: [{
            ...orderedTestFixture('test-1'),
            result: {
              id: 'result-1',
              value: 'negative',
              unit: null,
              status: 'entered',
              verified_at: null,
            },
          }],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          priority: 'urgent',
          status: 'cancelled',
          ordered_at: '2026-05-12T08:00:00Z',
          test_count: 1,
          encounter_id: null,
          visit_id: null,
          order_verification_eligibility: 'unavailable',
          specimens: [],
          order_tests: [orderedTestFixture('test-1')],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          id: 'specimen-2',
          order_id: 'order-1',
          patient_id: 'patient-1',
          patient_code: 'MRN-001',
          specimen_type: 'urine',
          status: 'received',
          collected_at: '2026-05-12T08:20:00Z',
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          created_count: 1,
          message: '1 lab result saved',
          results: [{
            id: 'result-2',
            order_id: 'order-1',
            specimen_id: 'specimen-2',
            patient_id: 'patient-1',
            patient_code: 'MRN-001',
            test_id: 'test-1',
            test_name: 'Malaria RDT',
            value: 'positive',
            unit: null,
            status: 'entered',
            entered_at: '2026-05-12T08:45:00Z',
            verified_at: null,
            ordered_definition: orderedDefinitionFixture(),
            is_critical: false,
            verification_eligibility: 'own_entry',
            order_verification_eligibility: 'own_entry',
          }],
        },
        meta: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          verified_count: 2,
          message: '2 lab results verified',
        },
        meta: {},
      }));

    await expect(laboratoryApi.createLabOrder({
      patient: 'patient-1',
      tests: ['test-1'],
      priority: 'urgent',
    }, { signal })).resolves.toMatchObject({ id: 'order-1', patient: 'patient-1' });
    await expect(laboratoryApi.getLabSpecimens({ page_size: 25 }, { signal })).resolves.toMatchObject({
      results: [expect.objectContaining({ id: 'specimen-1', order: 'order-1' })],
    });
    await expect(laboratoryApi.createLabSpecimen({
      order: 'order-1',
      specimen_type: 'urine',
    }, { signal })).resolves.toMatchObject({ id: 'specimen-2', order: 'order-1' });
    await expect(laboratoryApi.createLabResult({
      specimen: 'specimen-2',
      test: 'test-1',
      value: 'negative',
    }, { signal })).resolves.toMatchObject({ id: 'result-1', specimen: 'specimen-2' });
    await expect(laboratoryApi.verifyLabResult('result-1', '', { signal })).resolves.toMatchObject({
      id: 'result-1',
      is_verified: true,
    });
    await expect(laboratoryApi.submitLabOrder('order-1', { signal })).resolves.toMatchObject({
      id: 'order-1',
      status: 'ordered',
    });
    await expect(laboratoryApi.collectLabOrder('order-1', { signal })).resolves.toMatchObject({
      id: 'order-1',
      status: 'collected',
    });
    await expect(laboratoryApi.startProcessingLabOrder('order-1', { signal })).resolves.toMatchObject({
      id: 'order-1',
      status: 'processing',
    });
    await expect(laboratoryApi.cancelLabOrder('order-1', 'Duplicate order', { signal })).resolves.toMatchObject({
      id: 'order-1',
      status: 'cancelled',
    });
    await expect(laboratoryApi.receiveLabSpecimen('specimen-2', {}, { signal })).resolves.toMatchObject({
      id: 'specimen-2',
      status: 'received',
    });
    await expect(laboratoryApi.bulkCreateResults({
      order_id: 'order-1',
      specimen_id: 'specimen-2',
      results: [{
        order_test_id: 'test-1',
        value: 'positive',
        unit: null,
      }],
    }, { signal })).resolves.toMatchObject({
      created_count: 1,
      results: [expect.objectContaining({ id: 'result-2', test_id: 'test-1' })],
    });
    await expect(laboratoryApi.bulkVerifyResults({ order_id: 'order-1' }, { signal })).resolves.toMatchObject({
      verified_count: 2,
      message: '2 lab results verified',
    });

    expect(globalThis.fetch.mock.calls.map(([url, init]) => [url, init.method, init.body, init.signal])).toEqual([
      [
        'http://localhost:8080/api/v2/laboratory/orders',
        'POST',
        JSON.stringify({
          patient_id: 'patient-1',
          test_ids: ['test-1'],
          panel_ids: [],
          priority: 'urgent',
        }),
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/specimens?limit=25',
        'GET',
        undefined,
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/specimens',
        'POST',
        JSON.stringify({
          order_id: 'order-1',
          specimen_type: 'urine',
        }),
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/results',
        'POST',
        JSON.stringify({
          specimen_id: 'specimen-2',
          test_id: 'test-1',
          value: 'negative',
          unit: null,
        }),
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/results/result-1/verify',
        'POST',
        undefined,
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/orders/order-1/submit',
        'POST',
        undefined,
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/orders/order-1/collect',
        'POST',
        undefined,
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/orders/order-1/start-processing',
        'POST',
        undefined,
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/orders/order-1/cancel',
        'POST',
        JSON.stringify({
          cancellation_reason: 'Duplicate order',
        }),
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/specimens/specimen-2/receive',
        'POST',
        undefined,
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/results/bulk',
        'POST',
        JSON.stringify({
          order_id: 'order-1',
          specimen_id: 'specimen-2',
          results: [{
            order_test_id: 'test-1',
            test_id: 'test-1',
            value: 'positive',
            unit: null,
          }],
        }),
        signal,
      ],
      [
        'http://localhost:8080/api/v2/laboratory/results/bulk-verify',
        'POST',
        JSON.stringify({
          order_id: 'order-1',
          result_ids: [],
          verification_notes: null,
        }),
        signal,
      ],
    ]);
  });

  it('fails closed for laboratory actions without generated Rust V2 contracts', async () => {
    await expect(laboratoryApi.createLabTest({ name: 'Custom test' })).rejects.toThrow('/api/v2 laboratory catalog mutation contract');
    await expect(laboratoryApi.updateLabPanel('panel-1', { name: 'Panel' })).rejects.toThrow('/api/v2 laboratory panel mutation contract');

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function orderedDefinitionFixture(testId = 'test-1') {
  return {
    state: 'captured',
    catalog_version: '1',
    captured_at: '2026-05-12T08:00:00Z',
    code: testId === 'test-2' ? 'HB' : 'MAL-RDT',
    name: testId === 'test-2' ? 'Haemoglobin' : 'Malaria RDT',
    category: null,
    specimen_type: 'blood',
    result_unit: null,
  };
}

function unknownOrderedDefinitionFixture() {
  return {
    state: 'legacy_unknown',
    catalog_version: null,
    captured_at: null,
    code: null,
    name: null,
    category: null,
    specimen_type: null,
    result_unit: null,
  };
}

function orderedTestFixture(testId) {
  const definition = orderedDefinitionFixture(testId);
  return {
    id: testId,
    test_id: testId,
    test: {
      id: testId,
      code: definition.code,
      name: definition.name,
      short_name: definition.name,
      specimen_type: definition.specimen_type,
      unit: definition.result_unit,
      result_unit: definition.result_unit,
      ordered_definition: definition,
    },
    result: null,
  };
}
