import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAuth } from '@/lib/auth';
import {
  getWriteUncertaintySnapshot,
  paymentRecordRecoveryCandidate,
  subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { keyWith } from '@/shared/lib/queryKeys';

export function usePaymentCommandRecovery(invoiceId, enabled = true) {
  const { user } = useAuth();
  const access = useReadOnlyMode({ optional: true });
  const scope = useAuthScope(user);
  const { entries, unavailable } = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const billingEntries = entries.filter(({ operation }) => operation === 'POST /api/v2/billing/:workflow');
  const canCheck = enabled && Boolean(user?.id && access?.networkConfirmed && access.canRead && billingEntries.length);
  const query = useQuery({
    queryKey: keyWith('billing', 'payment-command-recovery', scope, hashQueryValue(invoiceId), billingEntries.map(({ id }) => id)),
    queryFn: () => paymentRecordRecoveryCandidate(invoiceId),
    enabled: canCheck,
    gcTime: 0,
    retry: false,
  });
  return {
    candidate: canCheck ? query.data : null,
    checking: canCheck && query.isPending,
    unavailable: enabled && (unavailable || (canCheck && query.isError)),
    scope,
    actorId: user?.id,
  };
}
