import { useCallback, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import ShieldAlert from 'lucide-react/dist/esm/icons/shield-alert.js';
import Wifi from 'lucide-react/dist/esm/icons/wifi.js';
import WifiOff from 'lucide-react/dist/esm/icons/wifi-off.js';
import { Button } from '@/components/ui/button';
import { SlideOver } from '@/components/ui/SlideOver';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { cn } from '@/lib/utils';
import { TablePagination } from '@/components/ui/table-pagination';
import { PageState } from '@/shared/components/page/PageState';
import {
  BoardSummaryDrawer,
  BoardToolbar,
  ExpandedPatientDetailPanel,
  MetricStrip,
  PatientRow,
  PatientTable,
  WatchlistPanel,
  getPatientName,
} from '@/features/ward-board/components';
import {
  rowPatientKey,
  useWardBoardPageController,
} from './useWardBoardPageController';

function WardBoardBodyPlaceholder() {
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-auto p-4">
        <div className="space-y-3">
          <div className="h-14 rounded-lg bg-muted" />
          <div className="h-20 rounded-lg bg-muted" />
          <div className="h-20 rounded-lg bg-muted" />
        </div>
      </div>
    </div>
  );
}

function WardBoardResolver({ context, onOpenWard, onOpenAllWards }) {
  const assignedWards = Array.isArray(context?.assigned_wards) ? context.assigned_wards : [];
  const canViewAllWards = Boolean(context?.can_view_all_wards);

  if (assignedWards.length === 0 && !canViewAllWards) {
    return (
      <PageState
        variant="empty"
        title="No ward assignment"
        description="A ward assignment is required before opening the ward board."
        icon={ShieldAlert}
      />
    );
  }

  return (
    <div className="px-4 py-4 sm:px-6">
      <div className="flex max-w-3xl flex-col gap-4">
        <h2 className="font-heading text-sm font-semibold">{assignedWards.length ? 'Assigned inpatient wards' : 'No assigned wards'}</h2>
        {assignedWards.length > 0 ? (
          <div className="divide-y divide-border">
            {assignedWards.map((assignment) => (
              <button
                key={assignment.assignment_id || assignment.ward_id}
                type="button"
                onClick={() => onOpenWard(assignment.ward_id)}
                className="[content-visibility:auto] [contain-intrinsic-size:auto_64px] flex min-h-16 w-full items-center justify-between gap-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0">
                  <span className="block break-words font-heading text-base font-semibold text-foreground">{assignment.ward_name || 'Ward'}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {assignment.role_name || 'Assigned'}{assignment.is_primary ? ' · Primary' : ''}
                  </span>
                </span>
                <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : null}

        {canViewAllWards ? (
          <div className="border-t border-border pt-4">
            <Button type="button" variant="outline" onClick={onOpenAllWards} className="gap-2 text-sm">
              <Building2 className="size-4" aria-hidden="true" />
              All inpatient wards
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function WardBoardHeader({ title, isFetching, isPreviousPage, isLiveConnected, summary }) {
  return (
    <header data-perf-ready={isPreviousPage ? undefined : 'ward-board'} className="@container/board shrink-0 border-b border-border px-4 py-2 sm:px-6">
      <PageHeader
        wrap={false}
        title={title}
        contentClassName="items-center gap-y-1"
        actions={(
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {isLiveConnected
              ? <Wifi className="size-3.5 text-primary" aria-hidden="true" />
              : <WifiOff className="size-3.5" aria-hidden="true" />}
            <span role="status">{isPreviousPage ? 'Updating patient list…' : isFetching ? 'Refreshing…' : isLiveConnected ? 'Live updates' : 'Live updates unavailable'}</span>
          </div>
        )}
      />
      {summary && <MetricStrip summary={summary} className="mt-2" />}
    </header>
  );
}

function WardBoardPatientsMain({ board, actions }) {
  const {
    error,
    isError,
    orderedPatients,
    pageSize,
    resolvedPage,
    rustV2Mode,
    selectedPatientId,
    totalCount,
  } = board;
  const scrollRef = useRef(null);
  const getItemKey = useCallback(
    (index) => rowPatientKey(orderedPatients[index], index),
    [orderedPatients],
  );
  // The native table scrolls within the board, independently of the page.
  // Keep measured rows in flow so its sticky header spans the full list.
  const virtualizer = useVirtualizer({
    enabled: orderedPatients.length > 40,
    getScrollElement: () => scrollRef.current,
    count: orderedPatients.length,
    estimateSize: () => 72,
    getItemKey,
    overscan: 4,
    initialRect: { width: 0, height: 480 },
  });
  const rows = virtualizer.getVirtualItems();
  const first = rows[0];
  const last = rows.at(-1);
  const visiblePatients = first ? orderedPatients.slice(first.index, last.index + 1) : orderedPatients;

  return (
    <div ref={scrollRef} className="@container/rows flex min-w-0 flex-1 flex-col overflow-auto">
      {isError ? (
        <div role="alert" className="border-b border-border px-4 py-3 text-sm text-destructive sm:px-6">
          {error?.message || 'Ward board refresh failed.'}
        </div>
      ) : null}

      {orderedPatients.length === 0 ? (
        <PageState
          variant="empty"
          title="No ward board patients"
          description="No operational ward tasks match the current filters."
          icon={ClipboardList}
          fullHeight={false}
          className="flex-1"
        />
      ) : (
        <PatientTable
          rowCount={orderedPatients.length}
          paddingTop={first?.start ?? 0}
          paddingBottom={last ? virtualizer.getTotalSize() - last.end : 0}
        >
          {visiblePatients.map((patient, offset) => {
            const index = (first?.index ?? 0) + offset;
            const patientId = rowPatientKey(patient, index);
            return (
              <PatientRow
                key={patientId}
                rowIndex={index}
                measureRow={first ? virtualizer.measureElement : undefined}
                patient={patient}
                isPreviousPage={board.isPreviousPage}
                selected={selectedPatientId === patientId}
                onOpenDetail={() => actions.handleOpenPatientDetail(patientId)}
              />
            );
          })}
        </PatientTable>
      )}

      <TablePagination
        currentPage={resolvedPage}
        totalCount={totalCount}
        pageSize={pageSize}
        onPageChange={actions.handlePageChange}
        canJumpToPage={!rustV2Mode}
        countExact={board.boardData?.count_exact !== false && board.boardData?.total_is_lower_bound !== true}
        hasNextPage={Boolean(board.boardData?.next)}
        hasPrevPage={Boolean(board.boardData?.previous) || resolvedPage > 1}
        itemLabel="patients"
        className="sticky left-0 shrink-0 border-t border-border px-4 py-3 sm:px-6"
      />
    </div>
  );
}

function WardBoardReadyBody({ board, actions }) {
  return (
    <>
      <BoardToolbar
        className="shrink-0"
        view={board.view}
        searchValue={board.searchParam}
        patientValue={board.queryPatient}
        wardValue={board.effectiveWard}
        assignedWards={board.assignedWards}
        currentWardId={board.effectiveWard}
        fixedWard={board.fixedWard}
        pageSize={board.pageSize}
        isFetching={board.isFetching}
        searchEnabled
        lockWardSelector={board.allWardScope}
        summaryOpen={board.summaryOpen}
        summaryDisabled={!board.boardData || board.isPreviousPage}
        summary={board.boardData ? board.summary : undefined}
        onViewChange={actions.handleViewChange}
        onSearchChange={actions.handleSearchChange}
        onWardChange={actions.handleWardChange}
        onAssignedWardChange={actions.handleOpenAssignedWard}
        onPageSizeChange={actions.handlePageSizeChange}
        onClearFilters={actions.handleClearFilters}
        onRefresh={actions.handleRefresh}
        onOpenSummary={actions.handleOpenSummary}
      />
      {board.isError && !board.boardData ? (
        <PageState
          variant="error"
          title="Unable to search the ward board"
          description="Retry, change the search or clear it to return to the board."
          fullHeight={false}
          action={<Button onClick={actions.handleRefresh} disabled={board.isFetching}>Retry</Button>}
        />
      ) : board.showBoardBody ? <WardBoardRows board={board} actions={actions} /> : <WardBoardBodyPlaceholder />}
    </>
  );
}

function WardBoardRows({ board, actions }) {
  return (
    <>
      <div
        className={`flex min-h-48 flex-1 overflow-hidden${board.isPreviousPage ? ' opacity-60' : ''}`}
        aria-busy={board.isPreviousPage}
        inert={board.isPreviousPage ? '' : undefined}
      >
        <WardBoardPatientsMain board={board} actions={actions} />

        <WatchlistPanel
          patients={board.orderedPatients}
          boardData={board.boardData}
          onOpenPatient={actions.handleOpenPatientDetail}
          onViewChange={actions.handleViewChange}
          className="hidden w-72 shrink-0 flex-col overflow-hidden @[64rem]/ward:flex"
        />
      </div>

      <BoardSummaryDrawer
        open={board.summaryOpen}
        onOpenChange={actions.handleSummaryOpenChange}
        onViewChange={actions.handleViewChange}
        summary={board.summary}
        patients={board.orderedPatients}
      />
    </>
  );
}

function WardBoardDetailPanel({ board, actions }) {
  const name = getPatientName(board.selectedPatient);
  const close = () => actions.handleDetailSheetOpenChange(false);

  return (
    <SlideOver widthKey="wardDetail"
      open
      title={name}
      onClose={close}
      placement="inline"
      className="relative h-auto min-h-0 shrink-0 overflow-hidden shadow-none max-md:border-0 lg:max-w-3xl"
      bodyClassName="p-0"
      header={(
        <div className="flex max-h-[35%] shrink-0 items-start justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h2 className="font-display text-xl">{name}</h2>
            <p className="font-mono text-xs text-muted-foreground">{board.selectedPatientContext}</p>
          </div>
          <Button variant="outline" onClick={close}>Close</Button>
        </div>
      )}
    >
      <ExpandedPatientDetailPanel
        patient={board.selectedPatient}
        onTaskAction={actions.handleTaskAction}
        pendingAction={board.pendingAction}
      />
    </SlideOver>
  );
}

function WardBoardReadyView({ board, actions }) {
  // Keep the measured list mounted when the panel takes over a narrow screen.
  // On short screens the header can scroll away before the patient rows do.
  const showDetail = board.showBoardBody && board.selectedPatient;
  return (
    <>
      <div className={cn('@container/ward flex min-w-0 flex-1 flex-col overflow-y-auto', showDetail && 'max-md:invisible max-md:absolute max-md:inset-0')}>
        <WardBoardHeader
          title={board.currentWardLabel}
          isFetching={board.isFetching}
          isPreviousPage={board.isPreviousPage}
          isLiveConnected={board.isLiveConnected}
          summary={board.boardData ? board.summary : undefined}
        />
        <WardBoardReadyBody board={board} actions={actions} />
      </div>
      {showDetail && (
        <WardBoardDetailPanel key={board.selectedPatientId} board={board} actions={actions} />
      )}
    </>
  );
}

function WardBoardEntry({ controller }) {
  if (controller.status === 'context-loading') {
    return <PageState variant="loading" title="Loading ward board" />;
  }

  if (controller.status === 'all-ward-denied') {
    return (
      <PageState
        variant="error"
        title="All-ward board unavailable"
        description="You do not have permission to open the all-ward board."
        icon={ShieldAlert}
      />
    );
  }

  if (controller.status === 'resolver') {
    return (
      <WardBoardResolver
        context={controller.boardContext}
        onOpenWard={controller.onOpenAssignedWard}
        onOpenAllWards={controller.onOpenAllWards}
      />
    );
  }

  return (
    <PageState
      variant="error"
      title={controller.status === 'context-error' ? 'Unable to load ward board context' : 'Unable to load ward board'}
      description={controller.error?.message || 'Please try again.'}
      action={controller.onRetry}
      icon={AlertTriangle}
    />
  );
}

export default function WardBoardPage() {
  const controller = useWardBoardPageController();
  const ready = controller.status === 'ready';
  return (
    <PageShell className={cn('text-foreground', ready && 'relative flex h-0 flex-auto')}>
      {controller.pageMeta}
      {ready ? (
        <WardBoardReadyView board={controller.board} actions={controller.actions} />
      ) : (
        <>
          <PageHeader title="Ward Board" />
          <WardBoardEntry controller={controller} />
        </>
      )}
    </PageShell>
  );
}
