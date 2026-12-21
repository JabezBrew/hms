import { createContext, useContext, useMemo } from 'react';
import differenceInYears from 'date-fns/differenceInYears';
import differenceInMonths from 'date-fns/differenceInMonths';
import differenceInCalendarDays from 'date-fns/differenceInCalendarDays';
import parseISO from 'date-fns/parseISO';
import { Badge } from '@/components/ui/badge';
import { validId } from '../administration/model';
import { useLabOrder } from '../hooks';
import { observationAdmitted } from '../ordered-definition/readScope';
import { getLabOrderPriorityConfig } from './orderBadges';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const PriorResults = createContext(null);

// Read only the currently open order. The row that opened a panel is never
// evidence of access to the detail, even when it has the same patient code.
export function SelectedOrderDetail({ orderId, patientId, children }) {
  const query = useLabOrder(validId(orderId) && validId(patientId) ? orderId : null);
  const detail = !query.error && !query.isFetching && observationAdmitted(query.data)
    && query.data.id === orderId && query.data.patient_id === patientId ? query.data : null;
  return children(detail, query.isFetching);
}

function ageAtOrder(dob, orderedAt) {
  const birth = parseISO(dob);
  const date = parseISO(orderedAt.slice(0, 10));
  if (!(birth <= date)) return null;
  const years = differenceInYears(date, birth);
  if (years >= 2) return years + ' years';
  const months = differenceInMonths(date, birth);
  if (months > 0) return months === 1 ? '1 month' : months + ' months';
  const days = differenceInCalendarDays(date, birth);
  return days === 1 ? '1 day' : days + ' days';
}

function RecordedTime({ value }) {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? <time dateTime={value}>{dateTime.format(stamp)}</time> : 'Unavailable';
}

export function LabPatientContext({ order, showPriority = true, showName = false, showSpecimens = false, specimenId }) {
  if (!order) return null;
  const context = order.patient_context;
  const priority = getLabOrderPriorityConfig(order.priority);
  const age = context && ageAtOrder(context.date_of_birth, order.ordered_at);
  const specimens = showSpecimens ? order.specimens?.filter(specimen =>
    specimen.order_id === order.id && specimen.patient_id === order.patient_id
    && (!specimenId || specimen.id === specimenId)) : null;

  return (
    <section aria-label="Patient and specimen context" className="min-w-0 space-y-1 text-sm [overflow-wrap:anywhere]">
      {context && (
        <>
          {showName && <p className="font-medium">{context.patient_name}</p>}
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {age && <span>{age} at order</span>}
            <span>DOB <span className="font-mono">{context.date_of_birth}</span></span>
            <span>Sex <span className="capitalize">{context.sex || 'Unavailable'}</span></span>
          </div>
          <p>
            {context.ward_name || context.clinic_name || 'Location unavailable'}
            {context.ward_name && context.bed_number && <span> · Bed {context.bed_number}</span>}
          </p>
        </>
      )}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {showPriority && <Badge variant="outline" className={priority.className}>{priority.label}</Badge>}
        <span>Ordered by <span className="text-foreground">{context?.ordering_clinician || 'Unavailable'}</span></span>
        <RecordedTime value={order.ordered_at} />
      </div>
      {specimens?.map(specimen => (
        <p key={specimen.id} className="text-xs text-muted-foreground">
          {specimen.specimen_type} · Collected <RecordedTime value={specimen.collected_at} />
          <span className="block font-mono">Specimen ID {specimen.id}</span>
        </p>
      ))}
      {order.clinical_notes && (
        <p className="whitespace-pre-wrap"><span className="font-medium">Order indication · </span>{order.clinical_notes}</p>
      )}
    </section>
  );
}

export function DeltaChecks({ order, children }) {
  const context = order?.patient_context;
  const results = useMemo(() => context
    ? new Map(context.prior_results.map(previous => [previous.test_id, previous]))
    : null, [context]);
  return <PriorResults.Provider value={results}>{children}</PriorResults.Provider>;
}

export function PriorTestResult({ testId }) {
  const results = useContext(PriorResults);
  if (!results || !testId) return null;
  const prior = results.get(testId);
  return (
    <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {prior ? <>
        Previous verified <span className="whitespace-pre-wrap font-mono font-medium text-foreground">{prior.value} {prior.unit ?? '(unit unavailable)'}</span>
        <span className="block"><RecordedTime value={prior.verified_at} /></span>
      </> : 'No previous verified result available'}
    </div>
  );
}
