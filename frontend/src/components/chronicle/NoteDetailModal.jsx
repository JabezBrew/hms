import XIcon from 'lucide-react/dist/esm/icons/x.js';
import Pencil from 'lucide-react/dist/esm/icons/pencil.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Pill from 'lucide-react/dist/esm/icons/pill.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import LogOut from 'lucide-react/dist/esm/icons/log-out.js';
import { lazy, Suspense, useState } from "react";
import { cn } from "@/lib/utils";
import { DialogPortal } from '@/components/ui/dialog';
import * as DialogPrimitive from "@radix-ui/react-dialog";

import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import ChronicleNoteBody from "./ChronicleNoteBody";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const NoteHistoryModal = lazy(() => import("./NoteHistoryModal"));
const ClinicalNoteDialog = lazy(() => import('@/features/clinical-notes/components/ClinicalNoteDialog'));
const WardRoundHistoryDialog = lazy(() => import('@/features/patients/chronicle/ward-round/history/WardRoundHistoryDialog'));

/**
 * NoteDetailModal - A generic modal for viewing full note content
 *
 * Renders any note data structure in a scrollable dialog.
 * Works with SOAP notes, progress notes, or any structured clinical data.
 *
 * Props:
 * - open: boolean - controls modal visibility
 * - onOpenChange: (open: boolean) => void - callback when modal open state changes
 * - entry: object - the note entry to display
 * - currentUserId: string - current logged-in user's ID for edit permission check
 * - onEditNote: (editData) => void - callback when user clicks edit button
 * - onNoteUpdated: () => void - callback when a note is updated (for legacy compatibility)
 */
function sanitizeDetailData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const cleaned = { ...data };
  delete cleaned.entry_type;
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

const NoteDetailModal = ({ open, onOpenChange, entry, currentUserId, onEditNote, onNoteUpdated: _onNoteUpdated }) => {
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

  const entryConfig = {
    doctor_note: { icon: FileText, label: 'Doctor Note', color: 'text-amber-600' },
    progress_note: { icon: FileText, label: 'Progress Note', color: 'text-amber-600' },
    soap_note: { icon: FileText, label: 'SOAP Note', color: 'text-amber-600' },
    vitals: { icon: Activity, label: 'Vitals', color: 'text-emerald-600' },
    medication: { icon: Pill, label: 'Medication', color: 'text-sky-600' },
    prescription: { icon: Pill, label: 'Prescription', color: 'text-sky-600' },
    order: { icon: ClipboardList, label: 'Order', color: 'text-sky-600' },
    consult: { icon: Stethoscope, label: 'Consultation', color: 'text-amber-600' },
    consult_note: { icon: Stethoscope, label: 'Consult Note', color: 'text-amber-600' },
    admission: { icon: UserPlus, label: 'Admission', color: 'text-emerald-600' },
    admission_note: { icon: UserPlus, label: 'Admission Note', color: 'text-emerald-600' },
    discharge: { icon: LogOut, label: 'Discharge', color: 'text-emerald-600' },
    discharge_note: { icon: LogOut, label: 'Discharge Note', color: 'text-emerald-600' },
    nursing_note: { icon: FileText, label: 'Nursing Note', color: 'text-sky-600' },
    allied_health_note: { icon: Stethoscope, label: 'Allied Health Note', color: 'text-emerald-600' },
    procedure: { icon: Activity, label: 'Procedure', color: 'text-rose-600' },
  };

  const config = entryConfig[entry.type] || entryConfig.doctor_note;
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

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogPrimitive.Overlay
          className="fixed inset-0 z-[300] bg-foreground/30 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
        />

        <DialogPrimitive.Content
          className={cn(
            "fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2",
            "z-[300] w-[calc(100vw-2rem)] max-w-xl",
            "max-h-[85dvh] flex flex-col",
            "bg-card rounded-[20px] border border-border p-6 shadow-[var(--shadow-card)]",
            "data-[state=open]:animate-in data-[state=closed]:animate-out",
            "data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            "data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
          )}
        >
          {/* Header */}
          <div className="flex flex-col gap-2 text-center sm:text-left flex-shrink-0">
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2">
                <Icon className={cn("size-5", config.color)} />
                <DialogPrimitive.Title className="text-lg leading-none font-semibold">
                  {entry.title || config.label}
                </DialogPrimitive.Title>
              </div>
              {/* Edit and History buttons */}
              {isEditableNoteType && (
                <div className="flex items-center gap-1 mr-8">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs"
                    onClick={() => setHistoryOpen(true)}
                  >
                    <History className="size-3.5 mr-1" />
                    History
                    {entry.version_count > 0 && (
                      <span className="ml-1 px-1.5 py-0.5 bg-muted rounded-full text-[10px]">
                        {entry.version_count}
                      </span>
                    )}
                  </Button>
                  {/* Edit button only shown to the note author */}
                  {isEditableNote && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      onClick={handleEditClick}
                      disabled={!onEditNote}
                    >
                      <Pencil className="size-3.5 mr-1" />
                      Edit
                    </Button>
                  )}
                </div>
              )}
            </div>
            <DialogPrimitive.Description className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="font-mono">{formatDateTime(entry.timestamp)}</span>
              {entry.author && (
                <>
                  <span className="text-muted-foreground">•</span>
                  <span>{entry.author}</span>
                </>
              )}
              {entry.has_edits && (
                <>
                  <span className="text-muted-foreground">•</span>
                  <span className="text-amber-600">Edited</span>
                </>
              )}
            </DialogPrimitive.Description>
          </div>

          {/* Scrollable content */}
          <ScrollArea className="flex-1 -mx-6 px-6 overflow-auto">
            <div className="space-y-4 py-4">
              {(entry.content || entry.data) && (
                <ChronicleNoteBody
                  content={entry.content}
                  data={sanitizeDetailData(entry.data)}
                />
              )}
            </div>
          </ScrollArea>

          {/* Close button */}
          <DialogPrimitive.Close
            className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none"
          >
            <XIcon className="size-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPortal>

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
    </DialogPrimitive.Root>
  );
};

export default NoteDetailModal;
