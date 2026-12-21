import { useState } from 'react';
import History from 'lucide-react/dist/esm/icons/history.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import { Button } from '@/components/ui/button';
import { TimelineWindow } from '@/components/ui/TimelineWindow';
import { ProtectedNote } from '@/features/clinical-notes/components/ProtectedNote';
import './TimelineNoteReader.css';

function NoteWindow({ item, reader, close, toggle, multiple }) {
  const { target, minimized } = item;
  const [view, setView] = useState(null);
  const focus = view?.target === target ? view.focus : target;
  const show = next => setView({ target, focus: next });
  const title = focus.history ? 'Version History' : 'Clinical note';
  const Icon = focus.history ? History : FileText;
  const color = focus.history ? 'text-[var(--chronicle-amber-foreground)]' : 'text-primary';
  return <TimelineWindow
    title={title} subject="note" minimizedTitle={focus.title || title}
    role="region" label={multiple ? `Focused note ${item.number} · ${focus.title || 'Clinical note'}` : 'Focused note'}
    size={focus.history ? 'wide' : undefined} kind="note" entryId={target.id}
    minimized={minimized} onToggle={() => toggle(focus.id)} focusKey={focus}
    closeLabel="Back to record" onClose={() => close(item)} restoreFocus={false}
    icon={<Icon aria-hidden="true" className={`mr-1 hidden size-5 shrink-0 @sm/reader:block ${color}`} />}
    actions={focus.history && (
      <Button type="button" size="sm" variant="outline"
        title="Current note" onClick={() => show({ ...focus, history: false })}>
        <FileText aria-hidden="true" />
        <span className="@max-[23rem]/reader:sr-only">Current note</span>
      </Button>
    )}
  >
    <ProtectedNote key={focus.id} {...focus} reader={reader} focused
      onShowHistory={(_, minimumVersion) => show({ id: focus.id, title: focus.title, minimumVersion, history: true })} />
  </TimelineWindow>;
}

export default function NoteWindows({ windows, reader, close, toggle }) {
  return windows.map(item => (
    <NoteWindow key={item.target.id} item={item} multiple={windows.length > 1} {...{ reader, close, toggle }} />
  ));
}
