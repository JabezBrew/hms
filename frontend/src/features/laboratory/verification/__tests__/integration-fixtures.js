export const integrationIds = Array.from({ length: 8 }, (_, i) => `28282828-2828-4282-8282-${String(i + 1).padStart(12, '0')}`);
export const [resultId, orderId, patientId, actorId, facilityId] = integrationIds;
export const captured = { state: 'captured', catalog_version: '1', captured_at: '2026-11-04T08:00:00Z', code: 'SYNTH', name: 'Synthetic recorded test', category: null, specimen_type: 'Synthetic specimen', result_unit: 'mmol/L' };
export const integrationResult = (extra = {}) => ({ id: resultId, order_id: orderId, patient_id: patientId,
  test_name: 'Synthetic current catalog name', value: '4.2', unit: 'mmol/L', ordered_definition: { ...captured },
  status: 'entered', verified_at: null, verification_eligibility: 'eligible', order_verification_eligibility: 'eligible', ...extra });
export const integrationOrder = (extra = {}) => ({ id: orderId, order_verification_eligibility: 'eligible', order_tests: [{ id: integrationIds[5], test: { ordered_definition: { ...captured } } }], ...extra });
export const integrationJson = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
