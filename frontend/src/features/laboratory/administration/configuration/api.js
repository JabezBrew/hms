import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { same, validId } from '../model';
import {
  admitCatalogRead, assertCatalogEnvelope, catalogClient, definitionWriteBlocked, dispatchReviewedCatalogCommand,
  requireCatalogActor, requireLiveCatalogSignal,
} from '../definitions/api';
import { configurationReceipt, configurationState, prepareConfiguration, verifyConfigurationReceipt } from './model';
import { configurationOperations, configurationWire, readOperations, receiptOperation } from './wire';

const invalid = () => new Error('Current catalog configuration is unavailable. Refresh and review again.');
async function read(signal, validate, send) {
  requireLiveCatalogSignal(signal);
  await configurationOperations();
  const client = await catalogClient(response => { assertCatalogEnvelope(response); validate(response.data); });
  requireLiveCatalogSignal(signal);
  return send(client);
}
export const configurationApi = {
  async current(kind, id, { signal } = {}) {
    if (!validId(id) || !Object.hasOwn(readOperations, kind)) throw invalid();
    const subject = id.toLowerCase();
    const response = await read(signal, value => configurationState(kind, value, subject), client => client[readOperations[kind]]({ id: subject }, { signal }));
    return admitCatalogRead(response, configurationState(kind, response.data, subject), signal);
  },
  async write(candidate, { signal, current = () => false, onDispatch = () => {} } = {}) {
    const reviewed = candidate.input;
    const command = await prepareConfiguration(reviewed.action, candidate.before, reviewed.input, candidate.actorId);
    if (!same(command, candidate)) throw invalid();
    const wire = await configurationWire(command.input);
    requireLiveCatalogSignal(signal);
    requireCatalogActor(command.actorId);
    if (!current() || definitionWriteBlocked()) throw invalid();
    if (command.before) {
      const { value, response } = await configurationApi.current(command.before.kind, reviewed.subject_id, { signal });
      assertWriteRecoveryReadCurrent(response);
      if (!same(command.before, value)) throw invalid();
    }
    return dispatchReviewedCatalogCommand(command, { signal, current, onDispatch },
      response => { assertCatalogEnvelope(response); configurationReceipt(response.data, { requestId: wire.body.client_request_id, actorId: command.actorId, command }); },
      client => reviewed.subject_id ? client[wire.operation](wire.pathParams, wire.body, { signal }) : client[wire.operation](wire.body, { signal }));
  },
  async original(requestId, actorId, { signal, command = null } = {}) {
    if (!validId(requestId)) throw invalid();
    requireCatalogActor(actorId);
    const expected = { requestId, actorId, command };
    const response = await read(signal, value => configurationReceipt(value, expected),
      client => client[receiptOperation]({ client_request_id: requestId }, { signal }));
    const receipt = await verifyConfigurationReceipt(response.data, expected);
    requireCatalogActor(actorId);
    return admitCatalogRead(response, receipt, signal);
  },
};
