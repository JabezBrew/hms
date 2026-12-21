import Pencil from 'lucide-react/dist/esm/icons/pencil.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import { lazy, Suspense, useState } from 'react';
import { TimelineWindow } from '@/components/ui/TimelineWindow';
import { getTimelineEntryConfig } from './timelineEntryFrameUtils';
import { Button } from "@/components/ui/button";
import ChronicleNoteBody from "./ChronicleNoteBody";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const NoteHistoryModal = lazy(() => import("./NoteHistoryModal"));
const ClinicalNoteDialog = lazy(() => import('@/features/clinical-notes/components/ClinicalNoteDialog'));
const WardRoundHistoryDialog = lazy(() => import('@/features/patients/chronicle/ward-round/history/WardRoundHistoryDialog'));

function sanitizeDetailData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const cleaned = { ...data };
  delete cleaned.entry_type;
  delete cleaned.observation_round_id;
  if (cleaned.medication_name && cleaned.name === cleaned.medication_name) {
    delete cleaned.name;
  }
  if (cleaned.dosage && cleaned.dose === cleaned.dosage) {
    delete cleaned.dose;
  }
  const vitalKeys = ['temperature', 'heart_rate', 'respiratory_rate', 'oxygen_saturation', 'blood_pressure', 'systolic', 'diastolic', 'pain_level'];
  if ('value' in cleaned && vitalKeys.some((key) => cleaned[key] != null)) {
    delete cleaned.value;
  }
  return cleaned;
}

const NoteDetailModal = ({ open, onOpenChange, entry, focusKey, currentUserId, onEditNote, onNoteUpdated: _onNoteUpdated }) => {
  const [historyOpen, setHistoryOpen] = useState(false);

  if (!entry || entry.type === 'lab_result') return null;
  if (isRustV2ApiMode() && entry.entry_type === 'ward_round') return <Suspense fallback={null}><WardRoundHistoryDialog {...{ open, onOpenChange, entry }} /></Suspense>;
  if (isRustV2ApiMode() && (entry.entry_type === 'note' || ['doctor_note', 'nursing_note', 'allied_health_note'].includes(entry.type))) return <Suspense fallback={null}><ClinicalNoteDialog {...{ open, onOpenChange, entry }} /></Suspense>;

  // Check if this is an editable note type (has an id, template, and data)
  // AND the current user is the author
  const isEditableNoteType = entry.id && entry.template && entry.data && [
    'doctor_note',
    'progress_note', 'soap_note', 'nursing_note', 'admission_note',
    'allied_health_note', 'discharge_note', 'consult_note', 'consult', 'procedure'
  ].includes(entry.type);

  // Only allow editing if the current user is the author
  const isEditableNote = isEditableNoteType &&
    currentUserId &&
    entry.author_id &&
    String(currentUserId) === String(entry.author_id);

  // Handle edit button click - calls the onEditNote callback
  const handleEditClick = () => {
    if (!onEditNote) return;

    onEditNote({
      noteId: entry.id,
      template: entry.template,
      templateId: entry.template?.id || entry.template_id,
      templateTitle: entry.template?.title || entry.template_title || entry.title,
      data: entry.data,
      title: entry.title,
    });

    // Close this modal when opening the edit slideover
    onOpenChange(false);
  };

  const config = getTimelineEntryConfig(entry.type);
  const Icon = config.icon;

  // Format timestamp for display
  const formatDateTime = (timestamp) => {
    if (!timestamp) return '';
    try {
      const date = new Date(timestamp);
      return date.toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  if (!open) return null;
  return (
    <TimelineWindow title={entry.title || config.label} kind={entry.type === 'vitals' ? 'vitals' : 'detail'}
      entryId={entry.id} focusKey={focusKey} onClose={() => onOpenChange(false)}
      icon={<Icon className="mr-1 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
      actions={isEditableNoteType && (
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="pointer-coarse:min-h-10 px-2 text-xs"
            onClick={() => setHistoryOpen(true)}>
            <History className="size-3.5 mr-1" />
            History
            {entry.version_count > 0 && (
              <span className="ml-1 px-1.5 py-0.5 bg-muted rounded-full text-xs">{entry.version_count}</span>
            )}
          </Button>
          {isEditableNote && (
            <Button variant="ghost" size="sm" className="pointer-coarse:min-h-10 px-2 text-xs"
              onClick={handleEditClick} disabled={!onEditNote}>
              <Pencil className="size-3.5 mr-1" />
              Edit
            </Button>
          )}
        </div>
      )}
      description={(
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{formatDateTime(entry.timestamp)}</span>
          {entry.author && <><span>•</span><span>{entry.author}</span></>}
          {entry.has_edits && <><span>•</span><span className="text-[var(--chronicle-amber-foreground)]">Edited</span></>}
        </p>
      )}
    >
      {(entry.content || entry.data) && (
        <ChronicleNoteBody content={entry.content} data={sanitizeDetailData(entry.data)} />
      )}

      {/* Version History Modal - viewable by anyone who can view the note */}
      {isEditableNoteType && historyOpen && (
        <Suspense fallback={null}>
          <NoteHistoryModal
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            noteId={entry.id}
            noteTitle={entry.title || config.label}
          />
        </Suspense>
      )}
    </TimelineWindow>
  );
};

export default NoteDetailModal;
