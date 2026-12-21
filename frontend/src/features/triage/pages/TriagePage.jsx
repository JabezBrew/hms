import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import { useState } from 'react';
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import { Link } from 'react-router-dom';
import { DashboardGrid, DashboardSection, StatCard } from '@/components/dashboard';
import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { Layout } from '@/components/layout/layout';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { TriageAssessmentDialog } from '@/components/visits/TriageAssessmentDialog';
import { TriageAssignDialog } from '@/components/visits/TriageAssignDialog';
import { TriageQueueList } from '@/components/visits/TriageQueueList';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useTriageActions, useTriageQueue } from '@/hooks/useVisitQueries';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { VisitQueueHeader } from '@/components/visits/VisitQueueHeader';
import { canStartIntake } from '@/shared/lib/features';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { TriageStaffAssignmentDialog } from '../components/TriageStaffAssignmentDialog';
import { TriageClinicHandoffDialog } from '../components/TriageClinicHandoffDialog';
import { TriageWorkTable } from '../components/TriageWorkTable';
import { canHandOffTriageToClinic, triageActionsFor } from '../workflow';

const ACUITY_LABELS = { all: 'All acuities', emergency: 'Emergency', urgent: 'Urgent', routine: 'Routine' };
const VIEW_LABELS = { active: 'Active', completed: 'Completed', cancelled: 'Cancelled' };
const TRIAGE_PRIORITY_FILTERS = Object.keys(ACUITY_LABELS);
const TRIAGE_VIEWS = Object.keys(VIEW_LABELS);
const EMPTY_ENTRIES = [];
const FIRST_PAGE = [null];

export default function TriagePage() {
  return (
    <Layout>
      <PageShell>
        <TriageQueuePanel standalone />
      </PageShell>
    </Layout>
  );
}

export function TriageQueuePanel({ standalone = false }) {
  const { user, facilityCode } = useAuth();
  const scope = useAuthScope(user);
  const isRustV2 = isRustV2ApiMode();
  const [priority, setPriority] = useUrlEnumParam({
    param: 'priority',
    values: TRIAGE_PRIORITY_FILTERS,
    defaultValue: 'all',
  });
  const [view, setView] = useUrlEnumParam({
    param: 'view',
    values: TRIAGE_VIEWS,
    defaultValue: 'active',
  });

  if (!facilityCode) {
    return (
      <>
        <VisitQueueHeader standalone={standalone} title="Triage Queue" />
        <div className="p-4 sm:p-6"><FacilityRequiredPanel /></div>
      </>
    );
  }
  return (
    <TriageQueue
      key={JSON.stringify([scope, facilityCode])}
      standalone={standalone}
      isRustV2={isRustV2}
      scope={scope}
      canBookHandoff={isRustV2 && canHandOffTriageToClinic(user)}
      canIntake={canStartIntake(user, 'emergency') && (!isRustV2 || user?.accessContext?.features?.includes('patients'))}
      priority={priority}
      onPriorityChange={setPriority}
      view={view}
      onViewChange={setView}
    />
  );
}

function TriageQueue({ standalone, isRustV2, scope, canBookHandoff, canIntake, priority, onPriorityChange, view, onViewChange }) {
  const filterKey = `${view}:${priority}`;
  const [appliedFilterKey, setAppliedFilterKey] = useState(filterKey);
  const [cursors, setCursors] = useState(FIRST_PAGE);
  const [selection, setSelection] = useState(null);
  const [pendingHandoff, setPendingHandoff] = useState(null);
  if (filterKey !== appliedFilterKey) {
    setAppliedFilterKey(filterKey);
    setCursors(FIRST_PAGE);
    setSelection(null);
  }

  const { queue, entries, nextCursor } = useTriageQueuePage({ isRustV2, priority, view, cursors });
  const { cancelEntry } = useTriageActions();
  const selectedEntry = selection && !queue.isPlaceholderData ? entries.find((entry) => entry.id === selection.id) : null;
  const selectedEntryIsEligible = entryAllowsAction(selectedEntry, selection?.action, isRustV2, canBookHandoff);
  if (selection && !selectedEntryIsEligible) setSelection(null);

  const onAction = (action, entry, trigger) => {
    if (queue.isPlaceholderData) return;
    const currentEntry = entries.find((row) => row.id === entry.id);
    if (!entryAllowsAction(currentEntry, action, isRustV2, canBookHandoff)) return;
    if (action === 'cancel') {
      if (!cancelEntry.isPending && window.confirm('Cancel this triage entry?')) {
        cancelEntry.mutate(currentEntry.id);
      }
    } else {
      setSelection({ id: currentEntry.id, action, trigger });
    }
  };

  const closeDialog = () => setSelection(null);
  const changePage = (nextCursors) => {
    if (queue.isPlaceholderData) return;
    closeDialog();
    setCursors(nextCursors);
  };
  return (
    <>
      <VisitQueueHeader
        standalone={standalone}
        title="Triage Queue"
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {canIntake && (
              <Button asChild size="sm">
                <Link to="/patients/find-or-register?intent=emergency"><UserPlus className="size-4" aria-hidden="true" />Add Walk-In</Link>
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" onClick={() => queue.refetch()} disabled={queue.isFetching}>
              <RefreshCw className="size-4" aria-hidden="true" />Refresh
            </Button>
          </div>
        )}
      />
      <div className="space-y-3 p-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {isRustV2 && (
            <TriageFilter label="Triage status" options={VIEW_LABELS} value={view} onChange={onViewChange} />
          )}
          <TriageFilter label="Triage acuity" options={ACUITY_LABELS} value={priority} onChange={onPriorityChange} />
        </div>

        <TriageQueueContent isRustV2={isRustV2} queue={queue} entries={entries} onAction={onAction} cancelPending={cancelEntry.isPending} canBookHandoff={canBookHandoff} />
        {isRustV2 && (cursors.length > 1 || nextCursor) && (
          <nav aria-label="Triage queue pages" className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={queue.isFetching || queue.isPlaceholderData || cursors.length === 1} onClick={() => changePage(cursors.slice(0, -1))}>Previous</Button>
            <span className="text-sm text-muted-foreground">{queue.isPlaceholderData ? 'Loading…' : `Page ${cursors.length}`}</span>
            <Button type="button" variant="outline" size="sm" disabled={queue.isFetching || queue.isPlaceholderData || !nextCursor} onClick={() => changePage([...cursors, nextCursor])}>Next</Button>
          </nav>
        )}
      </div>

      {selectedEntryIsEligible && (
        <TriageActionDialog selection={selection} entry={selectedEntry} scope={scope} isRustV2={isRustV2} onClose={closeDialog}
          pendingHandoff={pendingHandoff} onPendingHandoff={setPendingHandoff} />
      )}
    </>
  );
}

