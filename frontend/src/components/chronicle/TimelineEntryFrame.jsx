import "./TimelineEntryFrame.css";
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.js';
import Copy from 'lucide-react/dist/esm/icons/copy.js';
import Expand from 'lucide-react/dist/esm/icons/expand.js';
import Pencil from 'lucide-react/dist/esm/icons/pencil.js';
import { lazy, Suspense, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import {
  formatRelativeTimelineTime,
  formatTimelineTime,
  getTimelineBadgeClass,
} from "./timelineEntryFrameUtils";

const NoteDetailModal = lazy(() => import("./NoteDetailModal"));
const CopyNoteModal = lazy(() => import("./CopyNoteModal"));

const TimelineEntryMeta = ({ entry, config, entryTimestamp, onResultDetails }) => {
  const Icon = config.icon;

  return (
    <div className="mb-1.5 flex min-w-0 flex-wrap items-center justify-between gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
        <time className="min-w-0 [overflow-wrap:anywhere] font-mono text-xs text-primary">
          {formatTimelineTime(entryTimestamp)}
        </time>
        <span className={getTimelineBadgeClass(config.color)}>
          <Icon className="size-3 mr-1 inline" />
          {config.label}
        </span>
        {onResultDetails && (
          <button type="button" className="min-h-6 text-xs font-medium text-primary hover:underline pointer-coarse:min-h-10"
            aria-haspopup="dialog" onClick={onResultDetails}>
            Result details
          </button>
        )}
        {entry.visitLabel && <span className="text-xs text-muted-foreground">{entry.visitLabel}</span>}
        {entry.has_edits && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <Pencil className="size-2.5" />
            Edited
            {entry.updated_at && (
              <span className="text-amber-500/70 ml-1">
                · {formatRelativeTimelineTime(entry.updated_at)}
              </span>
            )}
          </span>
        )}
      </div>
      {entry.author && (
        <span className="min-w-0 [overflow-wrap:anywhere] font-mono text-xs text-muted-foreground sm:text-right">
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
          className="font-mono text-xs text-primary p-0 h-auto hover:bg-transparent"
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
          className="font-mono text-xs text-primary p-0 h-auto hover:bg-transparent"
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
          className="font-mono text-xs text-muted-foreground p-0 h-auto hover:bg-transparent hover:text-primary"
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
          className="font-mono text-xs text-muted-foreground p-0 h-auto hover:bg-transparent hover:text-primary"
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
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isCopyModalOpen, setIsCopyModalOpen] = useState(false);
  const [detailVisited, setDetailVisited] = useState(false);
  const resultDetails = entry.type === 'lab_result' && capabilities.hasDetailContent;
  const rustNote = isRustV2ApiMode() && (entry.entry_type === 'note' || ['doctor_note', 'nursing_note', 'allied_health_note'].includes(entry.type));

  return (
    <article
      ref={virtualRow?.measure}
      data-index={index}
      aria-posinset={virtualRow ? index + 1 : undefined}
      aria-setsize={virtualRow?.count}
      className={cn(
        "min-w-0 max-w-full pl-5 pb-3",
        virtualRow ? "absolute inset-x-0 top-0" : "relative last:pb-0",
        !virtualRow && !hasAnimated && "animate-chronicle-enter",
        className
      )}
      style={virtualRow ? { transform: `translateY(${virtualRow.offset}px)` } : !hasAnimated ? { animationDelay: `${Math.min(index, 4) * 50}ms` } : undefined}
    >
      <div className="timeline-spine" />
      <div className={cn(
        "timeline-node",
        config.nodeClass,
        isRecent && "animate-node-pulse"
      )} />

      <div className={cn(
        "chronicle-timeline-card min-w-0 max-w-full overflow-hidden border-b border-border/70 pb-3 [overflow-wrap:anywhere]",
        "hover:border-border transition-colors group"
      )}>
        <TimelineEntryMeta
          config={config}
          entry={entry}
          entryTimestamp={entryTimestamp}
          onResultDetails={resultDetails ? () => setIsModalOpen(true) : undefined}
        />
        {children}
        <TimelineEntryActions
          capabilities={resultDetails ? { ...capabilities, hasDetailContent: false } : capabilities}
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
