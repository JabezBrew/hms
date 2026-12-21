import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { cn } from '@/lib/utils';
import {
  getPatientBed,
  getPatientDischargeCount,
  getPatientDueMedicationCount,
  getPatientName,
  getPatientOverdueTaskCount,
  getPatientResultCount,
} from './wardBoardUtils';

const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

const DEFAULT_EMPTY_ARRAY = [];
const SUMMARY_TITLE_COLORS = {
  rose: 'text-rose-600',
  amber: 'text-amber-600',
  emerald: 'text-emerald-600',
  neutral: 'text-foreground',
};

function SummarySection({ title, items, accent, onViewAll }) {
  return (
    <div className="min-w-[12rem] flex-1">
      <h3 className={cn('mb-2 font-mono text-[11px] font-semibold uppercase tracking-wide', SUMMARY_TITLE_COLORS[accent])}>
        {title} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="font-mono text-[11px] text-muted-foreground">None</p>
      ) : (
        <div className="space-y-0.5">
          {items.slice(0, 4).map((item, index) => (
            <div key={item.key ?? index} className="flex items-baseline gap-2">
              <span className="shrink-0 font-mono text-[11px] font-medium text-foreground">{item.bed ?? '—'}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{item.label}</span>
              {item.badge ? (
                <span className={cn('shrink-0 font-mono text-[10px]', item.badgeClass ?? 'text-amber-600')}>{item.badge}</span>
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
  if (!open) return null;

  function selectView(view) {
    onOpenChange(false);
    onViewChange(view);
  }

  const critical = patients
    .filter((p) => Number(p?.active_alert_count ?? 0) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: Number(p?.critical_alert_count ?? 0) > 0
        ? `${p.critical_alert_count} critical`
        : `${p.active_alert_count} active`,
      badgeClass: Number(p?.critical_alert_count ?? 0) > 0 ? 'text-rose-600' : 'text-amber-600',
    }));

  const dueWork = patients
    .filter((p) => getPatientOverdueTaskCount(p) > 0 || getPatientDueMedicationCount(p) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: getPatientOverdueTaskCount(p) > 0
        ? `${getPatientOverdueTaskCount(p)} overdue`
        : `${getPatientDueMedicationCount(p)} meds due`,
      badgeClass: getPatientOverdueTaskCount(p) > 0 ? 'text-rose-600' : 'text-amber-600',
    }));

  const results = patients
    .filter((p) => getPatientResultCount(p) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: Number(p?.critical_unverified_result_count ?? 0) > 0
        ? `${p.critical_unverified_result_count} critical`
        : `${getPatientResultCount(p)} review`,
      badgeClass: Number(p?.critical_unverified_result_count ?? 0) > 0 ? 'text-rose-600' : 'text-sky-600',
    }));

  const discharge = patients
    .filter((p) => getPatientDischargeCount(p) > 0)
    .map((p) => ({
      bed: getPatientBed(p) ?? '—',
      label: getPatientName(p),
      badge: `${getPatientDischargeCount(p)} blockers`,
      badgeClass: 'text-amber-600',
    }));

  return (
    <aside
      className="fixed inset-x-0 bottom-0 z-30 flex max-h-[50dvh] flex-col border-t border-border bg-card shadow-xl"
      aria-label="Board summary"
      id="ward-board-summary"
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-border/60 px-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1.5"
            onClick={() => onOpenChange(false)}
            aria-label="Collapse board summary"
          >
            <ChevronUp className="size-4 text-muted-foreground" aria-hidden="true" />
            <span className="font-heading text-sm font-semibold text-foreground">Board Summary</span>
          </button>
          <span className="text-xs text-muted-foreground">
            Current page{summary?.lastUpdated && ` · ${TIME_FORMATTER.format(new Date(summary.lastUpdated))}`}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          aria-label="Close board summary"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-wrap gap-4 overflow-y-auto p-4">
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
