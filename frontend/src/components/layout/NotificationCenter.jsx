import Bell from 'lucide-react/dist/esm/icons/bell.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import formatDistanceToNow from 'date-fns/formatDistanceToNow';
import { toast } from 'sonner';
import { useAuth } from '@/lib/auth';
import { clinicalResumeOptions, retryPreviewRead, useClinicalPollInterval } from '@/shared/hooks/useClinicalPollInterval';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { usePageVisibility } from '@/shared/hooks/usePageVisibility';
import { fetchUpcomingAppointments } from '@/features/appointments/api/upcoming';
import { appointmentKeys } from '@/features/appointments/hooks/useAppointmentQueries';
import {
  useReferralNotifications,
  useReferralNotificationCount,
  useMarkNotificationRead,
} from '@/features/referrals/hooks';
import { useNotificationWebSocket } from '@/hooks/useWebSocket';
import { referralPreviewParams, useShellRealtimeRefresh } from '@/hooks/websocket/useShellRealtimeRefresh';
import { referralsApi } from '@/features/referrals/api';
import { referralKeys } from '@/hooks/useReferralQueries';

const REFERRAL_POLL_INTERVAL = 30_000;

/**
 * Notification type configurations - Chronicle color palette
 */
const notificationConfig = {
  // Referral events
  referral_submitted: {
    label: 'New Referral',
    icon: FileText,
    iconClass: 'text-amber-500',
  },
  referral_accepted: {
    label: 'Referral Accepted',
    icon: CheckCircle,
    iconClass: 'text-emerald-500',
  },
  referral_declined: {
    label: 'Referral Declined',
    icon: XCircle,
    iconClass: 'text-rose-500',
  },
  referral_scheduled: {
    label: 'Referral Scheduled',
    icon: Calendar,
    iconClass: 'text-sky-500',
  },
  referral_completed: {
    label: 'Referral Completed',
    icon: CheckCircle,
    iconClass: 'text-emerald-500',
  },
  // Appointment
  appointment: {
    label: 'Upcoming Appointment',
    icon: User,
    iconClass: 'text-sky-500',
  },
};

/**
 * NotificationCenter - Unified notification bell
 */
