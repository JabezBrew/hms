import { useEffect, useMemo } from 'react';

import TimelineEntry from '@/components/chronicle/TimelineEntry';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
import { usePatientChronicleTimeline } from '@/features/patients/hooks/usePatientQueries';
import { useChronicleClinicalPermissions } from './clinicalPermissions';
import { timelineParams } from './timelineFilters';
import { formatEncounterDateRange, getEncounterTitle, timelineRows } from './useChronicleTimelineViewModel';

function TimelineEntryList({ entries, actions }) {
  return entries.map((entry, index) => (
    <TimelineEntry
      key={`${entry.entry_type || entry.type}:${entry.id}`}
      entry={entry}
      index={index}
      currentUserId={actions.userId}
      isNoteExpanded={actions.expandedNoteIds.has(String(entry.id))}
      onToggleNoteExpanded={actions.onToggleNoteExpanded}
      onCopyNote={actions.onCopyNote}
      onEditNote={actions.onEditNote}
      onNoteUpdated={actions.onNoteUpdated}
    />
  ));
}

function Pagination({ query, loadMoreRef, onFetchNextPage }) {
  if (!query.hasNextPage) return null;
  return (
    <div ref={loadMoreRef} className="flex justify-center">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={query.isFetchingNextPage}
        onClick={() => onFetchNextPage({ cancelRefetch: false })}
      >
        {query.isFetchingNextPage ? <><LoadingSpinner className="size-4" /> Loading more…</> : 'Load more'}
      </Button>
    </div>
  );
}

// Mounted only when the corresponding accordion opens. Each panel has its own
// cursor and uses the same protected read and cancellation as the main list.
function VisitEntries({ encounterId, patientId, activeFilter, search, actions }) {
  const { can_view_full_clinical: fullClinical } = useChronicleClinicalPermissions();
  const query = usePatientChronicleTimeline(patientId, timelineParams(activeFilter, search, encounterId, fullClinical));
  const entries = useMemo(() => timelineRows(query.data, null, true), [query.data]);
  const { onVisitDenied } = actions;
  useEffect(() => {
    if ([401, 403].includes(query.error?.status)) onVisitDenied();
  }, [onVisitDenied, query.error?.status]);
  if (query.error) return <ObservationUnavailable onRetry={() => query.refetch()} />;
  if (!query.data) return <LoadingSpinner className="size-4" />;
  return (
    <>
      <TimelineEntryList entries={entries} actions={actions} />
      {!entries.length && !query.hasNextPage && (
        <p className="text-sm text-muted-foreground">No matching records for this visit.</p>
      )}
      <Pagination query={query} onFetchNextPage={query.fetchNextPage} />
    </>
  );
}

function OtherVisits({ groupedByEncounter, patientId, activeFilter, actions, expandedVisits, onChangeVisits }) {
  const { encounters, debouncedSearch } = groupedByEncounter;
  if (!encounters.length || activeFilter === 'allergy' || activeFilter === 'problem') return null;
  return (
    <section className="mt-3 border-t border-border">
      <h3 className="pt-3 text-sm font-semibold">Other visits</h3>
      <Accordion type="multiple" value={expandedVisits} onValueChange={onChangeVisits}>
        {encounters.map(encounter => (
          <AccordionItem key={encounter.id} value={String(encounter.id)}>
            <AccordionTrigger className="min-w-0 items-center py-3 hover:no-underline hover:text-primary">
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                {getEncounterTitle(encounter)}
                <span className="font-mono text-xs text-muted-foreground">{formatEncounterDateRange(encounter)}</span>
              </span>
            </AccordionTrigger>
            <AccordionContent className="pl-3">
              <VisitEntries {...{ patientId, activeFilter, actions }} encounterId={encounter.id} search={debouncedSearch} />
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  );
}

function TimelineEmptyState({ searchInput, selectedEncounterId, onClearSearch, onViewAllHistory }) {
  return (
    <div className="py-3 text-center text-sm text-muted-foreground">
      <p>{searchInput ? 'No entries match your search' : selectedEncounterId
        ? 'No matching entries for this visit' : 'No entries found'}</p>
      {searchInput && <Button variant="ghost" size="sm" onClick={onClearSearch}>Clear search</Button>}
      {!searchInput && selectedEncounterId && (
        <Button variant="ghost" size="sm" onClick={onViewAllHistory}>View all history</Button>
      )}
    </div>
  );
}

export default function ChronicleTimelineEntries({
  activeFilter, expandedNoteIds, expandedVisits, filteredEntries, groupedByEncounter, loadMoreRef,
  patientId, rustV2Mode, searchInput, selectedEncounter, selectedEncounterId, timelineState, userId,
  onChangeVisits, onClearSearch, onCopyNote, onEditNote, onFetchNextPage, onNoteUpdated, onToggleNoteExpanded, onViewAllHistory, onVisitDenied,
}) {
  const { isTimelineLoading, isVisitScopePending } = timelineState;
  const actions = { expandedNoteIds, onVisitDenied, userId, onCopyNote, onEditNote, onNoteUpdated, onToggleNoteExpanded };
  const loading = isTimelineLoading || isVisitScopePending;
  return (
    <div className="relative min-w-0 max-w-full">
      {selectedEncounter && (
        <div className="mb-3 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span className="font-mono">{formatEncounterDateRange(selectedEncounter)}</span>
          {selectedEncounter.practitioner_name}
          {selectedEncounter.status && <span className="capitalize">{selectedEncounter.status.replaceAll('-', ' ')}</span>}
        </div>
      )}
      {loading && !filteredEntries.length && <Skeleton className="mb-3 h-32 w-full rounded-xl" />}
      <TimelineEntryList entries={filteredEntries} actions={actions} />
      {!loading && !filteredEntries.length && (
        <TimelineEmptyState {...{ searchInput, selectedEncounterId, onClearSearch, onViewAllHistory }} />
      )}
      <Pagination query={timelineState} {...{ loadMoreRef, onFetchNextPage }} />
      {rustV2Mode && patientId && selectedEncounterId && (
        <OtherVisits {...{ groupedByEncounter, patientId, activeFilter, actions, expandedVisits, onChangeVisits }} />
      )}
    </div>
  );
}
