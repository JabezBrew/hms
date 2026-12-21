import { useLayoutEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { keyWith } from '@/shared/lib/queryKeys';

export const rosterKey = (scope, ...parts) => keyWith('department-roster', scope, ...parts);

export function isRosterDenial(error) {
  return error?.status === 401 || error?.status === 403;
}

export function useRosterPage({ scope, key, request, onDenied, initialCursors }) {
  const [cursors, setCursors] = useState(() => Array.isArray(initialCursors) && initialCursors[0] === null
    && initialCursors.slice(1).every(value => typeof value === 'string' && value.length > 0 && value.length <= 4096)
    ? initialCursors : [null]);
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: rosterKey(scope, ...key, cursor),
    queryFn: ({ signal }) => request(cursor || undefined, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const denied = isRosterDenial(query.error);
  useLayoutEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);

  const data = query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : undefined;
  return {
    rows: data?.rows ?? [],
    loading: !query.isError && !data,
    error: query.isError,
    retry: query.refetch,
    cursors,
    hasPrevious: cursors.length > 1,
    hasNext: Boolean(data?.cursor && !cursors.includes(data.cursor)),
    previous: () => setCursors(old => old.length > 1 ? old.slice(0, -1) : old),
    next: () => setCursors(old => !data?.cursor || old.includes(data.cursor) ? old : [...old, data.cursor]),
  };
}
