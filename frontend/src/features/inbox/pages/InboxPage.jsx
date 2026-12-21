import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import FlaskConical from 'lucide-react/dist/esm/icons/flask-conical.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import Inbox from 'lucide-react/dist/esm/icons/inbox.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import { useState, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';

import { internalPath } from '@/shared/lib/internalPath';
import { useAuth } from '@/lib/auth';
import { useAuthScope } from '@/features/auth/useAuthScope';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageState } from '@/shared/components/page/PageState';
import { PageShell } from '@/shared/components/page/PageShell';
import format from 'date-fns/format';
import isToday from 'date-fns/isToday';
import isYesterday from 'date-fns/isYesterday';
import { inboxKeys, useInboxCounts, useInboxItems, useMarkInboxRead } from '@/features/inbox/hooks';
import AdmissionAdvisoryInbox from '@/features/admissions/advisory/AdmissionAdvisoryInbox';

/**
 * Notification type configurations - Chronicle color palette
 */
const notificationConfig = {
  referral: {
    label: 'Referral Update',
    icon: FileText,
    iconClass: 'text-muted-foreground',
  },
  nursing_alert: {
    label: 'Nursing Alert',
    icon: AlertCircle,
    iconClass: 'text-rose-500',
  },
  nursing_task: {
    label: 'Nursing Task',
    icon: Clock,
    iconClass: 'text-muted-foreground',
  },
  drug_safety: {
    label: 'Drug Safety',
    icon: FlaskConical,
    iconClass: 'text-rose-500',
  },
  lab_result: {
    label: 'Lab Result',
    icon: FlaskConical,
    iconClass: 'text-sky-500',
  },
  default: {
    label: '',
    icon: Inbox,
    iconClass: 'text-muted-foreground',
  },
};

/**
 * Group items by date for timeline display
 */
const groupByDate = (items) => {
  const groups = {};
  items.forEach((item) => {
    let dateKey;
    if (isToday(item.timestamp)) {
      dateKey = 'Today';
    } else if (isYesterday(item.timestamp)) {
      dateKey = 'Yesterday';
    } else {
      dateKey = format(item.timestamp, 'EEEE, MMMM d, yyyy');
    }
    if (!groups[dateKey]) {
      groups[dateKey] = [];
    }
    groups[dateKey].push(item);
  });
  return groups;
};

function InboxFilterHeader({
  activeFilter,
  filters,
  onFilterChange,
  onRefresh,
}) {
  return (
    <PageHeader
      title="Inbox"
      contentClassName="max-w-4xl mx-auto w-full"
    >
      <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Inbox filters">
        {filters.map(filter => (
          <button
            type="button"
            key={filter.id}
            aria-pressed={activeFilter === filter.id}
            onClick={() => onFilterChange(filter.id)}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground sm:px-3"
          >
            {filter.label}
            {filter.count > 0 && <span className="font-mono text-xs tabular-nums">{filter.count}</span>}
          </button>
        ))}
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh inbox"
          title="Refresh inbox"
          onClick={onRefresh}
          className="size-9 shrink-0"
        >
          <RefreshCw className="size-4" />
        </Button>
      </div>
    </PageHeader>
  );
}

function InboxLoadingState() {
  return (
    <div role="status" className="space-y-3 motion-safe:animate-pulse">
      <span className="sr-only">Loading notifications</span>
      <div className="h-4 w-24 rounded bg-muted" />
      <div className="divide-y rounded-xl border bg-card">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="space-y-2 p-4">
            <div className="h-4 w-1/3 rounded bg-muted" />
            <div className="h-3 w-2/3 rounded bg-muted" />
          </div>
        ))}
      </div>
    </div>
  );
}

function InboxEmptyState({ activeFilter }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="size-16 rounded-full bg-muted flex items-center justify-center mb-4">
        <Inbox className="size-8 text-muted-foreground" />
      </div>
      <h2 className="font-display text-xl text-foreground mb-2">
        {activeFilter === 'unread'
          ? "You're all caught up!"
          : activeFilter === 'action'
          ? 'No items requiring action'
          : 'Your inbox is empty'}
      </h2>
      <p className="text-muted-foreground text-sm max-w-md">
        {activeFilter === 'unread'
          ? 'All notifications have been read.'
          : activeFilter === 'action'
          ? 'There are no pending items that need your attention.'
          : 'New notifications and action items will appear here.'}
      </p>
    </div>
  );
}

function getUrgencyBadgeClass(urgency) {
  if (urgency === 'emergency' || urgency === 'critical') {
    return 'badge-chronicle-rose';
  }
  if (urgency === 'urgent' || urgency === 'high') {
    return 'badge-chronicle-amber';
  }
  if (urgency === 'normal') {
    return 'badge-chronicle-sky';
  }
  return 'bg-muted text-muted-foreground';
}

