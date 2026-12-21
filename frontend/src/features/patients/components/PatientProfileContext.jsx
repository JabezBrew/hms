import { useQuery } from '@tanstack/react-query';
import { canReadAppointments } from '@/features/appointments/access';
import { loadVisits, scheduledAppointments } from '../api/profileContext';
import { patientKeys } from '../patientKeys';
import { canUsePatientConsent } from '../consent/access';
import { consentKeys, listPatientConsent } from '../consent/api';
import { consentScopes } from '../consent/model';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const readOptions = { retry: false, gcTime: 0, staleTime: 0 };
const timeLabel = value => Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : 'Time unavailable';

function ProfileList({ title, query, empty, children }) {
  return (
    <section className="min-w-0 space-y-2">
      <h2 className="font-heading font-semibold">{title}</h2>
      {query.isError ? <p role="alert">{title} unavailable</p>
        : query.isPending ? <p role="status">Loading…</p>
          : query.data.rows.length ? <ul className="divide-y divide-border">{query.data.rows.map(children)}</ul>
            : <p className="text-muted-foreground">{query.data.more ? 'No matches on the first page.' : empty}</p>}
      {!query.isError && query.data?.rows.length > 0 && query.data.more && <p className="text-xs text-muted-foreground">Showing the first page only.</p>}
    </section>
  );
}

function ConsentStatus({ id, scope }) {
  const query = useQuery({
    ...readOptions,
    queryKey: [...consentKeys.patient(scope, id), 'status'],
    queryFn: async ({ signal }) => {
      const { rows, nextCursor } = await listPatientConsent(id, null, signal);
      return { rows: rows.map(({ id, scope, status }) => ({ id, scope, status })), more: Boolean(nextCursor) };
    },
  });
  return (
    <ProfileList title="Consent status" query={query} empty="No consent records.">
      {row => <li key={row.id} className="flex flex-wrap justify-between gap-1 py-1">
        {consentScopes[row.scope]} <span className="capitalize">{row.status}</span>
      </li>}
    </ProfileList>
  );
}

export function PatientProfileContext({ id, scope, user, code, billing = false }) {
  const visits = useQuery({
    ...readOptions,
    queryKey: patientKeys.profileVisits(id, scope, billing),
    queryFn: async ({ signal }) => ({ rows: await loadVisits(id, billing, signal) }),
  });
  const showAppointments = !billing && canReadAppointments(user) && Boolean(code?.trim());
  const appointments = useQuery({
    ...readOptions,
    queryKey: patientKeys.profileAppointments(id, scope),
    queryFn: ({ signal }) => scheduledAppointments(id, code, signal),
    enabled: showAppointments,
  });
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-4 rounded-xl border border-border bg-card p-4 text-sm">
      <ProfileList title={billing ? 'Current visit dates' : 'Current visits'} query={visits} empty="No current visits.">
        {row => (
          <li className="space-y-1 py-1 wrap-anywhere" key={row.key}>
            <p>{row.label} · {timeLabel(row.time)}</p>
            {row.location && <p>{row.location}</p>}
            {row.status && <p className="capitalize text-muted-foreground">{row.status.replaceAll('_', ' ')}</p>}
          </li>
        )}
      </ProfileList>
      {showAppointments && (
        <ProfileList title="Scheduled appointments" query={appointments} empty="No scheduled appointments.">
          {row => <li key={row.id} className="py-1 tabular-nums">{timeLabel(row.starts_at)}</li>}
        </ProfileList>
      )}
      {!billing && canUsePatientConsent(user) && <ConsentStatus id={id} scope={scope} />}
    </div>
  );
}
