import { useId } from 'react';
import { Link } from 'react-router-dom';

import { formatSeriesTime } from './model';

function SeriesMember({ member }) {
  const timeId = useId();
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 p-3 text-sm">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p id={timeId} className="font-medium tabular-nums">{formatSeriesTime(member.starts_at)}</p>
        <p className="mt-1 capitalize text-muted-foreground">{member.status.replaceAll('_', ' ')}</p>
        {member.cancellation_reason && (
          <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{member.cancellation_reason}</p>
        )}
      </div>
      <Link
        to={`/appointments/${member.id}`}
        aria-describedby={timeId}
        className="rounded-md py-2 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      >
        View appointment
      </Link>
    </li>
  );
}

export function SeriesIdentity({ series }) {
  return (
    <div className="[overflow-wrap:anywhere]">
      <h2 className="font-semibold">
        {series.patient_display_name}
        {series.patient_code && <span className="text-sm font-normal text-muted-foreground"> · MRN {series.patient_code}</span>}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{series.clinic_name} · {series.service_name}</p>
    </div>
  );
}

export function SeriesMembers({ series }) {
  const appointments = [...series.appointments].sort((a, b) =>
    Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.id.localeCompare(b.id),
  );
  return (
    <section aria-label="Saved appointments" className="grid min-w-0 gap-3">
      <SeriesIdentity series={series} />
      <ul className="divide-y rounded-xl border bg-card">
        {appointments.map((member) => <SeriesMember key={member.id} member={member} />)}
      </ul>
    </section>
  );
}
