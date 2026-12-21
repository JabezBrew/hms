import { useEffect, useRef } from 'react';
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { cn } from '@/lib/utils';
import {
  getBoardSafetyItems,
  getPatientBed,
  getPatientDischargeCount,
  getBoardDueWorkItems,
  getPatientName,
  getPatientResultCount,
} from './wardBoardUtils';

const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

const DEFAULT_EMPTY_ARRAY = [];
const SUMMARY_TITLE_COLORS = {
  rose: 'text-rose-700 dark:text-rose-300',
  amber: 'text-amber-700 dark:text-amber-300',
  emerald: 'text-emerald-600',
  neutral: 'text-foreground',
};

function SummarySection({ title, items, accent, onViewAll }) {
  return (
    <div className="min-w-0">
      <h3 className={cn('mb-2 text-sm font-semibold', SUMMARY_TITLE_COLORS[accent])}>
        {title} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="font-mono text-[11px] text-muted-foreground">None</p>
      ) : (
        <div className="space-y-1.5">
          {items.slice(0, 4).map((item, index) => (
            <div key={item.key ?? index} className="flex items-baseline gap-2">
              <span className="max-w-20 break-words font-mono text-[11px] font-medium text-muted-foreground">{item.bed ?? '—'}</span>
              <span className="min-w-0 flex-1 break-words text-xs text-foreground">{item.label}</span>
              {item.badge ? (
                <span className={cn('max-w-24 text-right text-xs', item.critical ? 'text-rose-700 dark:text-rose-300' : item.badgeClass ?? 'text-amber-700 dark:text-amber-300')}>{item.badge}</span>
              ) : null}
            </div>
          ))}
          <button
            type="button"
            aria-label={`View all ${title}`}
            onClick={onViewAll}
            className="py-1 text-xs font-medium text-primary underline-offset-4 hover:underline"
          >
            View all
          </button>
        </div>
      )}
    </div>
  );
}

export function BoardSummaryDrawer({ open, onOpenChange, onViewChange, summary, patients = DEFAULT_EMPTY_ARRAY }) {
  const collapse = useRef(null);
  useEffect(() => {
    if (open) collapse.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;

  function closeSummary() {
    onOpenChange(false);
    document.getElementById('board-summary-toggle')?.focus({ preventScroll: true });
  }

  function selectView(view) {
    closeSummary();
    onViewChange(view);
  }

  const critical = getBoardSafetyItems(patients);

  const dueWork = getBoardDueWorkItems(patients);

  const results = patients
    .filter((p) => getPatientResultCount(p) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: Number(p?.critical_unverified_result_count ?? 0) > 0
        ? `${p.critical_unverified_result_count} critical`
        : `${getPatientResultCount(p)} review`,
      badgeClass: Number(p?.critical_unverified_result_count ?? 0) > 0 ? 'text-rose-700 dark:text-rose-300' : 'text-sky-700 dark:text-sky-300',
    }));

  const discharge = patients
    .filter((p) => getPatientDischargeCount(p) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: `${getPatientDischargeCount(p)} ${getPatientDischargeCount(p) === 1 ? 'blocker' : 'blockers'}`,
      badgeClass: 'text-amber-700 dark:text-amber-300',
    }));

  return (
    <aside
      className="fixed inset-x-0 bottom-0 z-30 flex max-h-[43dvh] flex-col border-t border-border bg-card shadow-xl"
      aria-label="Board summary"
      id="ward-board-summary"
      onKeyDown={(event) => {
        if (event.key === 'Escape') closeSummary();
      }}
    >
      <div className="flex min-h-11 shrink-0 items-center justify-between gap-4 border-b border-border/60 px-4">
        <div className="flex flex-wrap items-center gap-x-2">
          <button
            type="button"
            className="flex items-center gap-1.5"
            onClick={closeSummary}
            ref={collapse}
            aria-label="Collapse board summary"
          >
            <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
            <span className="font-heading text-sm font-semibold text-foreground">Board Summary</span>
          </button>
          <span className="text-xs text-muted-foreground">
            Patients on this page{summary?.lastUpdated && ` · ${TIME_FORMATTER.format(new Date(summary.lastUpdated))}`}
          </span>
        </div>
        <button
          type="button"
          onClick={closeSummary}
          aria-label="Close board summary"
          className="p-2 text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-5 overflow-y-auto p-4">
        <SummarySection
          title="Safety Alerts"
          onViewAll={() => selectView('by-urgency')}
          items={critical}
          accent="rose"
        />
        <SummarySection
          title="Due Work"
          onViewAll={() => selectView('my-work')}
          items={dueWork}
          accent="amber"
        />
        <SummarySection
          title="Results to Review"
          onViewAll={() => selectView('results')}
          items={results}
          accent="neutral"
        />
        <SummarySection
          title="Discharge Blockers"
          onViewAll={() => selectView('discharge')}
          items={discharge}
          accent="amber"
        />
      </div>
    </aside>
  );
}
