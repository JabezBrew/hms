import { cn } from '@/lib/utils';
import { appointmentStatusConfig } from './appointmentDetailUtils';

const BOOKING_STEPS = ['booked', 'arrived', 'fulfilled'];
const LEGACY_STEPS = ['proposed', 'pending', ...BOOKING_STEPS];

function BookingStages({ status, steps }) {
  if (!steps.includes(status)) return null;

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="mb-2 font-heading text-sm font-semibold">Booking stages</h2>
      <ol className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {steps.map(step => {
          const config = appointmentStatusConfig[step];
          const current = status === step;
          return (
            <li
              key={step}
              aria-current={current ? 'step' : undefined}
              className={cn('flex items-center gap-1.5', current ? 'font-medium text-foreground' : 'text-muted-foreground')}
            >
              <span className={cn('size-2 rounded-full', current ? config.dot : 'bg-muted-foreground/40')} />
              {config.label}
              {current && <span className="text-xs font-normal text-muted-foreground">(current)</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function AppointmentDetailContent({ appointment, rustV2Mode }) {
  const description = appointment.description || appointment.reason;
  const comments = appointment.comment || appointment.notes;

  return (
    <>
      <BookingStages status={appointment.status} steps={rustV2Mode ? BOOKING_STEPS : LEGACY_STEPS} />
      {!rustV2Mode && (description || comments) && (
        <dl className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm">
          {description && (
            <div>
              <dt className="font-medium">Description</dt>
              <dd className="mt-1 whitespace-pre-wrap">{description}</dd>
            </div>
          )}
          {comments && (
            <div>
              <dt className="font-medium">Comments</dt>
              <dd className="mt-1 whitespace-pre-wrap">{comments}</dd>
            </div>
          )}
        </dl>
      )}
    </>
  );
}
