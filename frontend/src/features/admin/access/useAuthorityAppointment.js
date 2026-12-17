import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { factorApi } from '@/features/auth/api';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { waitForNetworkWriteAccess } from '@/lib/api/v2/networkAccessGuard';
import { getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity, requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { serverClock } from '@/shared/lib/serverClock';
import { AppointmentUnconfirmedError, authorityAppointmentApi } from './api';
import { appointmentProofBudget, hasAppointmentAccess } from './authorityAppointment';
import { adminAccessKeys } from './useAdminAccess';

export function useAppointmentChoices({ user, kind, search = '', enabled, loadChoices }) {
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const scope = requestAuthorizationScope(user, transport);
  const [cursors, setCursors] = useState([null]);
  const cursor = cursors.at(-1);
  const read = useQuery({
    queryKey: [...adminAccessKeys.all(scope), 'appointment-choices', kind, hashQueryValue(search), cursor || 'first'],
    queryFn: ({ signal }) => loadChoices ? loadChoices(cursor, search, { signal })
      : kind === 'staff' ? authorityAppointmentApi.staff(cursor, search, { signal })
      : authorityAppointmentApi.positions(cursor, { signal }),
    enabled, retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always',
  });
  const current = enabled && read.isFetchedAfterMount && !read.isFetching && !read.isError;
  return {
    cursor, rows: current ? read.data?.rows || [] : [],
    current, error: read.isError, retry: read.refetch,
    page: cursors.length, previous: () => setCursors(values => values.slice(0, -1)),
    next: current && read.data?.next ? () => setCursors(values => [...values, read.data.next]) : null,
  };
}

export function useAppointmentProof(user, enabled) {
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const scope = requestAuthorizationScope(user, transport);
  const proof = useQuery({
    queryKey: [...adminAccessKeys.all(scope), 'appointment-proof'],
    queryFn: ({ signal }) => factorApi.assurance({ signal }),
    enabled, retry: false, staleTime: 0, gcTime: 0, structuralSharing: false, refetchOnMount: 'always',
  });
  const [, tick] = useState(0);
  const remaining = enabled && proof.isFetchedAfterMount && !proof.isFetching && !proof.isError
    ? appointmentProofBudget(proof.data) : 0;
  useEffect(() => {
    if (!(remaining > 0)) return undefined;
    const timer = setTimeout(() => tick(value => value + 1), Math.min(remaining, 60_000));
    return () => clearTimeout(timer);
  }, [remaining]);
  return { scope, ready: remaining > 0, checking: enabled && proof.isFetching, refresh: proof.refetch };
}

const initial = { busy: false, saved: null, error: null, unknown: false, refreshFailed: false };
export function useCreateManagedGrant({ user, enabled, onBusyChange, refreshProof, api = authorityAppointmentApi }) {
  const [state, setState] = useState(initial);
  const pending = useRef(null);
  const client = useQueryClient();
  useEffect(() => () => pending.current?.abort(), []);

  const create = async review => {
    const barrier = getWriteUncertaintySnapshot();
    if (pending.current || state.saved || state.unknown || !enabled || !hasAppointmentAccess(user)
      || !review || barrier.unavailable || barrier.entries.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    onBusyChange(true);
    setState({ ...initial, busy: true });
    try {
      const transportScope = getV2ClientScopeKey();
      const network = { transportScope, authorityScope: authorizationIdentity(user), signal };
      await waitForNetworkWriteAccess(network);
      let assurance;
      try {
        assurance = await factorApi.assurance({ signal });
      } catch (error) {
        if (!signal.aborted && getV2ClientScopeKey() === transportScope) void refreshProof();
        throw error;
      }
      const requireCurrent = () => {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (getV2ClientScopeKey() !== transportScope || !(appointmentProofBudget(assurance) > 0)) {
          if (getV2ClientScopeKey() === transportScope) void refreshProof();
          throw new Error('The current verification expired. Close this review and confirm your credentials again.');
        }
      };
      requireCurrent();
      await api.confirmChoices(review, { user, signal });
      await waitForNetworkWriteAccess(network);
      requireCurrent();
      const { body } = review;
      if (!body.starts_at && body.ends_at
        && !(serverClock(assurance)?.remaining(body.ends_at) > 0)) {
        throw new Error('Enter an end time after the current time or specify a start time.');
      }
      const saved = await api.create(review, { signal });
      if (signal.aborted) return;
      setState(previous => ({ ...previous, saved }));
      try {
        if (api.invalidate) await api.invalidate(client, saved);
        else await client.invalidateQueries({ queryKey: adminAccessKeys.all(transportScope) }, { throwOnError: true });
      } catch {
        if (!signal.aborted) setState(previous => ({ ...previous, refreshFailed: true }));
      }
    } catch (error) {
      if (!signal.aborted) setState(previous => ({ ...previous, error: error.message || 'The grant could not be saved.',
        unknown: error instanceof AppointmentUnconfirmedError }));
    } finally {
      if (!signal.aborted) setState(previous => ({ ...previous, busy: false }));
      pending.current = null;
      onBusyChange(false);
    }
  };
  return { ...state, create };
}
