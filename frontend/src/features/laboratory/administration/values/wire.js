import { reviewedValues, unavailable } from './model';

export const currentOperation = 'getLaboratoryCatalogValues';
export const writeOperation = 'correctLaboratoryCatalogValues';
export const receiptOperation = 'getLaboratoryCatalogValuesReceipt';
const valuesPath = '/api/v2/laboratory/catalog-values/{kind}/{id}';
const descriptors = {
  [currentOperation]: ['GET', valuesPath, false, ['kind', 'id']],
  [writeOperation]: ['POST', valuesPath, true, ['kind', 'id']],
  [receiptOperation]: ['GET', '/api/v2/laboratory/catalog-value-commands/{client_request_id}', false, ['client_request_id']],
};

export async function valuesOperations() {
  const { operations } = await import('@/lib/api/v2/generated/client');
  for (const [id, [method, path, hasBody, params]] of Object.entries(descriptors)) {
    const operation = operations[id];
    if (operation?.operationId !== id || operation.method !== method || operation.path !== path || operation.hasBody !== hasBody
      || JSON.stringify(operation.pathParamNames) !== JSON.stringify(params)) throw unavailable();
  }
  return operations;
}

export async function valuesWire(reviewed) {
  reviewedValues(reviewed);
  const descriptor = (await valuesOperations())[writeOperation];
  const pathParams = { kind: reviewed.kind, id: reviewed.subject_id };
  const resolvedPath = descriptor.path.replace(/\{([^}]+)\}/g, (_, key) => encodeURIComponent(pathParams[key]));
  return { operation: writeOperation, method: descriptor.method, path: descriptor.path, resolvedPath, pathParams, query: {}, body: reviewed.input };
}
