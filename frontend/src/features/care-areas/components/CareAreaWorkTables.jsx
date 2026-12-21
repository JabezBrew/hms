import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import ExternalLink from 'lucide-react/dist/esm/icons/external-link.js';
import { Link } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ChronicleIntentLink } from '@/features/patients/components/ChronicleIntentLink';
import { TriageAcuityBadge } from '@/features/triage/components/TriageAcuityBadge';
import { cn } from '@/lib/utils';
import { useIntentPrefetch } from '@/shared/hooks/useIntentPrefetch';

const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
});

const STATUS_STYLES = {
  waiting: 'border-amber-200 bg-amber-50 text-amber-700',
  called: 'border-sky-200 bg-sky-50 text-sky-700',
  in_triage: 'border-violet-200 bg-violet-50 text-violet-700',
  triaged: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  in_consultation: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  assigned: 'border-sky-200 bg-sky-50 text-sky-700',
  completed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  emergency: 'border-rose-200 bg-rose-50 text-rose-700',
  urgent: 'border-amber-200 bg-amber-50 text-amber-700',
  routine: 'border-border bg-muted text-muted-foreground',
};

function humanize(value, fallback = '-') {
  if (!value) return fallback;
  return String(value).replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : TIME_FORMATTER.format(date);
}

function waitingTime(value) {
  if (!value) return '-';
  const started = new Date(value).getTime();
  if (Number.isNaN(started)) return '-';
  const minutes = Math.max(0, Math.floor((Date.now() - started) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function patientLabel(item) {
  return item?.patient_display_name || item?.patient_name || item?.display_name || 'Patient';
}

function patientCode(item) {
  return item?.patient_code || item?.patient_mrn || item?.patient_identifier || null;
}

function workItemTarget(item) {
  return {
    patientId: item.patient_id || item.patient,
    encounterId: item.encounter_id || item.visit_encounter_id || item.encounter,
    admissionId: item.admission_id || item.admission_case_id,
  };
}

function AssignedWardLink({ wardId, ...props }) {
  const routePath = `/wards/${wardId}/board`;
  // The mounted board must resolve current assignment and filter scope.
  const intent = useIntentPrefetch({ routePath: wardId ? routePath : null });
  return <Link {...props} {...intent} to={routePath} />;
}

export function CareAreaSection({ title, description, action, children, className }) {
  return (
    <section className={cn('rounded-lg border border-border bg-card', className)}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <h2 className="font-heading text-base font-semibold text-foreground">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export function WorkStatusBadge({ value }) {
  const normalized = String(value || '').toLowerCase();
  return (
    <Badge variant="outline" className={cn('font-mono text-[10px] capitalize', STATUS_STYLES[normalized])}>
      {humanize(value)}
    </Badge>
  );
}

export function OutpatientVisitTable({
  visits,
  clinicName,
  waitingRoomHref,
  emptyLabel = 'No patients in this clinic queue',
}) {
  if (!Array.isArray(visits) || visits.length === 0) {
    return <p className="px-4 py-8 text-sm text-muted-foreground">{emptyLabel}</p>;
  }

  return (
    <Table stickyColumn={1} aria-label={clinicName ? `${clinicName} visits` : 'Clinic visits'}>
      <TableHeader>
        <TableRow>
          {['Patient', 'Visit State', 'Checked In', 'Triage', 'Clinician', 'Next'].map((column) => (
            <TableHead key={column} className="text-xs text-muted-foreground">
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {visits.map((visit) => (
          <TableRow key={visit.id || visit.visit_id}>
            <TableCell>
              <div className="min-w-28 max-w-44 whitespace-normal [overflow-wrap:anywhere]">
                <p className="font-medium text-foreground">{patientLabel(visit)}</p>
                {patientCode(visit) ? <p className="font-mono text-xs text-muted-foreground">{patientCode(visit)}</p> : null}
              </div>
            </TableCell>
            <TableCell><WorkStatusBadge value={visit.visit_status || visit.status} /></TableCell>
            <TableCell className="font-mono text-xs">{formatTime(visit.checked_in_at)}</TableCell>
            <TableCell>{humanize(visit.triage_status, 'Not recorded')}</TableCell>
            <TableCell>{visit.practitioner_name || visit.clinician_name || 'Not assigned'}</TableCell>
            <TableCell>
              <div className="flex items-center gap-2">
                <Button asChild size="sm" variant="outline">
                  <ChronicleIntentLink {...workItemTarget(visit)}>
                    Chronicle
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </ChronicleIntentLink>
                </Button>
                {waitingRoomHref ? (
                  <Button asChild size="sm" variant="ghost">
                    <Link to={waitingRoomHref}>Room</Link>
                  </Button>
                ) : null}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function EmergencyQueueTable({ entries, emptyLabel = 'No emergency queue patients' }) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return <p className="px-4 py-8 text-sm text-muted-foreground">{emptyLabel}</p>;
  }

  const showLocation = entries.some((entry) => entry.location);
  const showDisposition = entries.some((entry) => entry.disposition);
  return (
    <Table aria-label="Emergency queue" stickyColumn={1}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Patient</TableHead>
          <TableHead scope="col">Acuity</TableHead>
          <TableHead scope="col">Waiting</TableHead>
          <TableHead scope="col">Status &amp; staff</TableHead>
          {showLocation && <TableHead scope="col">Location</TableHead>}
          {showDisposition && <TableHead scope="col">Disposition</TableHead>}
          <TableHead scope="col">Next</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((entry) => (
          <TableRow key={entry.id}>
            <TableCell>
              <div className="min-w-0">
                <p className="font-medium text-foreground">{patientLabel(entry)}</p>
                {patientCode(entry) ? <p className="font-mono text-xs text-muted-foreground">{patientCode(entry)}</p> : null}
              </div>
            </TableCell>
            <TableCell><TriageAcuityBadge acuity={entry.acuity || entry.priority} /></TableCell>
            <TableCell className="font-mono text-xs">{waitingTime(entry.created_at)}</TableCell>
            <TableCell className="whitespace-normal">
              <span className="block">{humanize(entry.status)}</span>
              <span className="text-xs text-muted-foreground">{entry.assigned_to_name || entry.assigned_to_display || 'Unassigned'}</span>
            </TableCell>
            {showLocation && <TableCell>{entry.location || '—'}</TableCell>}
            {showDisposition && <TableCell>{humanize(entry.disposition, '—')}</TableCell>}
            <TableCell>
              <Button asChild size="sm" variant="outline">
                <ChronicleIntentLink {...workItemTarget(entry)}>
                  Chronicle
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </ChronicleIntentLink>
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function MyWorkPreviewList({ items, type }) {
  if (!Array.isArray(items) || items.length === 0) {
    return <p className="px-4 py-4 text-sm text-muted-foreground">No current items</p>;
  }

  return (
    <div className="divide-y divide-border">
      {items.map((item) => {
        const PreviewLink = type === 'ward' ? AssignedWardLink : ChronicleIntentLink;
        const target = type === 'ward'
          ? { wardId: item.ward_id }
          : type === 'context' ? { patientId: item.id } : workItemTarget(item);
        const title = type === 'ward' ? item.ward_name : patientLabel(item);
        const meta = type === 'ward'
          ? [item.role_name, item.is_primary ? 'Primary' : null].filter(Boolean).join(' / ')
          : [patientCode(item), item.context_kind ? humanize(item.context_kind) : null].filter(Boolean).join(' / ');
        return (
          <PreviewLink key={item.assignment_id || item.id || item.ward_id || item.patient_id} {...target} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground [overflow-wrap:anywhere]">{title}</span>
              {meta ? <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{meta}</span> : null}
            </span>
            <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </PreviewLink>
        );
      })}
    </div>
  );
}
