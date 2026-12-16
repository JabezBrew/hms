export class V2ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.name = 'V2ApiError';
    this.status = status;
    this.data = data;
  }
}

export function apiErrorFromEnvelope(status, data) {
  const envelopeError = data?.error;
  const message =
    envelopeError?.message ||
    data?.message ||
    data?.detail ||
    (typeof data === 'string' ? data : null) ||
    'An error occurred';

  return new V2ApiError(message, status, data);
}

export function handleV2ApiError(error, defaultMessage = 'An error occurred') {
  if (error?.name === 'AbortError') {
    return error.message;
  }
  if (error instanceof V2ApiError) {
    return error.message || defaultMessage;
  }
  return error?.message || defaultMessage;
}

// Polling needs to distinguish an access denial from a transient network
// failure. Keep the response envelope out of the observer's error state.
export function clinicalReadError(error, message) {
  if (error?.name === 'AbortError') return error;
  const failure = new Error(handleV2ApiError(error, message));
  if ((error?.status === 401 || error?.status === 403)
    && !['session_confirmation_pending', 'network_access_unconfirmed'].includes(error?.data?.error?.code ?? error?.code)) {
    failure.status = error.status;
  }
  return failure;
}
