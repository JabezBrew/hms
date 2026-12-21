import { useId } from 'react';
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.js';
import Expand from 'lucide-react/dist/esm/icons/expand.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import { CopyFromPreview, NoteAction, NoteHistoryAction, ProtectedNote } from '@/features/clinical-notes/components/ProtectedNote';
import { validId } from '@/features/clinical-notes/model';
import ClinicalNotePreview from './ClinicalNotePreview';
import { formatTimelineTime } from './timelineEntryFrameUtils';

export default function TimelineEntryClinicalNote({ entry, reader, expanded, onToggle }) {
  const bodyId = useId();
  const amendment = entry.type === 'note_amendment';
  const data = entry.data || {};
  const id = amendment ? data.note_id : entry.id;
  const version = data.version ?? entry.version;
  const target = { id, title: entry.title, minimumVersion: version };
  const linked = amendment && validId(entry.id) && Number.isSafeInteger(version) && version > 1;
  if (!reader?.canRead || !validId(id) || reader.patientId !== entry.patient_id || (data.note_id && id !== data.note_id)) {
    return <p className="font-medium">{entry.title || 'Clinical note'}</p>;
  }

  if (amendment) {
    return <div className="text-sm">
      <p className="font-medium">{entry.title || 'Clinical note'}{data.original_at && <span className="font-normal text-muted-foreground"> · {formatTimelineTime(data.original_at)}</span>}</p>
      {data.edit_reason && <p className="whitespace-pre-wrap">{data.edit_reason}</p>}
      {linked && <NoteAction icon={History}
        onClick={event => reader.open(event.currentTarget, {
          ...target, history: true,
          initialVersion: { id: entry.id, version, previousId: validId(data.previous_version_id) ? data.previous_version_id : null },
        })}>
        View changes · v{version}
      </NoteAction>}
    </div>;
  }

  const showHistory = (trigger, minimumVersion) => reader.open(trigger, { ...target, minimumVersion, history: true });
  return <>
    {!expanded && <>
      <h3 className="font-semibold leading-snug [overflow-wrap:anywhere]">{entry.title || 'Clinical note'}</h3>
      <ClinicalNotePreview preview={data.preview} />
    </>}
    <div className="mt-1 flex flex-wrap gap-x-1">
      <NoteAction icon={expanded ? ChevronUp : ChevronDown} aria-controls={bodyId}
        aria-expanded={expanded} onClick={onToggle}>{expanded ? 'Collapse note' : 'Open note'}</NoteAction>
      <NoteAction icon={Expand} onClick={event => reader.open(event.currentTarget, target)}>Focus view</NoteAction>
      {!expanded && reader.onCopyNote && Number.isSafeInteger(version) && <CopyFromPreview key={version} {...{ id, version, reader }} />}
      {!expanded && <NoteHistoryAction version={version} onClick={event => showHistory(event.currentTarget, version)} />}
    </div>
    <div id={bodyId} hidden={!expanded}>
      {expanded && <ProtectedNote key={version} {...target} reader={reader} onShowHistory={showHistory} />}
    </div>
  </>;
}
