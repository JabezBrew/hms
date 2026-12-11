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

let generatedClientPromise = null;
let generatedModulePromise = null;
const validatedClients = new WeakMap();
const validatedApis = new WeakMap();

function generatedModule() {
  generatedModulePromise ||= import('./generated/client');
  return generatedModulePromise;
}

export function v2ApiWithResponseValidation(validateResponse) {
  if (typeof validateResponse !== 'function') throw new TypeError('A response validator is required.');
  if (!validatedApis.has(validateResponse)) {
    const getClient = () => {
      if (!validatedClients.has(validateResponse)) {
        validatedClients.set(validateResponse, generatedModule().then(({ createGeneratedClient }) =>
          createGeneratedClient(request => v2Request({ ...request, validateResponse }))));
      }
      return validatedClients.get(validateResponse);
    };
    validatedApis.set(validateResponse, new Proxy({}, { get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return async (...args) => {
        const client = await getClient();
        if (typeof client[prop] !== 'function') throw new Error(`Unknown V2 API operation: ${String(prop)}`);
        return client[prop](...args);
      };
    } }));
  }
  return validatedApis.get(validateResponse);
}

async function getGeneratedClient() {
  if (!generatedClientPromise) {
    generatedClientPromise = generatedModule().then(({ createGeneratedClient }) =>
      createGeneratedClient(v2Request)
    );
  }
  return generatedClientPromise;
}

export const v2Api = new Proxy({}, {
  get(_target, prop) {
    if (prop === 'then' || typeof prop === 'symbol') {
      return undefined;
    }
    return async (...args) => {
      const client = await getGeneratedClient();
      const operation = client[prop];
      if (typeof operation !== 'function') {
        throw new Error(`Unknown V2 API operation: ${String(prop)}`);
      }
      return operation(...args);
    };
  },
});