function entryAllowsAction(entry, action, isRustV2, canBookHandoff) {
  if (action === 'handoff') return canBookHandoff && entry?.v2_status === 'completed';
  return Boolean(triageActionsFor(entry, isRustV2)[action]);
}

function useTriageQueuePage({ isRustV2, priority, view, cursors }) {
  const filters = {
    ...(priority !== 'all' ? { priority } : {}),
    ...(isRustV2 ? {
      view: view === 'active' ? 'active' : 'arrival',
      ...(view !== 'active' ? { status: view } : {}),
      cursor: cursors.at(-1),
      page: cursors.length,
    } : {}),
  };
  const queue = useTriageQueue(filters);
  const rows = queue.data?.results ?? queue.data;
  return {
    queue,
    entries: !queue.error && Array.isArray(rows) ? rows : EMPTY_ENTRIES,
    nextCursor: queue.error ? null : queue.data?.next,
  };
}

function TriageQueueContent({ isRustV2, queue, entries, onAction, cancelPending, canBookHandoff }) {
  if (queue.isLoading) return <PageState variant="loading" title="Loading triage queue" fullHeight={false} />;
  if (queue.error) return <PageState variant="error" title="Triage queue could not be loaded" action={() => queue.refetch()} fullHeight={false} />;

  if (isRustV2) {
    const isPreviousPage = Boolean(queue.isPlaceholderData);
    return (
      <>
        {isPreviousPage && <p role="status" className="text-sm text-muted-foreground">Updating triage queue…</p>}
        <div aria-busy={isPreviousPage} inert={isPreviousPage ? '' : undefined} className={isPreviousPage ? 'opacity-60' : undefined}>
          {entries.length ? <TriageWorkTable {...{ entries, onAction, cancelPending, canBookHandoff, isPreviousPage }} /> : (
            <PageState variant="empty" title="No triage entries" fullHeight={false} />
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <LegacyTriageStats entries={entries} />
      <DashboardSection title="Patients">
        <TriageQueueList
          entries={entries}
          onTriage={(entry) => onAction('assess', entry)}
          onAssign={(entry) => onAction('assign', entry)}
          onCancel={(entry) => onAction('cancel', entry)}
        />
      </DashboardSection>
    </>
  );
}

function TriageActionDialog({ selection: { action, trigger }, entry, scope, isRustV2, onClose, pendingHandoff, onPendingHandoff }) {
  if (action === 'assess') return <TriageAssessmentDialog open entry={entry} onClose={onClose} onSuccess={onClose} />;
  if (action === 'handoff') return <TriageClinicHandoffDialog {...{ entry, scope, trigger, onClose, pendingHandoff, onPendingHandoff }} />;
  if (isRustV2) return <TriageStaffAssignmentDialog entry={entry} onClose={onClose} />;
  return <TriageAssignDialog open entry={entry} onClose={onClose} onSuccess={onClose} />;
}

function TriageFilter({ label, options, value, onChange }) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg bg-muted p-1"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => onChange([...keys][0])}
    >
      {Object.entries(options).map(([id, option]) => (
        <ToggleButton key={id} id={id} className={buttonVariants({ size: 'sm', variant: value === id ? 'outline' : 'ghost', className: 'grow px-2 data-[selected]:font-semibold' })}>
          {option}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

function LegacyTriageStats({ entries }) {
  return (
    <DashboardGrid columns="4">
      <StatCard title="Waiting for Triage" value={entries.filter((entry) => entry.status === 'waiting').length} icon={Clock} color="amber" />
      <StatCard title="Pending Assignment" value={entries.filter((entry) => entry.status === 'triaged').length} icon={CheckCircle} color="sky" />
      <StatCard title="Emergency" value={entries.filter((entry) => entry.priority === 'emergency').length} icon={AlertTriangle} color="rose" />
      <StatCard title="Urgent" value={entries.filter((entry) => entry.priority === 'urgent').length} icon={AlertCircle} color="amber" />
    </DashboardGrid>
  );
}
