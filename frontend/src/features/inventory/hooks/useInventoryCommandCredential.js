import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { factorApi } from '@/features/auth/api';
import { passwordProofBudget } from '@/features/auth/clock';
import { createKeyFactory } from '@/shared/lib/queryKeys';

const keys = createKeyFactory('inventory-command-credential');

// Category and supplier writes and original-receipt reads require a fresh
// password independently of the connection's write permission. Start the
// check during review so browsing the directory adds no request.
export function useInventoryCommandCredential(access, needed) {
  const network = useReadOnlyMode({ optional: true });
  const enabled = needed && access.canRecover;
  const query = useQuery({
    queryKey: keys.detail(access.requestScope),
    queryFn: ({ signal }) => factorApi.assurance({ signal }),
    enabled,
    retry: false,
    // The disabled review observer can keep the query alive after a denial.
    // Reopening or recovering must re-check the current server clock.
    staleTime: 0,
    gcTime: 0,
    structuralSharing: false,
    refetchOnWindowFocus: false,
  });
  const proof = enabled && !query.isError && !query.isFetching && query.isFetchedAfterMount ? query.data : null;
  const remaining = passwordProofBudget(proof);
  const [, refreshDeadline] = useState(0);
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => refreshDeadline(n => n + 1), Math.ceil(remaining));
    return () => clearTimeout(timer);
  }, [remaining]);

  return {
    ready: remaining > 0,
    // A page can be suspended through expiry. Recheck at the user's action.
    current: () => passwordProofBudget(proof) > 0,
    checking: query.isFetching,
    unavailable: query.isError,
    retry: query.refetch,
    confirm: network?.requestReauthentication,
  };
}
