import { reviewedInput } from './model';
export const OPERATIONS = Object.freeze({
  createLaboratoryTestDefinition: ['POST', true, []],
  getLaboratoryTestDefinition: ['GET', false, ['id']],
  correctLaboratoryTestDefinition: ['POST', true, ['id']],
  listLaboratoryTestDefinitionHistory: ['GET', false, ['id']],
  getLaboratoryTestDefinitionRevision: ['GET', false, ['id', 'revision_id']],
  getOwnLaboratoryTestDefinitionCommand: ['GET', false, ['client_request_id']],
});
export class DefinitionContractUnavailable extends Error {
  constructor() { super('Governed test definitions are unavailable in this client release.'); this.name = 'DefinitionContractUnavailable'; }
}
export async function definitionOperations() {
  const { operations } = await import('@/lib/api/v2/generated/client');
  for (const [name, [method, hasBody, parameters]] of Object.entries(OPERATIONS)) {
    const actual = operations[name];
    if (actual?.operationId !== name || actual.method !== method || actual.hasBody !== hasBody
      || typeof actual.path !== 'string' || !actual.path.startsWith('/api/v2/laboratory/')
      || JSON.stringify(actual.pathParamNames) !== JSON.stringify(parameters)) throw new DefinitionContractUnavailable();
  }
  return operations;
}
export async function definitionWire(input) {
  reviewedInput(input);
  const operation = input.action === 'create' ? 'createLaboratoryTestDefinition' : 'correctLaboratoryTestDefinition';
  const descriptor = (await definitionOperations())[operation], pathParams = input.action === 'create' ? {} : { id: input.subject_id };
  return { operation, method: descriptor.method, pathParams, path: descriptor.path.replace(/\{([^}]+)\}/g, (_, key) => encodeURIComponent(pathParams[key])), body: input.input };
}
