import { reviewedConfiguration } from './model';

export const readOperations = Object.freeze({ panel: 'getLaboratoryPanelDefinition', test_turnaround: 'getLaboratoryTestTurnaround' });
const writes = Object.freeze({
  create_panel: 'createLaboratoryPanelDefinition',
  correct_panel_name: 'correctLaboratoryPanelDefinition',
  correct_test_turnaround: 'correctLaboratoryTestTurnaround',
});
export const receiptOperation = 'getLaboratoryCatalogConfigurationReceipt';
const descriptors = {
  [readOperations.panel]: ['GET', false, ['id']],
  [readOperations.test_turnaround]: ['GET', false, ['id']],
  [writes.create_panel]: ['POST', true, []],
  [writes.correct_panel_name]: ['POST', true, ['id']],
  [writes.correct_test_turnaround]: ['POST', true, ['id']],
  [receiptOperation]: ['GET', false, ['client_request_id']],
};
export async function configurationOperations() {
  const { operations } = await import('@/lib/api/v2/generated/client');
  for (const [id, [method, hasBody, params]] of Object.entries(descriptors)) {
    const operation = operations[id];
    if (operation?.operationId !== id || operation.method !== method || operation.hasBody !== hasBody
      || !operation.path.startsWith('/api/v2/laboratory/') || JSON.stringify(operation.pathParamNames) !== JSON.stringify(params)) {
      throw new Error('Laboratory configuration is unavailable in this client release.');
    }
  }
  return operations;
}
export async function configurationWire(reviewed) {
  reviewedConfiguration(reviewed);
  const operation = writes[reviewed.action], descriptor = (await configurationOperations())[operation];
  const pathParams = reviewed.subject_id ? { id: reviewed.subject_id } : {};
  const resolvedPath = descriptor.path.replace(/\{([^}]+)\}/g, (_, key) => encodeURIComponent(pathParams[key]));
  return { operation, method: descriptor.method, path: descriptor.path, resolvedPath, pathParams, query: {}, body: reviewed.input };
}
