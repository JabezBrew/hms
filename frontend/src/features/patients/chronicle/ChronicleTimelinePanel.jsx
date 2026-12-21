import { useCallback, useContext, useState } from 'react';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Search from 'lucide-react/dist/esm/icons/search.js';

import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import TimelineNoteReader from '@/components/chronicle/TimelineNoteReader';
import { getTimelineEntryConfig } from '@/components/chronicle/timelineEntryFrameUtils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
import { cn } from '@/lib/utils';
import ChronicleTimelineEntries from './ChronicleTimelineEntries';
import { formatEncounterScopeLabel, getEncounterTitle } from './useChronicleTimelineViewModel';
import { CHRONICLE_ALL_VISITS } from './visitScopeUtils';

const FILTERS = [
  { key: 'all', label: 'All', onboardingId: 'chronicle-filter-all' },
  { key: 'progress_note', label: 'Notes', onboardingId: 'chronicle-filter-notes' },
  { key: 'lab_result', label: 'Labs' },
  { key: 'vitals', label: 'Vitals' },
  { key: 'medication', label: 'Meds' },
];
const OTHER_FILTERS = [
  { key: 'problem', label: 'Problems' },
  { key: 'allergy', label: 'Allergies' },
  { key: 'ward_round', label: 'Past rounds' },
];

function VisitScopeSelector({
  activeEncounter, selectedEncounter, visitState, visitScopeOptions,
  onViewAllHistory, onViewCurrentVisit, onVisitScopeChange,
}) {
  const { isAllVisitsScope, resolvedVisitScope, selectedEncounterId } = visitState;
  const isCurrent = activeEncounter?.id && String(activeEncounter.id) === selectedEncounterId;
  const currentLabel = activeEncounter?.admission_id ? 'Current admission' : 'Current visit';
  const label = isAllVisitsScope ? 'All history' : isCurrent ? currentLabel : getEncounterTitle(selectedEncounter);
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
      <Select value={resolvedVisitScope || CHRONICLE_ALL_VISITS} onValueChange={onVisitScopeChange}>
        <SelectTrigger aria-label="Visit focus" size="sm" className="max-w-full px-2 text-sm">
          <SelectValue>{label}</SelectValue>
        </SelectTrigger>
        <SelectContent className="max-w-[calc(100vw-2rem)]">
          {visitScopeOptions.map(option => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!isAllVisitsScope && (
        <Button variant="outline" size="sm" onClick={onViewAllHistory} className="h-8 px-2.5 text-xs">
          All history
        </Button>
      )}
      {activeEncounter?.id && !isCurrent && (
        <Button variant="outline" size="sm" onClick={onViewCurrentVisit} className="h-8 px-2.5 text-xs">
          {currentLabel}
        </Button>
      )}
      {selectedEncounter && !isAllVisitsScope && (
        <span className="sr-only">Focused on {formatEncounterScopeLabel(selectedEncounter, activeEncounter?.id)}</span>
      )}
    </div>
  );
}

