import { v2Request } from './session';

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
          const { createGeneratedClient } = await preloadV2Client();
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
