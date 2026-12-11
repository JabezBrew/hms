import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { same, validId, validKind } from '../model';
import {
  admitCatalogRead, assertCatalogEnvelope, catalogClient, definitionWriteBlocked, dispatchReviewedCatalogCommand,
  requireCatalogActor, requireLiveCatalogSignal,
} from '../definitions/api';
import { prepareValues, unavailable, valuesReceipt, valuesState, verifyValuesReceipt } from './model';
import { currentOperation, receiptOperation, valuesOperations, valuesWire } from './wire';

async function read(signal, validate, send) {
  requireLiveCatalogSignal(signal);
  await valuesOperations();
  const client = await catalogClient(response => { assertCatalogEnvelope(response); validate(response.data); });
  requireLiveCatalogSignal(signal);
  return send(client);
}

export const valuesApi = {
  async current(kind, id, { signal } = {}) {
    if (!validKind(kind) || !validId(id)) throw unavailable();
    const subject = id.toLowerCase();
    const response = await read(signal, value => valuesState(kind, value, subject),
      client => client[currentOperation]({ kind, id: subject }, { signal }));
    return admitCatalogRead(response, valuesState(kind, response.data, subject), signal);
  },
  async write(candidate, { signal, current = () => false, onDispatch = () => {} } = {}) {
    const command = await prepareValues(candidate.before, candidate.input.input, candidate.actorId);
    if (!same(command, candidate)) throw unavailable();
    const wire = await valuesWire(command.input);
    requireLiveCatalogSignal(signal);
    requireCatalogActor(command.actorId);
    if (!current() || definitionWriteBlocked()) throw unavailable();
    const observed = await valuesApi.current(command.before.kind, command.before.subject_id, { signal });
    assertWriteRecoveryReadCurrent(observed.response);
    if (!same(command.before, observed.value)) throw unavailable();
    const expected = { requestId: wire.body.client_request_id, actorId: command.actorId, command };
    return dispatchReviewedCatalogCommand(command, { signal, current, onDispatch },
      response => { assertCatalogEnvelope(response); valuesReceipt(response.data, expected); },
      client => client[wire.operation](wire.pathParams, wire.body, { signal }));
  },
  async original(requestId, actorId, { signal, command = null } = {}) {
    if (!validId(requestId)) throw unavailable();
    requireCatalogActor(actorId);
    const expected = { requestId, actorId, command };
    const response = await read(signal, value => valuesReceipt(value, expected),
      client => client[receiptOperation]({ client_request_id: requestId }, { signal }));
    const receipt = await verifyValuesReceipt(response.data, expected);
    requireCatalogActor(actorId);
    return admitCatalogRead(response, receipt, signal);
  },
};