function ChronicleFilterTabs({ activeFilter, onFilterChange, rustV2Mode }) {
  const other = OTHER_FILTERS.find(option => option.key === activeFilter);
  return (
    <div
      role="group"
      aria-label="Record type"
      data-onboarding="chronicle-filter-group"
      className="flex min-w-0 max-w-full flex-wrap gap-0.5 rounded-lg bg-muted p-1"
    >
      {FILTERS.map(filter => {
        const Icon = filter.key === 'all' ? null : getTimelineEntryConfig(filter.key).icon;
        return (
          <button
            type="button"
            key={filter.key}
            aria-pressed={activeFilter === filter.key}
            onClick={() => onFilterChange(filter.key)}
            data-onboarding={filter.onboardingId}
            className={cn(
              'inline-flex min-h-8 items-center gap-1 rounded-[8px] px-2 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10',
              activeFilter === filter.key
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {Icon && <Icon aria-hidden="true" className="hidden size-3.5 @min-[25rem]/timeline:block" />}
            {filter.label}
          </button>
        );
      })}
      {rustV2Mode && (
        <Select value={other?.key || ''} onValueChange={onFilterChange}>
          <SelectTrigger
            aria-label="Other record types"
            size="sm"
            className={cn('gap-1 rounded-md border-0 px-2 text-[13px] font-medium',
              !other && 'bg-transparent text-muted-foreground shadow-none')}
          >
            <SelectValue placeholder="More" />
          </SelectTrigger>
          <SelectContent>
            {OTHER_FILTERS.map(option => (
              <SelectItem key={option.key} value={option.key}>{option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

function ResultCount({ searchPending, totalCount, hasNextPage }) {
  if (searchPending) return <span role="status" className="text-xs text-muted-foreground">Searching…</span>;
  if (!totalCount) return null;
  return (
    <span className="font-mono text-xs text-muted-foreground" role="status">
      {totalCount} {hasNextPage ? 'shown' : totalCount === 1 ? 'entry' : 'entries'}
    </span>
  );
}

function TimelineResults({ searchPending, error, onRefresh, children }) {
  if (searchPending) return <Skeleton className="h-32 rounded-xl motion-reduce:animate-none" aria-hidden="true" />;
  if (error) return <ObservationUnavailable onRetry={onRefresh} />;
  return children;
}

export default function ChronicleTimelinePanel({
  activeEncounter, activeFilter, expandedNoteIds, filteredEntries, groupedByEncounter,
  loadMoreRef, patientId, rustV2Mode, searchInput, selectedEncounter, timelineState,
  timelineError, totalCount, userId, visitState, visitScopeOptions,
  onClearSearch, onCopyNote, onEditNote, onFetchNextPage, onFilterChange,
  onNoteUpdated, onRefresh, onSearchInputChange, onToggleNoteExpanded, onViewAllHistory,
  onViewCurrentVisit, onVisitScopeChange,
}) {
  const patient = useContext(NotePatientContext);
  const [openVisits, setOpenVisits] = useState(null);
  const [denied, setDenied] = useState(false);
  const onVisitDenied = useCallback(() => {
    setDenied(true);
    patient?.onNoteAccessDenied?.();
  }, [patient]);
  if (denied || [401, 403].includes(timelineError?.status)) {
    return <div role="alert" className="text-sm">Record access could not be confirmed.{' '}
      <Button variant="link" size="sm" onClick={async () => {
        const refreshed = await onRefresh();
        if (refreshed?.isSuccess) setDenied(false);
      }}>Refresh record</Button>
    </div>;
  }

  // Read leases are renewed on each filter change. Keep the reader's
  // selected visits above that transition, scoped to this patient and range.
  const range = visitState.resolvedVisitScope;
  const expandedVisits = openVisits && openVisits.patientId === patientId && openVisits.range === range ? openVisits.ids : [];
  // The input changes before the debounced query. During that interval even
  // a matching preview may belong to a different note than the first action.
  const searchPending = rustV2Mode && (searchInput ?? '') !== (groupedByEncounter?.debouncedSearch ?? '');
  return (
    <TimelineNoteReader onCopyNote={onCopyNote} onEditNote={onEditNote} onAccessDenied={onVisitDenied}>
      <div className="mx-auto w-full min-w-0 max-w-5xl">
        <h2 className="sr-only">Clinical Chronicle</h2>
        <div className="@container/timeline mb-3 space-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <VisitScopeSelector {...{ activeEncounter, selectedEncounter, visitState, visitScopeOptions,
              onViewAllHistory, onViewCurrentVisit, onVisitScopeChange }} />
            <div className="relative min-w-0 flex-[1_1_10rem]">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Search timeline"
                placeholder="Search record"
                value={searchInput}
                onChange={event => onSearchInputChange(event.target.value)}
                className="h-8 pl-8 text-sm pointer-coarse:h-10"
              />
            </div>
            <Button variant="ghost" size="sm" onClick={onRefresh} aria-label="Refresh timeline" className="size-8 p-0">
              {timelineState.isTimelineLoading ? <LoadingSpinner className="size-4" /> : <RefreshCw className="size-4" />}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <ChronicleFilterTabs {...{ activeFilter, onFilterChange, rustV2Mode }} />
            <ResultCount searchPending={searchPending} totalCount={totalCount} hasNextPage={timelineState.hasNextPage} />
          </div>
        </div>
        <TimelineResults searchPending={searchPending} error={timelineError} onRefresh={onRefresh}>
          <ChronicleTimelineEntries
            {...{ activeFilter, expandedNoteIds, filteredEntries, groupedByEncounter, loadMoreRef, patientId,
              rustV2Mode, searchInput, selectedEncounter, timelineState, userId, onClearSearch, onCopyNote,
              onEditNote, onFetchNextPage, onNoteUpdated, onToggleNoteExpanded, onViewAllHistory }}
            expandedVisits={expandedVisits}
            onChangeVisits={ids => setOpenVisits({ patientId, range, ids })}
            onVisitDenied={onVisitDenied}
            selectedEncounterId={visitState.selectedEncounterId}
          />
        </TimelineResults>
      </div>
    </TimelineNoteReader>
  );
}
