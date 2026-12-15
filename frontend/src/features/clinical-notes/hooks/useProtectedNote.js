import { useQuery } from '@tanstack/react-query';
import { noteWorkspaceApi } from '../api/workspace';
import { noteKeys } from '../keys';

// Opening an entry must confirm authority again, including after a cached read.
export function protectedNoteQuery(queryKey, read, onDenied) {
  return {
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        return await read(signal);
      } catch (error) {
        if (!signal.aborted && [401, 403].includes(error.status)) onDenied?.();
        throw error;
      }
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  };
}

export function useProtectedNote({ scope, patientId, id, enabled = true, onDenied }) {
  return useQuery({
    ...protectedNoteQuery(
      noteKeys.detail(scope, patientId, id),
      signal => noteWorkspaceApi.detail(id, patientId, { signal }),
      onDenied,
    ),
    enabled,
  });
}
