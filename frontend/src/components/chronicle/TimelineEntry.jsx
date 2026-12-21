import { useChronicleClinicalPermissions } from '@/features/patients/chronicle/clinicalPermissions';
import { NoteReaderContext } from '@/features/clinical-notes/NoteReaderContext';
import TimelineEntryClinicalNote from './TimelineEntryClinicalNote';
import { useContext, useEffect, useRef, useState } from 'react';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

import {
  LabResultContent,
  MedicationContent,
  NotePreview,
  ReferralContent,
  TimelineEntryContent,
  VitalsContent,
} from './TimelineEntryContent';
import TimelineEntryFrame from './TimelineEntryFrame';
import {
  hasEntryDetailContent,
  isInlineExpandableNoteEntry,
  normalizeExpansionId,
} from './chronicleNoteUtils';
import {
  buildCopyNoteEntry,
  buildEditNotePayload,
  getTimelineEntryConfig,
  getTimelineEntryTimestamp,
  isCopyableTimelineNote,
  isEditableTimelineNote,
} from './timelineEntryFrameUtils';

/**
 * TimelineEntry - A chronological entry in the patient's clinical chronicle.
 *
 * The frame owns note actions and expansion state; type-specific clinical
 * rendering is delegated to TimelineEntryContent so each display contract stays
 * reviewable in isolation.
 */
const TimelineEntry = ({
  entry,
  index = 0,
  virtualRow,
  isRecent = false,
  className,
  currentUserId,
  onCopyNote,
  onEditNote,
  onNoteUpdated,
  isNoteExpanded,
  onToggleNoteExpanded,
}) => {
  const permissions = useChronicleClinicalPermissions();
  const [isFallbackNoteExpanded, setIsFallbackNoteExpanded] = useState(false);

  const hasAnimatedRef = useRef(false);
  useEffect(() => { hasAnimatedRef.current = true; }, []);

  const config = getTimelineEntryConfig(entry.type);
  const reader = useContext(NoteReaderContext);
  const v2 = isRustV2ApiMode();
  const rustNote = v2 && (entry.entry_type === 'note' || ['doctor_note', 'nursing_note', 'allied_health_note', 'note_amendment'].includes(entry.type));
  const inlineLab = v2 && (entry.type === 'lab_order' || (entry.type === 'lab_result' && entry.data?.ordered_definition));
  const entryTimestamp = getTimelineEntryTimestamp(entry);
  const hasDetailContent = permissions.can_view_full_clinical && !inlineLab && (rustNote
    ? !reader && entry.type !== 'note_amendment'
    : hasEntryDetailContent(entry));
  const canInlineExpand = !rustNote && isInlineExpandableNoteEntry(entry);
  const noteBodyId = normalizeExpansionId(entry?.id)
    ? `chronicle-note-body-${normalizeExpansionId(entry.id)}`
    : undefined;
  const noteExpanded = typeof isNoteExpanded === 'boolean'
    ? isNoteExpanded
    : isFallbackNoteExpanded;
  const canCopyNote = !rustNote && permissions.can_add_note && isCopyableTimelineNote(entry);
  const canEditNote = !rustNote && permissions.can_add_note && Boolean(onEditNote) && isEditableTimelineNote(entry, currentUserId);
  const actionCapabilities = {
    canCopyNote,
    canEditNote,
    canInlineExpand,
    hasDetailContent,
  };
  const copyNoteEntry = canCopyNote ? buildCopyNoteEntry(entry, config.label) : null;

  const handleEditClick = () => {
    if (!onEditNote) return;

    onEditNote(buildEditNotePayload(entry));
  };

  const handleToggleNoteExpanded = () => {
    if (!canInlineExpand && !rustNote) {
      return;
    }

    if (onToggleNoteExpanded && entry?.id !== null && entry?.id !== undefined) {
      onToggleNoteExpanded(entry.id);
      return;
    }

    setIsFallbackNoteExpanded((previous) => !previous);
  };

  if (!permissions.can_view_full_clinical && !['vitals', 'lab_result', 'lab_order', 'medication', 'prescription'].includes(entry.type)) {
    const summary = { id: entry.id, type: entry.type, title: entry.title, author: entry.author, visitLabel: entry.visitLabel, timestamp: entryTimestamp };
    const status = entry.status || entry.data?.status;
    return (
      <TimelineEntryFrame
        virtualRow={virtualRow}
        key="summary"
        capabilities={{ canCopyNote: false, canEditNote: false, canInlineExpand: false, hasDetailContent: false }}
        config={config}
        entry={summary}
        entryTimestamp={entryTimestamp}
        index={index}
        className={className}
        isRecent={isRecent}
        hasAnimated={v2 || hasAnimatedRef.current}
      >
        <p className="font-medium">{entry.title || config.label}</p>
        {status && <p className="text-sm text-muted-foreground">{status}</p>}
      </TimelineEntryFrame>
    );
  }

  return (
    <TimelineEntryFrame
      virtualRow={virtualRow}
      key={permissions.can_view_full_clinical ? 'full' : 'summary'}
      capabilities={actionCapabilities}
      className={className}
      config={config}
      copyNoteEntry={copyNoteEntry}
      currentUserId={currentUserId}
      entry={entry}
      entryTimestamp={entryTimestamp}
      hasAnimated={v2 || hasAnimatedRef.current}
      index={index}
      isRecent={isRecent}
      noteBodyId={noteBodyId}
      noteExpanded={noteExpanded}
      onCopyNote={onCopyNote}
      onEditClick={handleEditClick}
      onEditNote={onEditNote}
      onNoteUpdated={onNoteUpdated}
      onToggleNoteExpanded={handleToggleNoteExpanded}
    >
      {rustNote ? (
        <TimelineEntryClinicalNote
          entry={entry}
          reader={reader}
          expanded={noteExpanded}
          onToggle={handleToggleNoteExpanded}
        />
      ) : <TimelineEntryContent
        canInlineExpand={canInlineExpand}
        entry={entry}
        noteBodyId={noteBodyId}
        noteExpanded={noteExpanded}
      />}
    </TimelineEntryFrame>
  );
};

/**
 * TimelineGroup - Groups timeline entries by date.
 */
const TimelineGroup = ({ date, entries, startIndex = 0 }) => {
  return (
    <div className="mb-8 last:mb-0">
      <div className="flex items-center gap-4 mb-4 ml-8">
        <h3 className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
          {date}
        </h3>
        <div className="flex-1 h-px bg-gradient-to-r from-border to-transparent" />
      </div>

      <div>
        {entries.map((entry, i) => (
          <TimelineEntry
            key={entry.id || `entry-${startIndex + i}`}
            entry={entry}
            index={startIndex + i}
            isRecent={i === 0 && date === 'Today'}
          />
        ))}
      </div>
    </div>
  );
};

export default TimelineEntry;
export {
  LabResultContent,
  MedicationContent,
  NotePreview,
  ReferralContent,
  TimelineEntry,
  TimelineGroup,
  VitalsContent,
};
