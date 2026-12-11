import { v2Request, v2RequestWithDispatchObserver } from '@/lib/api/v2/client';

export async function scopedClient(assertCurrent, validateResponse, onDispatch) {
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client');
  return createGeneratedClient((request) => {
    assertCurrent();
    const config = { ...request, validateResponse, skipAuthRefresh: true };
    return onDispatch ? v2RequestWithDispatchObserver(config, onDispatch) : v2Request(config);
  });
}
