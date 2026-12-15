import { useCallback, useMemo, useState } from 'react';

import { getInitialExpandedNoteIds } from '@/components/chronicle/chronicleNoteUtils';

// Derive the newest note from the pages actually present. The first page can
// contain only results, and a refresh can add a newer note to the same visit.
export function useChronicleTimelineExpansion({
  activeFilter,
  debouncedSearch,
  filteredEntries,
  patientId,
  resolvedVisitScope,
}) {
  const [manual, setManual] = useState(null);
  const overrides = manual?.patientId === patientId && manual?.visit === resolvedVisitScope
    && manual?.filter === activeFilter && manual?.search === debouncedSearch
    ? manual?.overrides : null;
  const expandedNoteIds = useMemo(() => {
    const ids = getInitialExpandedNoteIds({ entries: filteredEntries });
    overrides?.forEach((open, id) => {
      if (open) ids.add(id);
      else ids.delete(id);
    });
    return ids;
  }, [filteredEntries, overrides]);

  const toggleNoteExpanded = useCallback((noteId) => {
    const id = String(noteId);
    const next = new Map(overrides);
    next.set(id, !expandedNoteIds.has(id));
    setManual({ patientId, visit: resolvedVisitScope, filter: activeFilter, search: debouncedSearch, overrides: next });
  }, [activeFilter, debouncedSearch, expandedNoteIds, overrides, patientId, resolvedVisitScope]);

  return { expandedNoteIds, toggleNoteExpanded };
}
