import { useEffect, useMemo, useRef, useState } from 'react';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import ChevronsUp from 'lucide-react/dist/esm/icons/chevrons-up.js';

import TimelineEntryList from './TimelineEntryList';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
import { usePatientChronicleTimeline } from '@/features/patients/hooks/usePatientQueries';
import { useChronicleClinicalPermissions } from './clinicalPermissions';
import { timelineParams } from './timelineFilters';
import { formatEncounterDateRange, getEncounterTitle, timelineRows } from './useChronicleTimelineViewModel';

function Pagination({ query, loadMoreRef, onFetchNextPage }) {
  if (!query.hasNextPage) return null;
  return (
    <div ref={loadMoreRef} className="flex justify-center">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="pointer-coarse:min-h-10"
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

const VISIT_PREVIEW = 20;
const NO_EXPANDED_VISITS = [];

function OtherVisits({ groupedByEncounter, patientId, activeFilter, actions, expandedVisits = NO_EXPANDED_VISITS, onChangeVisits }) {
  const { encounters, debouncedSearch } = groupedByEncounter;
  // A filter refresh can remount this list with an older visit still open.
  // Keep those protected reads mounted even if the chronology changes.
  const expanded = new Set(expandedVisits);
  const hasOlderPanel = expanded.size > 0 && encounters.some((visit, index) =>
    index >= VISIT_PREVIEW && expanded.has(String(visit.id)));
  const [showAll, setShowAll] = useState(false);
  const focusRequested = useRef(false);
  const heading = useRef(null);
  if (!encounters.length || activeFilter === 'allergy' || activeFilter === 'problem') return null;
  const preview = encounters.length > 40 && !showAll && !hasOlderPanel;

  function changeVisits(ids) {
    // Closing the oldest open panel must not remove its focused trigger.
    if (hasOlderPanel) setShowAll(true);
    onChangeVisits(ids);
  }

  function focusFirstNew(label) {
    // Focus only after explicit disclosure, never on a filter refresh.
    if (!label || !focusRequested.current) return;
    focusRequested.current = false;
    label.closest('button')?.focus();
  }

  return (
    <section className="mt-3 border-t border-border">
      <div className="flex flex-wrap items-center justify-between gap-x-2 pt-3">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">Other visits</h3>
        {expanded.size > 1 && (
          <Button type="button" size="sm" variant="ghost" className="px-2 text-primary pointer-coarse:min-h-10"
            onClick={() => {
              heading.current?.focus({ preventScroll: true });
              changeVisits([]);
            }}
          >
            <ChevronsUp aria-hidden="true" className="size-3.5" />
            Collapse open visits
          </Button>
        )}
      </div>
      <Accordion type="multiple" value={expandedVisits} onValueChange={changeVisits}>
        {(preview ? encounters.slice(0, VISIT_PREVIEW) : encounters).map((encounter, index) => (
          <AccordionItem key={encounter.id} value={String(encounter.id)}>
            <AccordionTrigger className="min-w-0 items-center py-3 hover:no-underline hover:text-primary">
              <span
                ref={index === VISIT_PREVIEW ? focusFirstNew : undefined}
                className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1"
              >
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
      {preview && (
        <Button type="button" variant="ghost" size="sm" className="pointer-coarse:min-h-10" onClick={() => {
          focusRequested.current = true;
          setShowAll(true);
        }}>
          Show {encounters.length - VISIT_PREVIEW} more visits
        </Button>
      )}
    </section>
  );
}

function TimelineEmptyState({ searchInput, selectedEncounterId, onClearSearch, onViewAllHistory }) {
  return (
    <div className="py-3 text-center text-sm text-muted-foreground">
      <p>{searchInput ? 'No entries match your search' : selectedEncounterId
        ? 'No matching entries for this visit' : 'No entries found'}</p>
      {searchInput && <Button variant="ghost" size="sm" className="pointer-coarse:min-h-10" onClick={onClearSearch}>Clear search</Button>}
      {!searchInput && selectedEncounterId && (
        <Button variant="ghost" size="sm" className="pointer-coarse:min-h-10" onClick={onViewAllHistory}>View all history</Button>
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
        <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-foreground">
            <Calendar aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            {formatEncounterDateRange(selectedEncounter)}
          </span>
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
        <OtherVisits
          key={`${patientId}:${selectedEncounterId}`}
          {...{ groupedByEncounter, patientId, activeFilter, actions, expandedVisits, onChangeVisits }}
        />
      )}
    </div>
  );
}
