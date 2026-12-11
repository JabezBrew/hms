import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { billingCatalogMetadataApi, validateCatalogReceipt } from '../api/billingCatalogMetadata';

export const billingCatalogMetadataKeys = createKeyFactory('billingCatalogMetadata');

export function useBillingCategories(access, filters) {
  return useQuery({
    queryKey: billingCatalogMetadataKeys.list({
      scope: access.scope,
      cursor: hashQueryValue(filters.cursor),
      search: hashQueryValue(filters.search),
      active: filters.active,
    }),
    queryFn: ({ signal }) => billingCatalogMetadataApi.categories(filters, access.assertCurrent, signal),
    enabled: access.canRead,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
}

export function useBillingCatalogCommand(access, onSaved) {
  const capture = useScopedNotifications(access.scope);
  const operation = useRef(null);
  const [state, setState] = useState({ phase: 'ready', error: null });
  useLayoutEffect(() => () => { operation.current?.abort(); operation.current = null; }, [access.scope]);

  async function publish(reviewed) {
    if (operation.current || state.phase !== 'ready' || !access.canWrite) return;
    const controller = new AbortController();
    const lease = capture();
    const assertCurrent = () => {
      if (operation.current !== controller || !lease.isCurrent()) throw new DOMException('Catalog access changed.', 'AbortError');
      access.assertCurrent(true);
    };
    operation.current = controller;
    setState({ phase: 'pending', error: null });
    let response;
    let dispatched = false;
    try {
      response = await billingCatalogMetadataApi.publish(reviewed, access.actorId, {
        assertCurrent, onDispatch: () => { dispatched = true; }, signal: controller.signal,
      });
      assertCurrent();
      validateCatalogReceipt(response?.data, reviewed.client_request_id, access.actorId, reviewed);
      setState({ phase: 'saved', error: null });
      onSaved();
    } catch (error) {
      if (response) {
        try { markWriteResponseUncertain(response); } catch { /* Transport retains the recovery marker. */ }
      }
      if (!lease.isCurrent() || operation.current !== controller) return;
      const code = error?.data?.error?.code;
      const unknown = Boolean(response) || (dispatched && (!error?.status || error.status >= 500 || code?.endsWith('_unconfirmed')));
      setState({
        phase: unknown ? 'unknown' : 'ready',
        error: unknown ? 'The save could not be confirmed. Check the original catalog change.'
          : error?.message || 'The catalog change could not be saved.',
      });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  return { ...state, publish, busy: () => Boolean(operation.current), reset: () => setState({ phase: 'ready', error: null }) };
}
