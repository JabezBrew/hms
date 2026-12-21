import { useTimelineWindow } from '@/components/ui/timeline-window/windowTrigger';
import { LabComparisonButton } from './LabComparison';
import "./TimelineEntryFrame.css";
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.js';
import Copy from 'lucide-react/dist/esm/icons/copy.js';
import Expand from 'lucide-react/dist/esm/icons/expand.js';
import Pencil from 'lucide-react/dist/esm/icons/pencil.js';
import { lazy, Suspense, useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { NoteReaderContext } from "@/features/clinical-notes/NoteReaderContext";
import { cn } from "@/lib/utils";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import {
  formatRelativeTimelineTime,
  formatTimelineTime,
  getTimelineBadgeClass,
} from "./timelineEntryFrameUtils";

const NoteDetailModal = lazy(() => import("./NoteDetailModal"));
const CopyNoteModal = lazy(() => import("./CopyNoteModal"));

const TimelineEntryMeta = ({ entry, config, entryTimestamp }) => {
  const Icon = config.icon;

  return (
    <div className="mb-1.5 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <time className="min-w-0 [overflow-wrap:anywhere] font-mono text-xs font-medium text-primary">
          {formatTimelineTime(entryTimestamp)}
        </time>
        <span className={getTimelineBadgeClass(config.color)}>
          <Icon aria-hidden="true" className="size-3 mr-1 inline" />
          {config.label}
        </span>
        {entry.type === 'lab_result' && <LabComparisonButton entry={entry} />}
        {entry.visitLabel && <span className="text-xs text-muted-foreground">{entry.visitLabel}</span>}
        {entry.has_edits && (
          <span className="badge-chronicle-amber gap-1">
            <Pencil className="size-2.5" />
            Edited
            {entry.updated_at && (
              <span className="ml-1">
                · {formatRelativeTimelineTime(entry.updated_at)}
              </span>
            )}
          </span>
        )}
      </div>
      {entry.author && (
        <span className="min-w-0 [overflow-wrap:anywhere] text-[13px] font-medium leading-5 text-muted-foreground">
          {entry.author}
        </span>
      )}
    </div>
  );
};

const TimelineEntryActions = ({
  capabilities,
  noteBodyId,
  noteExpanded,
  onEditClick,
  onOpenCopyModal,
  onOpenDetailModal,
  onToggleNoteExpanded,
}) => {
  const { canCopyNote, canEditNote, canInlineExpand, hasDetailContent } = capabilities;

  if (!hasDetailContent && !canCopyNote && !canEditNote && !canInlineExpand) {
    return null;
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2">
      {canInlineExpand && (
        <Button
          variant="ghost"
          size="sm"
          className="text-sm text-primary px-1 pointer-coarse:min-h-10 hover:bg-transparent"
          onClick={onToggleNoteExpanded}
          aria-controls={noteBodyId}
          aria-expanded={noteExpanded}
        >
          {noteExpanded ? (
            <ChevronUp className="size-3 mr-1" />
          ) : (
            <ChevronDown className="size-3 mr-1" />
          )}
          {noteExpanded ? 'Collapse note' : 'Open note'}
        </Button>
      )}
      {hasDetailContent && (
        <Button
          variant="ghost"
          size="sm"
          className="text-sm text-primary px-1 pointer-coarse:min-h-10 hover:bg-transparent"
          onClick={onOpenDetailModal}
        >
          <Expand className="size-3 mr-1" />
          {canInlineExpand ? 'Focus view' : 'View details'}
        </Button>
      )}
      {canEditNote && (
        <Button
          variant="ghost"
          size="sm"
          className="text-sm text-muted-foreground px-1 pointer-coarse:min-h-10 hover:bg-transparent hover:text-primary"
          onClick={onEditClick}
        >
          <Pencil className="size-3 mr-1" />
          Edit
        </Button>
      )}
      {canCopyNote && (
        <Button
          variant="ghost"
          size="sm"
          className="text-sm text-muted-foreground px-1 pointer-coarse:min-h-10 hover:bg-transparent hover:text-primary"
          onClick={onOpenCopyModal}
        >
          <Copy className="size-3 mr-1" />
          Copy note
        </Button>
      )}
    </div>
  );
};

const TimelineEntryModals = ({
  canCopyNote,
  copyNoteEntry,
  currentUserId,
  entry,
  isCopyModalOpen,
  isModalOpen,
  focusKey,
  retainDetail,
  onCopyNote,
  onEditNote,
  onNoteUpdated,
  setIsCopyModalOpen,
  setIsModalOpen,
}) => (
  <>
    {(isModalOpen || retainDetail) && (
      <Suspense fallback={null}>
        <NoteDetailModal
          open={isModalOpen}
          focusKey={focusKey}
          onOpenChange={setIsModalOpen}
          entry={entry}
          currentUserId={currentUserId}
          onEditNote={onEditNote}
          onNoteUpdated={onNoteUpdated}
        />
      </Suspense>
    )}

    {canCopyNote && isCopyModalOpen && (
      <Suspense fallback={null}>
        <CopyNoteModal
          open={isCopyModalOpen}
          onOpenChange={setIsCopyModalOpen}
          noteEntry={copyNoteEntry}
          onCopyConfirm={onCopyNote}
        />
      </Suspense>
    )}
  </>
);

const TimelineEntryFrame = ({
  capabilities,
  children,
  className,
  config,
  copyNoteEntry,
  currentUserId,
  entry,
  entryTimestamp,
  hasAnimated,
  index,
  virtualRow,
  isRecent,
  noteBodyId,
  noteExpanded,
  onEditClick,
  onEditNote,
  onNoteUpdated,
  onCopyNote,
  onToggleNoteExpanded,
}) => {
  const { open: isModalOpen, setOpen: setIsModalOpen, focusKey } = useTimelineWindow();
  const [isCopyModalOpen, setIsCopyModalOpen] = useState(false);
  const [detailVisited, setDetailVisited] = useState(false);
  const rustNote = isRustV2ApiMode() && (entry.entry_type === 'note' || ['doctor_note', 'nursing_note', 'allied_health_note'].includes(entry.type));
  const reader = useContext(NoteReaderContext);
  const reading = rustNote && reader?.canRead && reader.patientId === entry.patient_id
    && reader.focusedIds?.has(entry.id);

  return (
    <article
      ref={virtualRow?.measure}
      data-index={index}
      aria-posinset={virtualRow ? index + 1 : undefined}
      aria-setsize={virtualRow?.count}
      aria-current={reading ? 'true' : undefined}
      className={cn(
        "min-w-0 max-w-full pl-5 pb-2",
        virtualRow ? "absolute inset-x-0 top-0" : "relative last:pb-0",
        !virtualRow && !hasAnimated && "animate-chronicle-enter",
        className
      )}
      style={virtualRow ? { transform: `translateY(${virtualRow.offset}px)` } : undefined}
    >
      <div className="timeline-spine" />
      <div className={cn(
        "timeline-node",
        config.nodeClass,
        isRecent && "animate-node-pulse"
      )} />

      <div className={cn(
        "chronicle-timeline-card group min-w-0 max-w-full overflow-hidden rounded-[var(--radius-card)] border px-3 py-2 text-card-foreground [overflow-wrap:anywhere] motion-safe:transition-colors",
        noteExpanded || reading ? "bg-card shadow-[var(--shadow-card)]" : "bg-sidebar/60",
        reading ? "border-primary ring-1 ring-primary" : "border-border hover:border-input focus-within:border-primary",
        noteExpanded && !reading && "border-primary/40"
      )}>
        <TimelineEntryMeta
          config={config}
          entry={entry}
          entryTimestamp={entryTimestamp}
        />
        {children}
        <TimelineEntryActions
          capabilities={capabilities}
          noteBodyId={noteBodyId}
          noteExpanded={noteExpanded}
          onEditClick={onEditClick}
          onOpenCopyModal={() => setIsCopyModalOpen(true)}
          onOpenDetailModal={() => { setDetailVisited(true); setIsModalOpen(true); }}
          onToggleNoteExpanded={onToggleNoteExpanded}
        />
      </div>

      <TimelineEntryModals
        canCopyNote={capabilities.canCopyNote}
        copyNoteEntry={copyNoteEntry}
        currentUserId={currentUserId}
        entry={entry}
        isCopyModalOpen={isCopyModalOpen}
        isModalOpen={isModalOpen}
        focusKey={focusKey}
        retainDetail={rustNote && detailVisited && capabilities.hasDetailContent}
        onCopyNote={onCopyNote}
        onEditNote={onEditNote}
        onNoteUpdated={onNoteUpdated}
        setIsCopyModalOpen={setIsCopyModalOpen}
        setIsModalOpen={setIsModalOpen}
      />
    </article>
  );
};

export default TimelineEntryFrame;
