import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/lib/auth';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { notificationsApi } from '@/features/inbox/api';
import { createKeyFactory } from '@/shared/lib/queryKeys';

const inboxKeyFactory = createKeyFactory('inbox');

export const unreadPreviewParams = Object.freeze({ status: 'unread', page_size: 20 });

export const inboxKeys = {
  all: inboxKeyFactory.all,
  list: (params = {}) => [...inboxKeyFactory.all, 'list', params],
  counts: () => [...inboxKeyFactory.all, 'counts'],
};

export function useInboxItems(params = {}, options = {}) {
  return useQuery({
    queryKey: inboxKeys.list(params),
    queryFn: ({ signal }) => notificationsApi.getInbox(params, { signal }),
    staleTime: 30 * 1000,
    ...options,
  });
}

export function useInboxCounts(options = {}) {
  return useQuery({
    queryKey: inboxKeys.counts(),
    queryFn: ({ signal }) => notificationsApi.getInboxCounts({ signal }),
    staleTime: 30 * 1000,
    ...options,
  });
}

export function useMarkInboxRead(options = {}) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const scope = useAuthScope(user);
  return useMutation({
    onMutate: () => isRustV2ApiMode() ? scope : null,
    mutationFn: (id) => notificationsApi.markRead(id),
    onSuccess: async (_, id, owner) => {
      const current = query => !owner || query.queryKey.at(-1) === owner;
      const inbox = { queryKey: inboxKeys.all, predicate: current };
      // Even the initial GET can predate this receipt. Cancel it before
      // refreshing and keep a closed preview from replaying the read row.
      await queryClient.cancelQueries(inbox);
      queryClient.setQueriesData({
        queryKey: inboxKeys.list({ status: 'unread' }),
        predicate: query => current(query) && query.state.status === 'success',
      }, page => {
        if (!page?.results?.some(row => row.id === id)) return undefined;
        return {
          ...page,
          results: page.results.filter(row => row.id !== id),
          count: Math.max(0, (page.count ?? page.results.length) - 1),
        };
      });
      await queryClient.invalidateQueries(inbox);
    },
    ...options,
  });
}

