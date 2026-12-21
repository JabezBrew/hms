import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import { Link } from 'react-router-dom';
import { ChronicleIntentLink } from '@/features/patients/components/ChronicleIntentLink';
import { cn } from '@/lib/utils';
import { useIntentPrefetch } from '@/shared/hooks/useIntentPrefetch';

function humanize(value, fallback = '-') {
  if (!value) return fallback;
  return String(value).replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function patientLabel(item) {
  return item?.patient_display_name || item?.patient_name || item?.display_name || 'Patient';
}

function patientCode(item) {
  return item?.patient_code || item?.patient_mrn || item?.patient_identifier || null;
}

function patientDetails(item) {
  const startsAt = Date.parse(item.starts_at);
  return [
    patientCode(item),
    Number.isFinite(startsAt) && new Date(startsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    humanize(item.context_kind, null),
    humanize(item.acuity, null),
    humanize(item.status, null),
  ].filter(Boolean).join(' / ');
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
          : patientDetails(item);
        return (
          <PreviewLink key={item.assignment_id || item.id || item.visit_id || item.appointment_id || item.ward_id || item.patient_id} {...target} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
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
