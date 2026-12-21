import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Bell from 'lucide-react/dist/esm/icons/bell.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useNotificationCenter } from '@/features/inbox/hooks/useNotificationCenter';

const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function Timestamp({ value }) {
  const when = Date.parse(value);
  if (!Number.isFinite(when)) return null;
  return (
    <time dateTime={value} className="block text-xs font-normal tabular-nums text-muted-foreground">
      {date.format(when)} · {time.format(when)}
    </time>
  );
}

function Section({ title, total, children }) {
  return (
    <section aria-label={title} className="border-b border-border last:border-0">
      <h4 className="flex justify-between bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground">
        {title}<span className="font-mono">{total}</span>
      </h4>
      {children}
    </section>
  );
}

const rowClass = 'h-auto w-full items-start justify-start gap-3 rounded-none px-4 py-3 text-left whitespace-normal focus-visible:ring-inset';
const statusClass = 'px-4 py-3 text-sm text-muted-foreground';

export default function NotificationCenter() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  function visit(path) {
    setOpen(false);
    navigate(path);
  }
  const { appointments, messages, total, loading, denied, canOpenInbox, openMessage } = useNotificationCenter(open, visit);
  const unavailable = denied || appointments.error || messages.error;
  const label = total > 0 ? `Notifications, ${total} ${total === 1 ? 'item' : 'items'}`
    : unavailable ? 'Notifications unavailable' : 'Notifications';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={label}>
          <Bell aria-hidden="true" />
          {total > 0 && (
            <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] text-primary-foreground">
              {total > 99 ? '99+' : total}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-label="Notifications"
        className="flex max-h-[var(--radix-popover-content-available-height)] w-96 max-w-[var(--radix-popover-content-available-width)] flex-col overflow-hidden border-border bg-card p-0"
      >
        <h3 className="shrink-0 border-b border-border px-4 py-3 font-display text-lg">Notifications</h3>
        <div className="min-h-0 max-h-80 overflow-y-auto overscroll-contain" aria-busy={loading}>
          {denied && <p role="status" className={statusClass}>Notifications unavailable with your current access.</p>}
          {!denied && appointments.error && <p role="status" className={statusClass}>Upcoming appointments could not be loaded.</p>}
          {appointments.rows.length > 0 && (
            <Section title="Upcoming appointments" total={appointments.total}>
              {appointments.rows.map(item => (
                <Button key={item.id} variant="ghost" className={rowClass} onClick={() => visit('/appointments/' + item.id)}>
                  <Calendar aria-hidden="true" className="mt-1 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 space-y-1 break-words">
                    <span className="block">{item.patientName}</span>
                    <Timestamp value={item.startDateTime} />
                    <span className="block text-xs font-normal text-muted-foreground">{item.type}</span>
                  </span>
                </Button>
              ))}
              {appointments.total > appointments.rows.length && (
                <Button variant="link" size="sm" className="mx-2 mb-1" onClick={() => visit('/appointments')}>Open schedule</Button>
              )}
            </Section>
          )}
          {!denied && messages.error && <p role="status" className={statusClass}>Inbox notifications could not be loaded.</p>}
          {messages.rows.length > 0 && (
            <Section title="Unread messages" total={messages.total}>
              {messages.rows.map(item => (
                <Button key={item.id} variant="ghost" className={rowClass} onClick={() => openMessage(item)}>
                  <span aria-hidden="true" className="mt-2 size-2 shrink-0 rounded-full bg-primary" />
                  <span className="min-w-0 flex-1 space-y-1 break-words">
                    {['high', 'urgent', 'emergency'].includes(item.priority) && (
                      <span className="text-xs font-semibold text-destructive">Urgent · </span>
                    )}
                    {item.title}
                    <span className="line-clamp-2 text-xs font-normal text-muted-foreground">{item.summary}</span>
                    <Timestamp value={item.occurred_at} />
                  </span>
                </Button>
              ))}
            </Section>
          )}
          {loading && <p role="status" className={statusClass}>Loading notifications…</p>}
          {!loading && !unavailable && total === 0 && <p className={statusClass}>No notifications</p>}
        </div>
        {canOpenInbox && (
          <div className="shrink-0 border-t border-border p-2">
            <Button variant="ghost" aria-label="Open Inbox" className="w-full gap-2 text-xs" onClick={() => visit('/inbox')}>
              Open Inbox {messages.total > 0 && <span className="font-mono">({messages.total} unread)</span>} <ArrowRight className="size-3" />
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
