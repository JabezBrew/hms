import { useMemo } from 'react';
import { diffWordsWithSpace } from 'diff';

function compare(before, after) {
  // Bound work on long or completely rewritten notes. If the word diff runs
  // out of budget, show the complete removal and replacement without omission.
  const changes = diffWordsWithSpace(before, after, { maxEditLength: 300, timeout: 30 })
    ?? [{ removed: true, value: before }, { added: true, value: after }];
  let offset = 0;
  return changes.map(({ value, added, removed }) => {
    const key = offset;
    offset += value.length;
    if (removed) {
      return <del key={key} className="bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-100">
        <span className="sr-only">Removed text. </span>{value}<span className="sr-only"> End of removed text. </span>
      </del>;
    }
    if (added) {
      return <ins key={key} className="bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
        <span className="sr-only">Added text. </span>{value}<span className="sr-only"> End of added text. </span>
      </ins>;
    }
    return <span key={key}>{value}</span>;
  });
}

export default function NoteVersionChanges({ before, after }) {
  const changes = useMemo(() => compare(before, after), [before, after]);
  if (before === after) return <p>No change to the recorded text.</p>;
  return <div className="space-y-2 text-sm">
    <p className="flex gap-4 text-xs text-muted-foreground">
      <span className="line-through">Removed</span><span className="underline">Added</span>
    </p>
    <div className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">{changes}</div>
  </div>;
}