function InboxTimelineItem({ item, isMarkingRead, onMarkRead }) {
  const config = notificationConfig[item.type] || notificationConfig.default;
  const Icon = config.icon;

  return (
    <article className={cn('flex items-start gap-3 px-3 py-3 sm:px-4', !item.isRead && 'bg-primary/5')}>
      <Icon aria-hidden="true" className={cn('mt-0.5 hidden size-4 shrink-0 sm:block', config.iconClass)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className={cn('min-w-0 break-words text-sm', item.isRead ? 'font-medium' : 'font-semibold')}>
            {config.label && <span className="sr-only">{config.label}. </span>}
            {!item.isRead && (
              <>
                <span className="sr-only">Unread. </span>
                <span className="mr-2 inline-block size-2 rounded-full bg-primary" />
              </>
            )}
            {item.title}
          </h3>
          <time dateTime={item.timestamp.toISOString()} className="font-mono text-xs tabular-nums text-muted-foreground">
            {format(item.timestamp, 'h:mm a')}
          </time>
        </div>
        {item.subtitle && (
          <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed text-muted-foreground">
            {item.subtitle}
          </p>
        )}
        {(item.urgency || item.category === 'action' || item.destination || !item.isRead) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {item.urgency && (
              <span className={cn(getUrgencyBadgeClass(item.urgency), 'rounded-md px-2 py-0.5 text-xs capitalize')}>
                {item.urgency.replaceAll('_', ' ')}
              </span>
            )}
            {item.category === 'action' && (
              <span className="flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                <AlertCircle aria-hidden="true" className="size-3.5" />
                Action required
              </span>
            )}
            {(item.destination || !item.isRead) && (
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {item.destination && (
                  <Button asChild variant="outline" size="sm">
                    <Link to={item.destination}>Open</Link>
                  </Button>
                )}
                {!item.isRead && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isMarkingRead}
                    onClick={(event) => onMarkRead(event, item)}
                  >
                    <Check aria-hidden="true" className="size-3.5" />
                    Mark read
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

function InboxTimeline({ groupedItems, isMarkingRead, onMarkRead }) {
  return (
    <div className="space-y-5">
      {Object.entries(groupedItems).map(([date, items]) => (
        <section key={date}>
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">{date}</h2>
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {items.map(item => (
              <InboxTimelineItem
                key={item.id}
                item={item}
                isMarkingRead={isMarkingRead}
                onMarkRead={onMarkRead}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function InboxMainContent({
  activeFilter,
  isLoading,
  isError,
  filteredItems,
  groupedItems,
  isMarkingRead,
  onMarkRead,
}) {
  return (
    <div className="px-4 sm:px-6">
      <div className="mx-auto max-w-4xl py-4">
        {isLoading ? (
          <InboxLoadingState />
        ) : isError ? (
          <PageState variant="error" title="Inbox unavailable" description="Refresh your inbox to try again." fullHeight={false} />
        ) : filteredItems.length === 0 ? (
          <InboxEmptyState activeFilter={activeFilter} />
        ) : (
          <InboxTimeline
            groupedItems={groupedItems}
            isMarkingRead={isMarkingRead}
            onMarkRead={onMarkRead}
          />
        )}
      </div>
    </div>
  );
}

function NotificationList() {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const [activeFilter, setActiveFilter] = useState('all');

  const inboxParams = useMemo(() => {
    if (activeFilter === 'unread') {
      return { status: 'unread' };
    }
    if (activeFilter === 'action') {
      return { action_required: true };
    }
    return {};
  }, [activeFilter]);

  const { data: inboxData, isLoading, isError, refetch: refetchInbox } = useInboxItems(inboxParams, {
    queryKey: [...inboxKeys.list(inboxParams), scope],
  });
  const { data: inboxCountData, refetch: refetchCounts } = useInboxCounts({
    queryKey: [...inboxKeys.counts(), scope],
  });
  const markInboxRead = useMarkInboxRead();

  const inboxItems = useMemo(() => inboxData?.results || [], [inboxData]);

  const handleMarkRead = useCallback((event, item) => {
    event.stopPropagation();
    if (item.id) {
      markInboxRead.mutate(item.id);
    }
  }, [markInboxRead]);

  const allItems = useMemo(() => inboxItems.map((item) => ({
    id: item.id,
    type: item.source_type,
    category: item.is_action_required ? 'action' : 'notification',
    title: item.title,
    subtitle: item.summary,
    timestamp: new Date(item.occurred_at),
    isRead: item.is_read || item.status === 'read' || item.status === 'done' || item.status === 'acknowledged',
    urgency: item.priority,
    destination: internalPath(item.action_url),
  })), [inboxItems]);

  const unreadCount = inboxCountData?.unread ?? 0;
  const actionCount = inboxCountData?.action_required ?? 0;
  const totalCount = inboxCountData?.total ?? allItems.length;

  const resolvedTotalCount = Math.max(totalCount, unreadCount, actionCount);

  const filteredItems = useMemo(() => {
    if (activeFilter === 'unread') {
      return allItems.filter((item) => !item.isRead);
    }
    if (activeFilter === 'action') {
      return allItems.filter((item) => item.category === 'action');
    }
    return allItems;
  }, [activeFilter, allItems]);

  const groupedItems = useMemo(() => groupByDate(filteredItems), [filteredItems]);

  const handleRefresh = () => {
    refetchInbox();
    refetchCounts();
  };

  const filters = [
    { id: 'all', label: 'All', count: resolvedTotalCount },
    { id: 'unread', label: 'Unread', count: unreadCount },
    { id: 'action', label: 'Action Required', count: actionCount },
  ];

  return (
    <>
      <InboxFilterHeader
        activeFilter={activeFilter}
        filters={filters}
        onFilterChange={setActiveFilter}
        onRefresh={handleRefresh}
      />

      <InboxMainContent
        activeFilter={activeFilter}
        isLoading={isLoading}
        isError={isError}
        filteredItems={filteredItems}
        groupedItems={groupedItems}
        isMarkingRead={markInboxRead.isPending}
        onMarkRead={handleMarkRead}
      />
    </>
  );
}

export default function InboxPage({ notifications = true }) {
  return (
    <PageShell>
      {!notifications && <PageHeader title="Inbox" />}
      <AdmissionAdvisoryInbox />
      {notifications && <NotificationList />}
    </PageShell>
  );
}
