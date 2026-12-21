import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import FileCheck2 from 'lucide-react/dist/esm/icons/file-check-2.js';
import FlaskConical from 'lucide-react/dist/esm/icons/flask-conical.js';
import { cn } from '@/lib/utils';
import {
  URGENCY_STYLES,
  getAbnormalResults,
  getBoardSafetyItems,
  getDischargeBlockerList,
  getBoardDueWorkItems,
  formatTime,
} from './wardBoardUtils';

const SECTION_ACCENTS = {
  rose: 'text-rose-700 dark:text-rose-300',
  amber: 'text-amber-700 dark:text-amber-300',
  sky: 'text-sky-700 dark:text-sky-300',
};

function SectionHeader({ icon: Icon, label, count, accent, onViewAll }) {
  const canView = count > 0 && onViewAll;
  return (
    <div className="flex items-center justify-between gap-2 pb-2">
      <div className="flex items-center gap-1.5">
        <Icon className={cn('size-3.5', SECTION_ACCENTS[accent])} aria-hidden="true" />
        <h3 className={cn('text-sm font-semibold', SECTION_ACCENTS[accent])}>
          {label}
          {count != null ? ` (${count})` : ''}
        </h3>
      </div>
      <button
        type="button"
        disabled={!canView}
        onClick={onViewAll}
        className="shrink-0 text-xs text-primary transition-colors enabled:hover:underline disabled:opacity-40"
      >
        View all
      </button>
    </div>
  );
}

function QuietEmpty({ children }) {
  return (
    <p className="rounded-md border border-dashed border-border/70 px-3 py-2 font-mono text-[11px] text-muted-foreground">
      {children}
    </p>
  );
}

function WatchlistButton({ patientId, onOpenPatient, className, children }) {
  const interactive = Boolean(patientId && onOpenPatient);

  return (
    <button
      type="button"
      disabled={!interactive}
      onClick={() => onOpenPatient?.(patientId)}
      className={cn(
        '[content-visibility:auto] [contain-intrinsic-size:auto_120px] group flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left transition-colors',
        interactive ? 'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring' : 'cursor-default',
        className
      )}
    >
      {children}
    </button>
  );
}

function itemPatientId(item) {
  return item?._patient_id ?? item?.patient_id ?? item?.patient?.id ?? item?.patient_uuid;
}

export function WatchlistPanel({ patients, boardData, onOpenPatient, onViewChange, className }) {
  const critical = getBoardSafetyItems(patients);
  const abnormal = getAbnormalResults(boardData, patients);
  const dueWork = getBoardDueWorkItems(patients);
  const dischargeBlockers = getDischargeBlockerList(boardData, patients);

  return (
    <aside
      className={cn(
        'flex flex-col gap-0 border-t border-border bg-card/40 lg:border-l lg:border-t-0',
        className
      )}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <h2 className="font-heading text-sm font-semibold text-foreground">Watchlist</h2>
        <span className="text-xs text-muted-foreground">Patients on this page</span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        <section>
          <SectionHeader
            icon={AlertTriangle}
            label="Safety Alerts"
            count={critical.length}
            accent="rose"
            onViewAll={() => onViewChange?.('by-urgency')}
          />
          {critical.length === 0 ? (
            <QuietEmpty>No active safety alerts</QuietEmpty>
          ) : (
            <div className="space-y-1">
              {critical.slice(0, 5).map((item, index) => (
                <WatchlistButton
                  key={item.key ?? index}
                  patientId={item.key}
                  onOpenPatient={onOpenPatient}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium text-foreground">{item.label}</span>
                    <span className="block font-mono text-[11px] text-muted-foreground">{item.bed ?? '—'}</span>
                  </span>
                  <span className={cn(
                    'max-w-24 rounded-sm border px-1 text-right text-[11px]',
                    item.critical ? URGENCY_STYLES.critical : URGENCY_STYLES.moderate
                  )}>
                    {item.badge}
                  </span>
                </WatchlistButton>
              ))}
            </div>
          )}
        </section>

        <div className="h-px bg-border" />

        <section>
          <SectionHeader
            icon={FlaskConical}
            label="Results to Review"
            count={abnormal.length}
            accent="sky"
            onViewAll={() => onViewChange?.('results')}
          />
          {abnormal.length === 0 ? (
            <QuietEmpty>No results awaiting review</QuietEmpty>
          ) : (
            <div className="space-y-1">
              {abnormal.slice(0, 5).map((result, index) => (
                <WatchlistButton
                  key={result?.id ?? index}
                  patientId={itemPatientId(result)}
                  onOpenPatient={onOpenPatient}
                >
                  <span className="shrink-0 w-14 break-words font-mono text-[11px] font-medium text-muted-foreground">
                      {result?._bed ?? '—'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-foreground">
                      {result?.name ?? result?.test_name ?? 'Result review'}
                    </span>
                    {result?._patient_name ? (
                      <span className="block truncate text-xs text-muted-foreground">{result._patient_name}</span>
                    ) : null}
                  </span>
                </WatchlistButton>
              ))}
            </div>
          )}
        </section>

        <div className="h-px bg-border" />

        <section>
          <SectionHeader
            icon={Clock}
            label="Due Work"
            count={dueWork.length}
            accent="amber"
            onViewAll={() => onViewChange?.('my-work')}
          />
          {dueWork.length === 0 ? (
            <QuietEmpty>No due tasks or medications</QuietEmpty>
          ) : (
            <div className="space-y-1">
              {dueWork.slice(0, 7).map((task, index) => (
                <WatchlistButton
                  key={task.key ?? index}
                  patientId={task.key}
                  onOpenPatient={onOpenPatient}
                >
                  <span className="shrink-0 w-14 break-words font-mono text-[11px] font-medium text-muted-foreground">
                    {task.bed ?? '—'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-foreground">
                      {task.title}
                    </span>
                    {task.label ? (
                      <span className="block truncate text-xs text-muted-foreground">{task.label}</span>
                    ) : null}
                  </span>
                  <span className={cn('shrink-0 font-mono text-[11px]', task.critical ? 'text-rose-700 dark:text-rose-300' : 'text-muted-foreground')}>
                    {formatTime(task.dueAt) ?? '—'}
                  </span>
                </WatchlistButton>
              ))}
              {dueWork.length > 7 ? (
                <p className="px-1 text-xs text-muted-foreground">+{dueWork.length - 7} more</p>
              ) : null}
            </div>
          )}
        </section>

        <div className="h-px bg-border" />

        <section>
          <SectionHeader
            icon={FileCheck2}
            label="Discharge Blockers"
            count={dischargeBlockers.length}
            accent="amber"
            onViewAll={() => onViewChange?.('discharge')}
          />
          {dischargeBlockers.length === 0 ? (
            <QuietEmpty>No discharge blockers</QuietEmpty>
          ) : (
            <div className="space-y-1">
              {dischargeBlockers.slice(0, 7).map((item, index) => (
                <WatchlistButton
                  key={item?.id ?? item?.key ?? index}
                  patientId={itemPatientId(item)}
                  onOpenPatient={onOpenPatient}
                >
                  <span className="shrink-0 w-14 break-words font-mono text-[11px] font-medium text-muted-foreground">
                    {item?._bed ?? '—'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-foreground">
                      {item?.title ?? item?.label ?? item?.summary ?? 'Discharge item'}
                    </span>
                    {item?._patient_name || item?.owner ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {item?._patient_name ?? item.owner}
                      </span>
                    ) : null}
                  </span>
                </WatchlistButton>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
