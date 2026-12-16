import { apiErrorFromEnvelope } from './errors';
import { isNetworkWorkflowWrite } from './networkAccessGuard';
import { getV2ReadOwnerEpoch, v2Request } from './session';

export {
  __resetV2ApiClientForTests,
  configureV2ApiClient,
  getV2ClientScopeKey,
  getV2ClientScopeForToken,
  subscribeV2ClientScope,
  hasV2RefreshSessionHint,
  performV2TokenRefresh,
  v2Request,
  v2RequestWithDispatchObserver,
} from './session';

let generated;
export function preloadV2Client() {
  generated ??= import('./generated/client').catch(error => {
    generated = undefined;
    throw error;
  });
  return generated;
}

function lazyApi(request) {
  let client;
  return new Proxy({}, {
    get(_target, name) {
      if (name === 'then' || typeof name === 'symbol') return undefined;
      return async (...args) => {
        if (!client) {
          // The transport only sees the owner at dispatch. A workflow may
          // have been submitted before an account switch during chunk load.
          const owner = getV2ReadOwnerEpoch();
          const { createGeneratedClient, operations } = await preloadV2Client();
          if (owner !== getV2ReadOwnerEpoch() && Object.hasOwn(operations, name)
            && isNetworkWorkflowWrite(operations[name].method, operations[name].path)) {
            throw apiErrorFromEnvelope(403, { error: {
              code: 'request_scope_changed', message: 'The request context changed. Review this workflow before submitting it again.',
            } });
          }
          client ??= createGeneratedClient(request);
        }
        const operation = client[name];
        if (typeof operation !== 'function') throw new Error(`Unknown V2 API operation: ${name}`);
        return operation(...args);
      };
    },
  });
}

export const v2Api = lazyApi(v2Request);

// Bind the observer to this operation's local request config. It is never
// part of a generated path, header, query string or payload.
export function v2ApiWithReadDenial(onReadDenied) {
  return lazyApi(request => v2Request({ ...request, onReadDenied }));
}

const validatedApis = new WeakMap();

export function v2ApiWithResponseValidation(validateResponse) {
  if (typeof validateResponse !== 'function') throw new TypeError('A response validator is required.');
  if (!validatedApis.has(validateResponse)) {
    validatedApis.set(validateResponse, lazyApi(request => v2Request({ ...request, validateResponse })));
  }
  return validatedApis.get(validateResponse);
}
