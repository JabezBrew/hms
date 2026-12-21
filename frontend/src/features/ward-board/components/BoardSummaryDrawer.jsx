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
  rose: 'text-[var(--chronicle-rose-foreground)]',
  amber: 'text-[var(--chronicle-amber-foreground)]',
  emerald: 'text-[var(--chronicle-emerald-foreground)]',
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
                <span className={cn('max-w-24 text-right text-xs', item.critical ? 'text-[var(--chronicle-rose-foreground)]' : item.badgeClass ?? 'text-[var(--chronicle-amber-foreground)]')}>{item.badge}</span>
              ) : null}
            </div>
          ))}
          <button
            type="button"
            aria-label={`View all ${title}`}
            onClick={onViewAll}
            className="min-h-8 pointer-coarse:min-h-10 text-xs font-medium text-primary underline-offset-4 hover:underline"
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
      badgeClass: Number(p?.critical_unverified_result_count ?? 0) > 0 ? 'text-[var(--chronicle-rose-foreground)]' : 'text-[var(--chronicle-sky-foreground)]',
    }));

  const discharge = patients
    .filter((p) => getPatientDischargeCount(p) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: `${getPatientDischargeCount(p)} ${getPatientDischargeCount(p) === 1 ? 'blocker' : 'blockers'}`,
      badgeClass: 'text-[var(--chronicle-amber-foreground)]',
    }));

  return (
    <aside
      className="flex max-h-[43dvh] shrink-0 flex-col border-t border-border bg-card print:hidden"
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
            className="flex min-h-10 items-center gap-1.5"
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
          className="grid size-10 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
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
