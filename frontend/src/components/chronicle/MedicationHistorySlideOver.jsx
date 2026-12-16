import X from 'lucide-react/dist/esm/icons/x.js';
import Pill from 'lucide-react/dist/esm/icons/pill.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useMemo, useRef, useState } from 'react';
import format from 'date-fns/format';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { TablePagination } from '@/components/ui/table-pagination';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useMedicationAdministrationHistory } from '@/features/nursing/hooks';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const STATUS_BADGE_CLASS = {
  administered: 'bg-emerald-600 text-white',
  scheduled: 'border-slate-300 text-slate-700',
  missed: 'bg-rose-600 text-white',
  refused: 'bg-amber-600 text-white',
  held: 'bg-slate-700 text-white',
  cancelled: 'bg-slate-500 text-white',
};

function formatDateTime(value) {
  if (!value) return '—';
  try {
    return format(new Date(value), 'MMM d, yyyy h:mm a');
  } catch {
    return value;
  }
}

const MedicationHistorySlideOver = ({
  open,
  onClose,
  patient,
}) => {
  const patientId = patient?.local_data?.id || patient?.id;
  const patientName = patient?.local_data?.user_details
    ? `${patient.local_data.user_details.first_name || ''} ${patient.local_data.user_details.last_name || ''}`.trim()
    : patient?.name || 'Patient';

  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageCursors, setPageCursors] = useState([undefined]);
  const rustV2Mode = isRustV2ApiMode();
  const previousOpenRef = useRef(open);
  const pageScope = `${patientId || ''}:${statusFilter}`;
  const previousPageScopeRef = useRef(pageScope);

  if (previousOpenRef.current !== open) {
    previousOpenRef.current = open;
    if (!open) {
      setStatusFilter('all');
      setPage(1);
      setPageCursors([undefined]);
    }
  }

  if (previousPageScopeRef.current !== pageScope) {
    previousPageScopeRef.current = pageScope;
    if (page !== 1) {
      setPage(1);
    }
    setPageCursors([undefined]);
  }

  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useMedicationAdministrationHistory(
    {
      patient: patientId,
      status: statusFilter,
      page,
      page_size: 20,
      ordering: '-scheduled_time',
      cursor: pageCursors[page - 1],
    },
    {
      enabled: open,
    },
  );

  const records = useMemo(() => data?.results ?? [], [data]);
  const cursorLoop = rustV2Mode && data?.has_next && pageCursors.slice(0, page).includes(data.next_cursor);
  const failed = error || cursorLoop;
  const changePage = (nextPage) => {
    if (isFetching) return;
    if (rustV2Mode && nextPage > page) {
      if (failed || !data?.has_next || !data.next_cursor) return;
      setPageCursors((current) => [...current.slice(0, page), data.next_cursor]);
    }
    setPage(nextPage);
  };

  return (
    <div
      data-chronicle-slideover={open ? 'open' : 'closed'}
      className={cn(
        'fixed inset-y-0 right-0 z-[100] w-full lg:w-1/2 bg-card border-l border-border',
        'transform transition-transform duration-300 ease-in-out',
        'flex flex-col shadow-[var(--shadow-card)]',
        open ? 'translate-x-0' : 'translate-x-full',
      )}
    >
      <header className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-[10px] bg-secondary text-primary">
            <Pill className="size-5" />
          </div>
          <div>
            <h2 className="font-display text-xl text-foreground">Medication History</h2>
            <p className="font-mono text-xs text-muted-foreground mt-0.5">{patientName}</p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={onClose}
        >
          <X className="size-4 mr-1.5" />
          Close
        </Button>
      </header>

      <div className="px-6 py-3 border-b border-border bg-muted/20">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
              Historical MAR
            </p>
            <p className="text-sm text-muted-foreground">
              Recent medication administration records across the patient&apos;s care history.
            </p>
          </div>

          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger aria-label="Medication status" className="w-full sm:w-[190px] font-mono">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent className="z-[200]">
              <SelectItem value="all" className="font-mono">All statuses</SelectItem>
              <SelectItem value="administered" className="font-mono">Administered</SelectItem>
              <SelectItem value="scheduled" className="font-mono">Scheduled</SelectItem>
              <SelectItem value="missed" className="font-mono">Missed</SelectItem>
              <SelectItem value="refused" className="font-mono">Refused</SelectItem>
              <SelectItem value="held" className="font-mono">Held</SelectItem>
              {!rustV2Mode && <SelectItem value="cancelled" className="font-mono">Cancelled</SelectItem>}
            </SelectContent>
          </Select>
        </div>
      </div>

      <ScrollArea className="flex-1 p-6">
        {isLoading || isPlaceholderData ? (
          <div className="flex items-center justify-center py-16">
            <LoadingSpinner className="size-6 text-muted-foreground" />
          </div>
        ) : failed ? (
          <div role="alert" className="space-y-3 py-16 text-center">
            <p className="text-sm text-destructive">Medication history could not be loaded.</p>
            <Button type="button" variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : records.length === 0 ? (
          <div className="text-center py-16 text-muted-foreground">
            <Pill className="size-12 mx-auto mb-3 opacity-40" />
            <p className="font-medium text-foreground">No medication history found</p>
            <p className="text-sm mt-1">
              No records matched the current filter for this patient.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {records.map((record) => (
              <article
                key={record.id}
                className="rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-display text-lg text-foreground">
                        {record.medication_name}
                      </h3>
                      <Badge
                        variant="outline"
                        className={cn('font-mono text-[10px]', STATUS_BADGE_CLASS[record.status])}
                      >
                        {record.prescription_held ? 'Prescription on hold' : record.status_display}
                      </Badge>
                    </div>
                    {[record.dosage, record.route, record.frequency].filter(Boolean).length > 0 && (
                      <p className="font-mono text-xs text-muted-foreground mt-1">
                        {[record.dosage, record.route, record.frequency].filter(Boolean).join(' · ')}
                      </p>
                    )}
                    {record.prescriber_name && (
                      <p className="text-sm text-muted-foreground mt-2">
                        Prescribed by {record.prescriber_name}
                      </p>
                    )}
                    {record.reason_not_given && <p className="text-sm text-foreground mt-2">Reason: {record.reason_not_given}</p>}
                    {record.administration_notes && <p className="text-sm text-muted-foreground mt-2">Notes: {record.administration_notes}</p>}
                    {record.outcome_recorded_at && <p className="text-xs text-muted-foreground mt-2">Recorded {formatDateTime(record.outcome_recorded_at)}{record.outcome_recorded_by_display_name ? ` by ${record.outcome_recorded_by_display_name}` : ''}</p>}
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2 lg:min-w-[280px]">
                    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                      <div className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                        <Clock className="size-3" />
                        Scheduled
                      </div>
                      <p className="font-mono text-xs text-foreground mt-1">
                        {formatDateTime(record.scheduled_time)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                      <div className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                        <Clock className="size-3" />
                        Administered
                      </div>
                      <p className="font-mono text-xs text-foreground mt-1">
                        {formatDateTime(record.administered_time)}
                      </p>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </ScrollArea>

      <footer className="px-6 py-3 border-t border-border bg-card">
        <TablePagination
          canJumpToPage={false}
          className="border-t-0 py-0"
          countExact={data?.count_exact !== false && data?.total_is_lower_bound !== true}
          currentPage={data?.page ?? page}
          hasNextPage={!isFetching && !failed && Boolean(data?.has_next || data?.next)}
          hasPrevPage={Boolean(data?.has_previous || data?.previous) || page > 1}
          itemLabel="records"
          onPageChange={changePage}
          pageSize={20}
          totalCount={data?.count ?? 0}
          totalPages={data?.total_pages}
        />
      </footer>
    </div>
  );
};

export default MedicationHistorySlideOver;
export { MedicationHistorySlideOver };
