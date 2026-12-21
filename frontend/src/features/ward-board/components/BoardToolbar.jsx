import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import PanelsTopLeft from 'lucide-react/dist/esm/icons/panels-top-left.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { BOARD_VIEWS, DEFAULT_BOARD_VIEW, PAGE_SIZE_OPTIONS } from './wardBoardUtils';

const EMPTY_ASSIGNED_WARDS = [];

// Manual activation avoids a network request on every arrow key press.
function moveTabFocus(event) {
  const tab = event.currentTarget;
  const list = tab.parentElement;
  const targets = {
    ArrowRight: tab.nextElementSibling || list.firstElementChild,
    ArrowLeft: tab.previousElementSibling || list.lastElementChild,
    Home: list.firstElementChild,
    End: list.lastElementChild,
  };
  if (!Object.hasOwn(targets, event.key)) return;
  event.preventDefault();
  targets[event.key].focus();
}

export function BoardToolbar({
  view,
  searchValue,
  patientValue,
  wardValue,
  assignedWards = EMPTY_ASSIGNED_WARDS,
  currentWardId,
  fixedWard,
  pageSize,
  isFetching,
  searchEnabled = true,
  lockWardSelector = false,
  summaryOpen = false,
  summaryDisabled = false,
  summary,
  onViewChange,
  onSearchChange,
  onWardChange,
  onAssignedWardChange,
  onPageSizeChange,
  onClearFilters,
  onRefresh,
  onOpenSummary,
  className,
}) {
  const assignedWardOptions = Array.isArray(assignedWards)
    ? assignedWards.filter((assignment) => assignment?.ward_id)
    : [];
  const hasAssignedWardSwitcher = !lockWardSelector && assignedWardOptions.length > 1;
  const hasCurrentWardOption = !currentWardId
    || assignedWardOptions.some((assignment) => assignment.ward_id === currentWardId);
  const hasFilters = Boolean(
    (searchEnabled && searchValue) || patientValue || (!fixedWard && !lockWardSelector && !hasAssignedWardSwitcher && wardValue)
  );

  const urgencyActive = view === 'by-urgency';
  const viewCounts = {
    'by-urgency': summary?.attentionRows,
    'results': summary?.pendingResults,
    'discharge': summary?.dischargeBlockers,
    'my-work': summary?.dueWork,
  };

  return (
    <div className={cn('@container/toolbar relative z-20 border-b border-border bg-card', className)}>
      <div className="flex min-h-12 flex-wrap items-center gap-2 px-4 py-1.5 sm:px-6">
        {searchEnabled && (
          <div className="relative min-w-0 flex-1 basis-52 @[35rem]/toolbar:max-w-sm">
            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="ward-board-search"
              type="search"
              value={searchValue}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Patient, MRN, bed, ward"
              className={cn('pl-8 text-sm [&::-webkit-search-cancel-button]:hidden', searchValue && 'pr-10')}
              aria-label="Search ward board"
            />
            {searchValue ? (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute inset-y-0 right-0 grid size-10 place-items-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                aria-label="Clear search"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        )}

        {hasAssignedWardSwitcher ? (
          <div className="relative max-w-full shrink-0">
            <label className="sr-only" htmlFor="ward-board-assigned-ward">Assigned ward</label>
            <select
              id="ward-board-assigned-ward"
              value={currentWardId || ''}
              onChange={(event) => onAssignedWardChange?.(event.target.value)}
              className="h-8 max-w-full pointer-coarse:h-10 appearance-none rounded-md border border-input bg-background pl-3 pr-7 text-xs text-foreground shadow-xs focus-visible:border-ring focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]"
            >
              {!hasCurrentWardOption ? (
                <option value={currentWardId}>{wardValue || 'Current ward'}</option>
              ) : null}
              {assignedWardOptions.map((assignment) => (
                <option key={assignment.assignment_id || assignment.ward_id} value={assignment.ward_id}>
                  {assignment.ward_name || 'Assigned ward'}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          </div>
        ) : null}

        {!hasAssignedWardSwitcher && !fixedWard && !lockWardSelector ? (
          <div className="relative max-w-full shrink-0">
            <label className="sr-only" htmlFor="ward-board-ward">Ward</label>
            <select
              id="ward-board-ward"
              value={wardValue}
              onChange={(event) => onWardChange(event.target.value)}
              className="h-8 max-w-full pointer-coarse:h-10 appearance-none rounded-md border border-input bg-background pl-3 pr-7 text-xs text-foreground shadow-xs focus-visible:border-ring focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]"
            >
              <option value="">Ward scope</option>
              <option value={wardValue || ''}>{wardValue || 'Select ward…'}</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          </div>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant={urgencyActive ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={urgencyActive}
            onClick={() => onViewChange(urgencyActive ? DEFAULT_BOARD_VIEW : 'by-urgency')}
            className="h-8 pointer-coarse:h-10 gap-1.5 px-2 text-xs"
          >
            <ClipboardList className="size-3.5" aria-hidden="true" />
            Urgency view
          </Button>

          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={onClearFilters} className="h-8 pointer-coarse:h-10 px-2 text-xs text-muted-foreground">
              <X className="size-3.5" aria-hidden="true" />
              Clear
            </Button>
          ) : null}

          <label className="sr-only" htmlFor="ward-board-page-size">Rows per page</label>
          <select
            id="ward-board-page-size"
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            className="h-8 pointer-coarse:h-10 rounded-md border border-input bg-background px-2 text-xs text-foreground shadow-xs focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring"
          >
            {PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>{size} rows</option>
            ))}
          </select>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onRefresh}
            disabled={isFetching}
            aria-label="Refresh ward board"
            className="size-9 pointer-coarse:size-10"
          >
            {isFetching ? (
              <LoadingSpinner className="h-3.5 w-7" aria-hidden="true" />
            ) : (
              <RefreshCw className="size-3.5" aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenSummary}
            disabled={summaryDisabled}
            id="board-summary-toggle"
            aria-label="Board summary"
            aria-controls={summaryOpen ? 'ward-board-summary' : undefined}
            aria-expanded={summaryOpen}
            className="h-8 pointer-coarse:h-10 gap-1.5 px-2 text-xs"
          >
            <PanelsTopLeft className="size-3.5" aria-hidden="true" />
            Summary
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-0 border-t border-border px-2 sm:px-4" role="tablist" aria-label="Ward board views">
        {BOARD_VIEWS.map((item) => {
          const count = viewCounts[item.value];
          const active = view === item.value;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onKeyDown={moveTabFocus}
              className={cn(
                'relative flex min-h-8 pointer-coarse:min-h-10 shrink-0 items-center gap-1 border-b-2 px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @[35rem]/toolbar:h-9 @[35rem]/toolbar:px-3 @[35rem]/toolbar:text-sm',
                active
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              )}
              onClick={() => onViewChange(item.value)}
            >
              {item.label}
              {count != null && count > 0 ? (
                <span
                  className={cn(
                    'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-xs leading-none',
                    active ? 'bg-secondary text-primary' : 'bg-muted text-muted-foreground'
                  )}
                >
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
