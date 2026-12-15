import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { CopyFromPreview, ProtectedNote } from '@/features/clinical-notes/components/ProtectedNote';
import { validId } from '@/features/clinical-notes/model';
import { formatTimelineTime } from './timelineEntryFrameUtils';

export default function TimelineEntryClinicalNote({ entry, reader, expanded, onToggle }) {
  const bodyId = useId();
  const amendment = entry.type === 'note_amendment';
  const data = entry.data || {};
  const id = amendment ? data.note_id : entry.id;
  const version = data.version ?? entry.version;
  const target = { id, minimumVersion: version };
  const linked = amendment && validId(entry.id) && Number.isSafeInteger(version) && version > 1;
  if (!reader?.canRead || !validId(id) || reader.patientId !== entry.patient_id || (data.note_id && id !== data.note_id)) {
    return <p className="font-medium">{entry.title || 'Clinical note'}</p>;
  }

  if (amendment) {
    return <div className="text-sm">
      <p className="font-medium">{entry.title || 'Clinical note'}{data.original_at && <span className="font-normal text-muted-foreground"> · {formatTimelineTime(data.original_at)}</span>}</p>
      {data.edit_reason && <p className="whitespace-pre-wrap">{data.edit_reason}</p>}
      {linked && <Button type="button" size="sm" variant="link" className="px-0"
        onClick={event => reader.open(event.currentTarget, {
          ...target, history: true,
          initialVersion: { id: entry.id, version, previousId: validId(data.previous_version_id) ? data.previous_version_id : null },
        })}>
        View changes · v{version}
      </Button>}
    </div>;
  }

  return <>
    {!expanded && <>
      <h3 className="font-medium">{entry.title || 'Clinical note'}</h3>
      {data.preview && <p className="line-clamp-2 text-sm text-muted-foreground">{data.preview}</p>}
    </>}
    <div className="flex flex-wrap gap-x-2">
      <Button type="button" size="sm" variant="link" className="px-1" aria-controls={bodyId}
        aria-expanded={expanded} onClick={onToggle}>{expanded ? 'Collapse note' : 'Open note'}</Button>
      <Button type="button" size="sm" variant="link" className="px-1" onClick={event => reader.open(event.currentTarget, target)}>Focus view</Button>
      {!expanded && reader.onCopyNote && Number.isSafeInteger(version) && <CopyFromPreview key={version} {...{ id, version, reader }} />}
      <Button type="button" size="sm" variant="link" className="px-1" onClick={event => reader.open(event.currentTarget, { ...target, history: true })}>
        Version history{Number.isSafeInteger(version) && ` (${version})`}
      </Button>
    </div>
    <div id={bodyId} hidden={!expanded}>
      {expanded && <ProtectedNote key={version} {...target} reader={reader} />}
    </div>
  </>;
}
