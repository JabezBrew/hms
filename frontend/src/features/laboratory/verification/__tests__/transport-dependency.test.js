// The real ordinary predecessor transport remains available. Only the absence
// of the not-yet-integrated V3 opt-in export is modeled; no validating stand-in
// or forged response admission is supplied.
import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => { vi.doUnmock('@/lib/api/v2/client'); vi.resetModules(); vi.unstubAllGlobals(); });
it('fails before dispatch when only ordinary auto-ack transport exists', async () => {
  vi.resetModules(); vi.stubGlobal('fetch', vi.fn());
  vi.doMock('@/lib/api/v2/client', async importOriginal => ({ ...(await importOriginal()), v2ApiWithResponseValidation: undefined }));
  const { verificationClient, verificationTransportReady } = await import('../transport');
  expect(verificationTransportReady()).toBe(false);
  expect(() => verificationClient(() => {})).toThrow('Current verification rules could not be confirmed');
  expect(fetch).not.toHaveBeenCalled();
});
