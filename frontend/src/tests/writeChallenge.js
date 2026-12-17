// Model the Rust request-ID middleware and ApiError::unauthorized response.
export function writeChallenge(url, request) {
  const id = request.headers['X-Request-ID'];
  if (!id) throw new Error('Expected a transport-issued dispatch ID.');
  const response = Response.json({
    error: { code: 'authentication_required', message: 'Authentication is required.', details: {} },
    request_id: id,
  }, { status: 401, headers: { 'x-request-id': id } });
  return Object.defineProperty(response, 'url', { value: new URL(url, window.location.href).href });
}
