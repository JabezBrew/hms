import { toast } from 'sonner';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAppointmentReminders } from '@/features/appointments/hooks/useAppointmentReminders';
import { useReferralNotifications, useReferralNotificationCount, useMarkNotificationRead } from '@/features/referrals/hooks';
import { useNotificationWebSocket } from '@/hooks/useWebSocket';
import { useShellRealtimeRefresh } from '@/hooks/websocket/useShellRealtimeRefresh';
import { inboxKeys, unreadPreviewParams, useInboxCounts, useInboxItems, useMarkInboxRead } from '@/hooks/useInboxQueries';
import { ROLE_GROUPS } from '@/shared/constants/roles';
import { clinicalResumeOptions, retryPreviewRead, useClinicalPollInterval } from '@/shared/hooks/useClinicalPollInterval';
import { usePageVisibility } from '@/shared/hooks/usePageVisibility';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { canAccessPath } from '@/shared/lib/workspaceAccess';

function useLegacyReferrals(enabled, open, visit) {
  const messages = useReferralNotifications({ page_size: 20 }, { enabled: enabled && open });
  const count = useReferralNotificationCount({ enabled });
  const markRead = useMarkNotificationRead();
  useNotificationWebSocket({
    enabled,
    onNotification: () => toast.info('Referral update', {
      action: { label: 'View', onClick: () => visit('/referrals/inbox') },
    }),
  });
  return {
    rows: enabled ? (messages.data ?? []).filter(row => !row.is_read).map(row => ({
      id: row.id,
      title: 'Referral ' + row.event,
      summary: '#' + row.referral_number + ' · ' + row.referred_to_department,
      occurred_at: row.created_at,
      priority: row.urgency,
      source_type: 'referral',
    })) : [],
    total: enabled ? count.data ?? 0 : 0,
    loading: enabled && (messages.isLoading || count.isLoading),
    error: enabled && (messages.error || count.error),
    markRead,
  };
}

function useUnreadInbox(enabled, open, scope) {
  const interval = useClinicalPollInterval(enabled && open ? 30_000 : false);
  const options = { ...clinicalResumeOptions, retry: retryPreviewRead, refetchInterval: interval };
  const count = useInboxCounts({ ...options, enabled, queryKey: [...inboxKeys.counts(), scope] });
  const preview = useInboxItems(unreadPreviewParams, {
    ...options, enabled: enabled && open, queryKey: [...inboxKeys.list(unreadPreviewParams), scope],
  });
  const error = enabled && (count.error || (open && preview.error));
  // A closed preview can still hold rows from before a mark-read receipt.
  // A confirmed empty count takes precedence while that preview refreshes.
  const hasUnread = count.isSuccess && count.data.unread > 0;
  return {
    rows: enabled && !error && hasUnread ? (preview.data?.results ?? []).filter(row => !row.is_read) : [],
    total: enabled && !count.isError ? count.data?.unread ?? 0 : 0,
    loading: enabled && (count.isLoading || preview.isLoading),
    error,
    markRead: useMarkInboxRead(),
  };
}

export function useNotificationCenter(open, visit) {
  const { user, facilityCode } = useAuth();
  const rust = isRustV2ApiMode();
  const scope = useAuthScope(user);
  const reads = optionalReadAccess(user);
  const { isPageActive } = usePageVisibility();
  const canOpenInbox = !rust || (reads.notifications && canAccessPath(user, '/inbox'));
  const canReadSchedule = ROLE_GROUPS.CLINICAL.includes(user?.role)
    && (!rust || (reads.appointmentPreview && canAccessPath(user, '/appointments')));
  const canReadReferrals = rust ? canAccessPath(user, '/referrals/inbox')
    : ['doctor', 'inpatient_doctor'].includes(user?.role);
  useShellRealtimeRefresh({ user, facilityCode, scope, visible: isPageActive });
  const appointments = useAppointmentReminders({ user, scope, enabled: canReadSchedule && isPageActive });
  const inbox = useUnreadInbox(rust && canOpenInbox && isPageActive, open, scope);
  const legacy = useLegacyReferrals(!rust && canReadReferrals && isPageActive, open, visit);
  const messages = rust ? inbox : legacy;
  const total = appointments.total + messages.total;
  const errors = [appointments.error, messages.error].filter(Boolean);
  const denied = (!canOpenInbox && !canReadSchedule) || errors.some(e => [401, 403].includes(e.status));
  const loading = appointments.loading || messages.loading;

  function openMessage(item) {
    messages.markRead.mutate(item.id, {
      onError: () => toast.error('Unable to mark this notification as read.'),
    });
    const referral = /^referral(?:\.|$)/i.test(item.source_type);
    visit(referral && canReadReferrals ? '/referrals/inbox' : '/inbox');
  }

  return { appointments, messages, total, loading, denied, canOpenInbox, openMessage };
}