const NotificationCenter = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { user, facilityCode } = useAuth();
  const rust = isRustV2ApiMode();
  const scope = useAuthScope(user);
  const reads = optionalReadAccess(user);
  const { isPageActive } = usePageVisibility();

  const isDoctor = user && ['doctor', 'inpatient_doctor'].includes(user.role);
  const appointmentRole = user && ['admin', 'doctor', 'nurse', 'receptionist', 'inpatient_doctor'].includes(user.role);
  const hasAppointmentAccess = appointmentRole && (!rust || reads.appointmentPreview);
  const hasReferralAccess = isDoctor && (!rust || reads.notifications);
  useShellRealtimeRefresh({ user, facilityCode, scope, visible: isPageActive, referralPreview: hasReferralAccess });
  const referralPollInterval = useClinicalPollInterval(
    rust && hasReferralAccess && open && isPageActive ? REFERRAL_POLL_INTERVAL : false,
  );

  // Appointment notifications
  const appointmentQuery = useQuery({
    queryKey: rust ? [...appointmentKeys.upcoming(), scope] : appointmentKeys.upcoming(),
    queryFn: ({ signal }) => fetchUpcomingAppointments({ signal }),
    staleTime: 5 * 60 * 1000,
    refetchInterval: open && isPageActive ? 5 * 60 * 1000 : false,
    refetchOnWindowFocus: false,
    enabled: hasAppointmentAccess && isPageActive,
  });

  // Referral notifications (only for doctors)
  const referralQuery = useReferralNotifications(
    referralPreviewParams(rust ? scope : null),
    { enabled: hasReferralAccess && isPageActive, refetchInterval: referralPollInterval }
  );
  const legacyReferralCount = useReferralNotificationCount({ enabled: !rust && hasReferralAccess && isPageActive });
  // The legacy count adapter converts errors to zero. Keep Rust failures visible.
  const rustReferralCount = useQuery({
    queryKey: [...referralKeys.notificationCount(), scope],
    queryFn: async ({ signal }) => (await referralsApi.getNotifications({ status: 'unread', page_size: 100 }, { signal })).length,
    staleTime: 5 * 60 * 1000,
    refetchInterval: referralPollInterval,
    ...clinicalResumeOptions,
    retry: retryPreviewRead,
    enabled: rust && hasReferralAccess && isPageActive,
  });
  const referralCountQuery = rust ? rustReferralCount : legacyReferralCount;
  const markAsRead = useMarkNotificationRead();

  // WebSocket for real-time referral updates
  useNotificationWebSocket({
    enabled: hasReferralAccess && isPageActive,
    onNotification: (notification) => {
      const config = notificationConfig[`referral_${notification.event}`] || notificationConfig.referral_submitted;
      toast.info(config.label, {
        description: `Referral #${notification.referral_number} to ${notification.referred_to_department}`,
        action: {
          label: 'View',
          onClick: () => {
            setOpen(false);
            navigate('/referrals/inbox');
          },
        },
      });
    },
  });

  const appointments = useMemo(() => hasAppointmentAccess && (!rust || !appointmentQuery.isError) ? (appointmentQuery.data || []) : [], [hasAppointmentAccess, rust, appointmentQuery.isError, appointmentQuery.data]);
  const referralNotifications = useMemo(() => hasReferralAccess && (!rust || !referralQuery.isError) ? (referralQuery.data || []) : [], [hasReferralAccess, rust, referralQuery.isError, referralQuery.data]);
  const unreadReferralCount = hasReferralAccess && (!rust || (!referralQuery.isError && !referralCountQuery.isError)) ? (referralCountQuery.data || 0) : 0;
  const previewUnavailable = rust && (
    !reads.notifications
    || (appointmentRole && !hasAppointmentAccess)
    || (hasAppointmentAccess && appointmentQuery.isError)
    || (hasReferralAccess && (referralQuery.isError || referralCountQuery.isError))
  );

  // Combine and sort all notifications by time
  const allNotifications = useMemo(() => {
    const items = [];

    // Add referral notifications (for doctors)
    if (hasReferralAccess) {
      referralNotifications.forEach((n) => {
        items.push({
          id: n.id,
          type: `referral_${n.event}`,
          title: notificationConfig[`referral_${n.event}`]?.label || 'Referral Update',
          subtitle: `#${n.referral_number} - ${n.referred_to_department}`,
          timestamp: new Date(n.created_at),
          isRead: n.is_read,
          urgency: n.urgency,
          onClick: () => {
            if (!n.is_read) markAsRead.mutate(n.id);
            setOpen(false);
            navigate('/referrals/inbox');
          },
        });
      });
    }

    // Add appointments
    if (hasAppointmentAccess) {
      appointments.forEach((a) => {
        items.push({
          id: a.id,
          type: 'appointment',
          title: a.patientName,
          subtitle: `${a.type} - ${a.startTime}`,
          timestamp: new Date(a.startDateTime || Date.now()),
          isRead: true, // Appointments don't have read state
          onClick: () => {
            setOpen(false);
            navigate(`/appointments/${a.id}`);
          },
        });
      });
    }

    // Sort by timestamp descending
    return items.sort((a, b) => b.timestamp - a.timestamp).slice(0, 15);
  }, [referralNotifications, appointments, hasReferralAccess, hasAppointmentAccess, markAsRead, navigate]);

  // Calculate total count
  const totalCount = appointments.length + (hasReferralAccess ? unreadReferralCount : 0);
  const isLoading = (hasAppointmentAccess && appointmentQuery.isLoading) || (hasReferralAccess && referralQuery.isLoading);

  // Count unread notifications
  const unreadCount = allNotifications.filter(n => !n.isRead).length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={previewUnavailable ? 'Notifications unavailable' : totalCount > 0 ? `Notifications, ${totalCount} items` : 'Notifications'}>
          <Bell aria-hidden="true" />
          {totalCount > 0 && (
            <span className="absolute -top-1 -right-1 h-5 min-w-5 flex items-center justify-center p-0 text-[10px] font-mono bg-primary text-primary-foreground rounded-full">
              {totalCount > 99 ? '99+' : totalCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0 bg-card border-border" align="end">
        {/* Chronicle-style Header */}
        <div className="px-4 py-3 border-b border-border">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-lg text-foreground">Notifications</h3>
            {unreadCount > 0 && (
              <span className="badge-chronicle-amber text-[10px] px-2 py-0.5 rounded-full font-mono">
                {unreadCount} new
              </span>
            )}
          </div>
        </div>

        {previewUnavailable && (
          <p role="status" className="px-4 py-3 text-xs text-muted-foreground">Notifications unavailable with your current access.</p>
        )}
        <ScrollArea className="max-h-80">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex gap-3 animate-pulse">
                  <div className="size-8 bg-muted rounded-full" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 bg-muted rounded w-2/3" />
                    <div className="h-2 bg-muted rounded w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : allNotifications.length === 0 && previewUnavailable ? null : allNotifications.length === 0 ? (
            <div className="py-12 px-4 text-center">
              <div className="size-12 rounded-full bg-muted flex items-center justify-center mx-auto mb-3">
                <Bell className="size-6 text-muted-foreground" />
              </div>
              <p className="font-heading text-sm text-foreground mb-1">No notifications</p>
              <p className="text-xs text-muted-foreground">You're all caught up!</p>
            </div>
          ) : (
            <div className="py-2">
              {allNotifications.map((item, index) => {
                const config = notificationConfig[item.type] || notificationConfig.appointment;
                const Icon = config.icon;

                return (
                  <button
                    type="button"
                    key={`${item.type}-${item.id}`}
                    className={cn(
                      'w-full px-4 py-3 cursor-pointer transition-all hover:bg-muted/50 text-left',
                      !item.isRead && 'bg-primary/5 border-l-2 border-l-primary',
                      'animate-chronicle-enter'
                    )}
                    style={{ animationDelay: `${index * 30}ms` }}
                    onClick={item.onClick}
                  >
                    <div className="flex gap-3">
                      {/* Icon with Chronicle styling */}
                      <div className="size-8 rounded-full bg-muted/50 flex items-center justify-center flex-shrink-0">
                        <Icon className={cn('size-4', config.iconClass)} />
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-heading font-medium text-sm truncate text-foreground">
                            {item.title}
                          </span>
                          {!item.isRead && (
                            <span className="size-2 rounded-full bg-primary flex-shrink-0 animate-node-pulse" />
                          )}
                        </div>
                        <p className="font-mono text-[11px] text-muted-foreground truncate mt-0.5">
                          {item.subtitle}
                        </p>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {formatDistanceToNow(item.timestamp, { addSuffix: true })}
                          </span>
                          {item.urgency === 'urgent' && (
                            <span className="badge-chronicle-amber text-[9px] px-1.5 py-0.5 rounded-full">
                              URGENT
                            </span>
                          )}
                          {item.urgency === 'emergency' && (
                            <span className="badge-chronicle-rose text-[9px] px-1.5 py-0.5 rounded-full">
                              EMERGENCY
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </ScrollArea>

        {/* Chronicle-style Footer */}
        <div className="border-t border-border p-2">
          <Button
            variant="ghost"
            disabled={rust && !reads.notifications}
            className="w-full justify-center font-mono text-xs gap-2 hover:bg-muted"
            onClick={() => {
              setOpen(false);
              navigate('/inbox');
            }}
          >
            View All
            <ArrowRight className="size-3" />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default NotificationCenter;
